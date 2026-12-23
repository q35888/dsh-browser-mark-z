import React, { useCallback, useEffect, useRef, useState } from 'react'
import { fetchMarkSettings, shotUrl } from '../core/api.js'
import { captureAnnotation } from '../core/capture.js'
import {
  addAnnotationItem,
  applyAfterAddBehavior,
  applyLocalSettings,
  clearAllAnnotations,
  deleteAnnotationItem,
  flashHighlightItem,
  getMarkState,
  hydrateFromHost,
  hydrateSettingsFromHost,
  sendAllToAgent,
  setComposerOpen,
  setDrawerOpen,
  setMode,
  showToast,
  toggleCollapsed,
  togglePinsVisible,
  updateAnnotationComment,
  updateItemRectsFromProbe,
  useMarkStore,
} from '../core/store.js'
import {
  getFrameMeta,
  probeBatchElementRects,
  probeElementAt,
} from '../core/webviewProbe.js'
import { AnnotationsDrawer } from './AnnotationsDrawer.jsx'
import { CommentPopover } from './CommentPopover.jsx'
import { FloatingDock } from './FloatingDock.jsx'
import { IconClose, IconSend, IconTrash } from './Icons.jsx'
import { RegionBoxLayer } from './RegionBoxLayer.jsx'

function isFrameVisible(el) {
  if (!el || !el.isConnected) return false
  const rect = el.getBoundingClientRect()
  if (rect.width < 120 || rect.height < 120) return false
  let cur = el
  while (cur && cur.nodeType === 1) {
    const st = window.getComputedStyle(cur)
    if (st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0') return false
    cur = cur.parentElement
  }
  return true
}

function hasLoadedPage(frame) {
  const { url } = getFrameMeta(frame)
  if (!url) return false
  if (url === 'about:blank' || url.startsWith('about:blank#')) return false
  return true
}

function findActiveBrowserFrame() {
  const candidates = [
    ...document.querySelectorAll('webview[data-sidebar-browser-frame="webview"]'),
    ...document.querySelectorAll('iframe[data-sidebar-browser-frame]'),
  ]
  let best = null
  let bestArea = 0
  for (const el of candidates) {
    if (!isFrameVisible(el) || !hasLoadedPage(el)) continue
    const r = el.getBoundingClientRect()
    const area = r.width * r.height
    if (area > bestArea) {
      best = el
      bestArea = area
    }
  }
  return best
}

function sameRect(a, b) {
  if (!a && !b) return true
  if (!a || !b) return false
  return (
    Math.abs(a.left - b.left) < 1 &&
    Math.abs(a.top - b.top) < 1 &&
    Math.abs(a.width - b.width) < 1 &&
    Math.abs(a.height - b.height) < 1
  )
}

/**
 * 渲染在 DSH shell.overlay 中的侧栏浏览器宿主叠加层。
 * 几何位置 1:1 锁定活跃 <webview>，完全不注入目标网页 DOM，彻底免疫任何弹窗、毛玻璃遮罩、inert 与焦点陷阱。
 */
export function BrowserMarkOverlay() {
  const store = useMarkStore()
  const [frameState, setFrameState] = useState({ frame: null, rect: null, url: '' })
  const [hoverTarget, setHoverTarget] = useState(null)
  const [pickedTarget, setPickedTarget] = useState(null)
  const [editingPin, setEditingPin] = useState(null)
  const [regionHasBox, setRegionHasBox] = useState(false)

  const pickPointRef = useRef({ x: 0, y: 0, depth: 0 })
  const hoverPendingRef = useRef(false)
  const hoverNextPointRef = useRef(null)
  const captureLayerRef = useRef(null)
  const frameRef = useRef(null)
  const commitSeqRef = useRef(0)
  frameRef.current = frameState.frame

  // 启动时加载一次宿主保存的批注偏好，初始化默认工具栏形态与标记可见性
  useEffect(() => {
    void hydrateSettingsFromHost()
  }, [])

  // 监听 DOM 变化与窗口尺寸变化，实时锁定活跃侧栏浏览器 <webview> 的可视边界
  useEffect(() => {
    let ro = null
    let observedFrame = null
    let rafId = 0

    const syncFrame = () => {
      const active = findActiveBrowserFrame()
      if (!active) {
        if (observedFrame && ro) {
          ro.unobserve(observedFrame)
          observedFrame = null
        }
        setFrameState((prev) => (prev.frame === null ? prev : { frame: null, rect: null, url: '' }))
        return
      }
      if (observedFrame !== active) {
        if (observedFrame && ro) ro.unobserve(observedFrame)
        observedFrame = active
        if (ro) ro.observe(active)
      }
      const r = active.getBoundingClientRect()
      const nextRect = {
        left: Math.round(r.left),
        top: Math.round(r.top),
        width: Math.round(r.width),
        height: Math.round(r.height),
      }
      const nextUrl = getFrameMeta(active).url
      setFrameState((prev) => {
        if (prev.frame === active && prev.url === nextUrl && sameRect(prev.rect, nextRect)) return prev
        return { frame: active, rect: nextRect, url: nextUrl }
      })
    }

    const scheduleSync = () => {
      if (rafId) return
      rafId = requestAnimationFrame(() => {
        rafId = 0
        syncFrame()
      })
    }

    if (typeof ResizeObserver === 'function') {
      ro = new ResizeObserver(scheduleSync)
    }

    const mo = new MutationObserver(scheduleSync)
    mo.observe(document.body || document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['style', 'class', 'src', 'hidden', 'aria-hidden'],
    })

    window.addEventListener('resize', scheduleSync, { passive: true })
    window.addEventListener('scroll', scheduleSync, true)
    const poll = setInterval(syncFrame, 700)
    syncFrame()

    return () => {
      cancelAnimationFrame(rafId)
      clearInterval(poll)
      mo.disconnect()
      if (ro) ro.disconnect()
      window.removeEventListener('resize', scheduleSync)
      window.removeEventListener('scroll', scheduleSync, true)
    }
  }, [])

  // 当存在选块批注且标记可见时，低频同步页面滚动后的元素坐标
  useEffect(() => {
    const frame = frameState.frame
    const hasElementPins = store.items.some((i) => i.kind === 'element' && i.selector)
    if (!frame || !store.pinsVisible || !hasElementPins || store.mode !== 'browse') return undefined
    let alive = true
    const refresh = async () => {
      const current = getMarkState().items
      const map = await probeBatchElementRects(frame, current)
      if (alive && map) void updateItemRectsFromProbe(map)
    }
    const timer = setInterval(refresh, 1200)
    return () => {
      alive = false
      clearInterval(timer)
    }
  }, [frameState.frame, store.pinsVisible, store.items.length, store.mode])

  // 当存在待发送批注时，低频同步宿主状态：一旦通过聊天消息自动附带或 /mark-send 消费，前端立即清空残留框与列表
  useEffect(() => {
    if (store.items.length === 0) return undefined
    const checkConsumed = () => {
      const s = getMarkState()
      if (s.items.length > 0 && !s.syncing && !s.sending) {
        void hydrateFromHost(s.sessionId)
      }
    }
    const timer = setInterval(checkConsumed, 2000)
    window.addEventListener('focus', checkConsumed)
    return () => {
      clearInterval(timer)
      window.removeEventListener('focus', checkConsumed)
    }
  }, [store.items.length])

  // 切换标签页或页面 URL 跳转时清理旧页面上的悬停与锁定态
  useEffect(() => {
    commitSeqRef.current += 1
    setHoverTarget(null)
    setPickedTarget(null)
    setEditingPin(null)
  }, [frameState.frame, frameState.url])

  // 切换模式时清理临时拾取状态
  useEffect(() => {
    if (store.mode !== 'pick') {
      commitSeqRef.current += 1
      setHoverTarget(null)
      setPickedTarget(null)
    }
    if (store.mode !== 'region') {
      commitSeqRef.current += 1
      setRegionHasBox(false)
    }
    if (store.mode !== 'browse') {
      setEditingPin(null)
    }
  }, [store.mode])

  // 全局 Esc / 上下键调整父子元素层级（当焦点在批注输入框内时交由 CommentPopover 自行防误丢处理）
  useEffect(() => {
    const onKeyDown = (e) => {
      const activeEl = document.activeElement
      const activeTag = (activeEl?.tagName || '').toLowerCase()
      const inInput = activeTag === 'input' || activeTag === 'textarea' || activeEl?.isContentEditable
      const inPopover = Boolean(activeEl && activeEl.closest && activeEl.closest('.bm-popover'))

      if (e.key === 'Escape') {
        if (inPopover) return
        if (editingPin) {
          setEditingPin(null)
          return
        }
        if (pickedTarget) {
          commitSeqRef.current += 1
          setPickedTarget(null)
          return
        }
        if (store.drawerOpen) {
          setDrawerOpen(false)
          return
        }
        if (store.composerOpen) {
          setComposerOpen(false)
          return
        }
        if (store.mode !== 'browse') {
          setMode('browse')
        }
        return
      }

      if (inInput) return
      if (store.mode === 'pick' && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
        const frame = frameRef.current
        if (!frame) return
        const delta = e.key === 'ArrowUp' ? 1 : -1
        const currentTarget = pickedTarget || hoverTarget
        if (!currentTarget) return
        e.preventDefault()
        const maxD = Number(currentTarget.maxAncestorDepth) || 0
        const nextDepth = Math.max(0, Math.min(maxD, (Number(currentTarget.ancestorDepth) || 0) + delta))
        pickPointRef.current.depth = nextDepth
        void probeElementAt(frame, pickPointRef.current.x, pickPointRef.current.y, nextDepth).then((res) => {
          if (!res) return
          if (pickedTarget) setPickedTarget(res)
          else setHoverTarget(res)
        })
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [store.mode, store.drawerOpen, store.composerOpen, pickedTarget, hoverTarget, editingPin])

  const runHoverProbe = useCallback((x, y) => {
    const frame = frameRef.current
    if (!frame) return
    hoverNextPointRef.current = { x, y }
    if (hoverPendingRef.current) return

    const pump = async () => {
      hoverPendingRef.current = true
      try {
        while (hoverNextPointRef.current) {
          const pt = hoverNextPointRef.current
          hoverNextPointRef.current = null
          pickPointRef.current = { x: pt.x, y: pt.y, depth: 0 }
          const hit = await probeElementAt(frame, pt.x, pt.y, 0)
          if (getMarkState().mode === 'pick') {
            setHoverTarget(hit)
          }
        }
      } finally {
        hoverPendingRef.current = false
      }
    }
    void pump()
  }, [])

  const handlePickMove = (e) => {
    if (pickedTarget || !captureLayerRef.current) return
    const r = captureLayerRef.current.getBoundingClientRect()
    runHoverProbe(Math.round(e.clientX - r.left), Math.round(e.clientY - r.top))
  }

  const handlePickClick = async (e) => {
    if (e.button !== 0 || !captureLayerRef.current || !frameState.frame) return
    e.preventDefault()
    e.stopPropagation()
    const r = captureLayerRef.current.getBoundingClientRect()
    const x = Math.round(e.clientX - r.left)
    const y = Math.round(e.clientY - r.top)
    pickPointRef.current = { x, y, depth: 0 }
    const hit = await probeElementAt(frameState.frame, x, y, 0)
    if (hit) {
      setHoverTarget(hit)
      setPickedTarget(hit)
    } else {
      showToast('info', '未能识别该位置元素，可改用「框选」模式直接圈选评价')
    }
  }

  const handleStepAncestor = async (delta) => {
    if (!pickedTarget || !frameState.frame) return
    const maxD = Number(pickedTarget.maxAncestorDepth) || 0
    const nextDepth = Math.max(0, Math.min(maxD, (Number(pickedTarget.ancestorDepth) || 0) + delta))
    pickPointRef.current.depth = nextDepth
    const hit = await probeElementAt(frameState.frame, pickPointRef.current.x, pickPointRef.current.y, nextDepth)
    if (hit) {
      setPickedTarget(hit)
      setHoverTarget(hit)
    }
  }

  const captureAndCommit = async (itemBase, meta = {}) => {
    const commitId = ++commitSeqRef.current
    try {
      const frame = frameState.frame
      const viewport = frameState.rect
        ? { width: frameState.rect.width, height: frameState.rect.height }
        : null
      const frameMeta = getFrameMeta(frame)
      const id = `bm-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
      const { sessionId, items, snapshotId } = getMarkState()
      const nextIndex = items.length + 1
      const settings = await fetchMarkSettings({ timeoutMs: 6000 }).catch(() => null)
      if (commitId !== commitSeqRef.current) return false
      if (!settings) {
        showToast('error', '暂时读不到截图设置，请重试')
        return false
      }
      applyLocalSettings(settings)
      const previewItems = [...items, { ...itemBase, id, index: nextIndex }]
      const { shotDataUrl, overviewDataUrl } = await captureAnnotation(frame, viewport, previewItems, settings)
      if (commitId !== commitSeqRef.current) return false
      const current = getMarkState()
      if (current.sessionId !== sessionId || current.snapshotId !== snapshotId || frame !== frameRef.current || getFrameMeta(frame).url !== frameMeta.url) {
        showToast('info', '页面、会话或批注已变化，请重新确认')
        return false
      }
      const added = await addAnnotationItem(
        {
          ...itemBase,
          id,
          index: nextIndex,
          shotDataUrl,
          createdAt: Date.now(),
        },
        {
          pageUrl: meta.pageUrl || frameMeta.url,
          pageTitle: meta.pageTitle || frameMeta.title,
          viewport,
          overviewDataUrl,
        },
      )
      if (!added || commitId !== commitSeqRef.current) return false
      applyAfterAddBehavior(settings)
      const missing = (['both', 'detail'].includes(settings.scope) && !shotDataUrl) ||
        (['both', 'overview'].includes(settings.scope) && !overviewDataUrl)
      if (missing) showToast('info', `已添加 #${nextIndex} 批注，部分截图未获取`)
      else showToast('ok', `已添加 #${nextIndex} ${itemBase.kind === 'region' ? '框选' : '选块'}批注`)
      return true
    } catch (error) {
      if (commitId === commitSeqRef.current) {
        showToast('error', `保存批注失败：${error?.message || '请重试'}`)
      }
      return false
    }
  }

  const handleConfirmElement = async (comment) => {
    if (!pickedTarget) return
    const added = await captureAndCommit(
      {
        kind: 'element',
        comment,
        tag: pickedTarget.tag,
        selector: pickedTarget.selector,
        label: pickedTarget.label,
        text: pickedTarget.text,
        componentName: pickedTarget.componentName,
        role: pickedTarget.role,
        ariaLabel: pickedTarget.ariaLabel,
        inModal: pickedTarget.inModal,
        modalLabel: pickedTarget.modalLabel,
        rect: pickedTarget.rect,
        styles: pickedTarget.styles,
        domSnippet: pickedTarget.domSnippet,
      },
      {
        pageUrl: pickedTarget.pageUrl,
        pageTitle: pickedTarget.pageTitle,
      },
    )
    if (!added) return
    setPickedTarget(null)
    setHoverTarget(null)
  }

  const handleConfirmRegion = async (regionPayload) => {
    return captureAndCommit(
      {
        kind: 'region',
        comment: regionPayload.comment,
        tag: 'region',
        selector: '',
        label: `区域 ${regionPayload.rect.width}×${regionPayload.rect.height}`,
        text: '',
        inModal: regionPayload.inModal,
        modalLabel: regionPayload.modalLabel,
        rect: regionPayload.rect,
        includedElements: regionPayload.includedElements,
      },
      {
        pageUrl: regionPayload.pageUrl,
        pageTitle: regionPayload.pageTitle,
      },
    )
  }

  const handleSendAll = () => sendAllToAgent()

  const viewport = frameState.rect
    ? { width: frameState.rect.width, height: frameState.rect.height }
    : null
  const activeReticle = pickedTarget || hoverTarget

  return (
    <>
      {/* 1. 侧栏浏览器宿主覆盖层：始终位于 <webview> 之上，免疫所有网页弹窗与虚化遮罩 */}
      {frameState.frame && frameState.rect ? (
        <div
          className="bm-stage"
          style={{
            left: `${frameState.rect.left}px`,
            top: `${frameState.rect.top}px`,
            width: `${frameState.rect.width}px`,
            height: `${frameState.rect.height}px`,
          }}
        >
          {/* 顶部轻提示 Toast */}
          {store.toast ? (
            <div className={`bm-toast is-${store.toast.kind}`} role="status">
              {store.toast.text}
            </div>
          ) : null}

          {/* 已添加批注的编号角标与轮廓框：默认保存后隐藏不挡页面，开启眼睛开关或点选单条定位时显示 */}
          {store.mode !== 'region' && (store.pinsVisible || store.highlightItemId) ? (
            <div className="bm-pins-layer">
              {store.items
                .filter((item) => store.pinsVisible || item.id === store.highlightItemId)
                .map((item) => {
                  if (!item.rect) return null
                  const isFlashed = store.highlightItemId === item.id
                  const isEditing = editingPin?.id === item.id
                  return (
                    <div
                      key={item.id}
                      className={`bm-pin-box is-${item.kind}${isFlashed ? ' is-flash' : ''}${isEditing ? ' is-active' : ''}`}
                      style={{
                        left: `${item.rect.x}px`,
                        top: `${item.rect.y}px`,
                        width: `${item.rect.width}px`,
                        height: `${item.rect.height}px`,
                      }}
                    >
                      <button
                        type="button"
                        className={`bm-pin-badge is-${item.kind}`}
                        title={`#${item.index} ${item.comment || item.label || '点击查看/编辑'}`}
                        onMouseDown={(e) => e.stopPropagation()}
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={(e) => {
                          e.stopPropagation()
                          setEditingPin(item)
                        }}
                      >
                        {item.index}
                      </button>
                    </div>
                  )
                })}
            </div>
          ) : null}

          {/* 选块模式捕获层：拦截鼠标点击避免误关闭网页弹窗，通过无状态 DOM 探针精准定位弹窗/页面元素 */}
          {store.mode === 'pick' ? (
            <div
              ref={captureLayerRef}
              className={`bm-pick-layer${pickedTarget ? ' is-locked' : ''}`}
              onPointerMove={handlePickMove}
              onPointerLeave={() => {
                if (!pickedTarget) setHoverTarget(null)
              }}
              onPointerDown={(e) => {
                if (!pickedTarget && e.button === 0) {
                  void handlePickClick(e)
                }
              }}
            >
              {!pickedTarget ? (
                <div className="bm-stage-hint">点击元素批注 · ↑↓ 调层级 · Esc 退出</div>
              ) : null}

              {activeReticle?.rect ? (
                <div
                  className={`bm-reticle${pickedTarget ? ' is-picked' : ''}${activeReticle.inModal ? ' is-modal' : ''}`}
                  style={{
                    left: `${activeReticle.rect.x}px`,
                    top: `${activeReticle.rect.y}px`,
                    width: `${activeReticle.rect.width}px`,
                    height: `${activeReticle.rect.height}px`,
                  }}
                >
                  <div className={`bm-reticle-tag${activeReticle.rect.y < 28 ? ' is-inside' : ''}`}>
                    {activeReticle.inModal ? <span className="bm-reticle-modal">弹窗</span> : null}
                    <span>{activeReticle.label || `<${activeReticle.tag}>`}</span>
                    <span className="bm-reticle-dim">
                      {activeReticle.rect.width}×{activeReticle.rect.height}
                    </span>
                  </div>
                </div>
              ) : null}

              {pickedTarget?.rect ? (
                <CommentPopover
                  kind="element"
                  anchorRect={pickedTarget.rect}
                  viewport={viewport}
                  title={pickedTarget.label || `<${pickedTarget.tag}>`}
                  tooltip={pickedTarget.selector}
                  inModal={pickedTarget.inModal}
                  modalLabel={pickedTarget.modalLabel}
                  ancestorDepth={pickedTarget.ancestorDepth || 0}
                  maxAncestorDepth={pickedTarget.maxAncestorDepth || 0}
                  reserveBottomPx={62}
                  onStepAncestor={handleStepAncestor}
                  onCancel={() => {
                    commitSeqRef.current += 1
                    setPickedTarget(null)
                  }}
                  onSubmit={handleConfirmElement}
                />
              ) : null}
            </div>
          ) : null}

          {/* 截图式可调大小框选层（按页面 URL 隔离选框草稿） */}
          {store.mode === 'region' && viewport ? (
            <RegionBoxLayer
              key={frameState.url || 'region'}
              frame={frameState.frame}
              viewport={viewport}
              defaultIncludeDom={store.settings.regionIncludeDom}
              onBoxActiveChange={setRegionHasBox}
              onConfirmRegion={handleConfirmRegion}
              onCancelMode={() => setMode('browse')}
            />
          ) : null}

          {/* 点击已放置标记进行编辑 */}
          {editingPin?.rect && viewport ? (
            <CommentPopover
              kind={editingPin.kind}
              anchorRect={editingPin.rect}
              viewport={viewport}
              title={`#${editingPin.index} ${editingPin.label || '批注'}`}
              tooltip={editingPin.selector || `${editingPin.rect.width} × ${editingPin.rect.height} px`}
              inModal={editingPin.inModal}
              modalLabel={editingPin.modalLabel}
              initialComment={editingPin.comment || ''}
              submitLabel="保存修改"
              reserveBottomPx={62}
              onCancel={() => setEditingPin(null)}
              onSubmit={async (nextComment) => {
                if (!await updateAnnotationComment(editingPin.id, nextComment)) return
                setEditingPin(null)
                showToast('ok', `已更新 #${editingPin.index} 批注`)
              }}
            />
          ) : null}

          {/* 批注清单抽屉 */}
          {store.drawerOpen ? (
            <AnnotationsDrawer
              items={store.items}
              sending={store.sending}
              onSelectItem={(item) => {
                setDrawerOpen(false)
                setMode('browse')
                flashHighlightItem(item.id)
              }}
              onUpdateComment={(id, text) => updateAnnotationComment(id, text)}
              onDeleteItem={(id) => void deleteAnnotationItem(id)}
              onClearAll={() => void clearAllAnnotations()}
              onSendAll={() => void handleSendAll()}
              onClose={() => setDrawerOpen(false)}
            />
          ) : null}

          {/* 底部悬浮胶囊工具栏（框选已画框时隐藏让位，避免遮挡底部手柄） */}
          <FloatingDock
            mode={store.mode}
            count={store.items.length}
            pinsVisible={store.pinsVisible}
            collapsed={store.collapsed}
            drawerOpen={store.drawerOpen}
            sending={store.sending || store.syncing}
            hidden={store.mode === 'region' && regionHasBox}
            viewport={viewport}
            onChangeMode={setMode}
            onTogglePins={togglePinsVisible}
            onToggleDrawer={() => setDrawerOpen((v) => !v)}
            onToggleCollapsed={toggleCollapsed}
            onSend={() => void handleSendAll()}
          />
        </div>
      ) : null}

      {/* 2. 对话输入框胶囊展开的批注预览浮卡（同在 shell.overlay 内，绝不写 document.body） */}
      {store.composerOpen && store.items.length > 0 ? (
        <div
          className="bm-composer-popover"
          onMouseDown={(e) => e.stopPropagation()}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <div className="bm-drawer-head">
            <div className="bm-drawer-title">
              <span>页面批注</span>
              <span className="bm-count-badge">{store.items.length}</span>
            </div>
            <button type="button" className="bm-icon-btn sm" title="收起" onClick={() => setComposerOpen(false)}>
              <IconClose />
            </button>
          </div>
          <div className="bm-composer-note">
            {store.settings.autoAttach
              ? '批注会随下一条消息附带，也可立即发送。'
              : '已关闭自动附带，请点击下方「立即发送」或使用 /mark-send。'}
          </div>
          <ul className="bm-drawer-list">
            {store.items.map((item) => {
              const thumb = item.shotDataUrl || shotUrl(item.shot)
              return (
                <li key={item.id} className="bm-drawer-row">
                  <button
                    type="button"
                    className="bm-drawer-main"
                    onClick={() => flashHighlightItem(item.id)}
                  >
                    <div className="bm-drawer-row-top">
                      <span className={`bm-num-dot is-${item.kind}`}>{item.index}</span>
                      <span className={`bm-kind-tag is-${item.kind}`}>
                        {item.kind === 'region' ? '框选' : '选块'}
                      </span>
                      {item.inModal ? <span className="bm-modal-tag">弹窗</span> : null}
                      <span className="bm-drawer-target">
                        {item.kind === 'region'
                          ? `${item.rect?.width || 0}×${item.rect?.height || 0} px`
                          : item.label || item.selector}
                      </span>
                    </div>
                    <div className="bm-drawer-comment">
                      {item.comment || <span className="bm-muted">（未填写文字）</span>}
                    </div>
                  </button>
                  <div className="bm-drawer-side">
                    {thumb ? <img className="bm-thumb" src={thumb} alt={`批注 #${item.index}`} /> : null}
                    <button
                      type="button"
                      className="bm-icon-btn sm danger"
                      title="移除"
                      onClick={() => void deleteAnnotationItem(item.id)}
                    >
                      <IconTrash />
                    </button>
                  </div>
                </li>
              )
            })}
          </ul>
          <div className="bm-drawer-foot">
              <button type="button" className="bm-btn ghost sm" disabled={store.sending || store.syncing} onClick={() => void clearAllAnnotations()}>
              清空
            </button>
            <button
              type="button"
              className="bm-btn primary sm"
              disabled={store.sending || store.syncing}
              onClick={() => void handleSendAll()}
            >
              <IconSend size={12} />
              <span>{store.sending ? '发送中…' : '立即发送'}</span>
            </button>
          </div>
        </div>
      ) : null}
    </>
  )
}
