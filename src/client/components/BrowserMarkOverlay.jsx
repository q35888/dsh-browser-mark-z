import React, { useCallback, useEffect, useRef, useState } from 'react'
import { fetchMarkSettings, shotUrl } from '../core/api.js'
import { captureAnnotation, captureWebviewViewport } from '../core/capture.js'
import {
  addAnnotationItem,
  applyAfterAddBehavior,
  applyLocalSettings,
  cacheRawSceneViewport,
  clearAllAnnotations,
  clearLivePins,
  closeLightbox,
  computeSceneKey,
  deleteAnnotationItem,
  flashHighlightItem,
  getMarkState,
  hydrateFromHost,
  hydrateSettingsFromHost,
  openLightbox,
  recaptureAnnotationItem,
  sendAllToAgent,
  setComposerOpen,
  setDrawerOpen,
  setLivePins,
  setMode,
  setQuickSettingsOpen,
  setStoreTranslator,
  showToast,
  toggleCollapsed,
  togglePinsVisible,
  updateAnnotationComment,
  updateQuickSettings,
  useMarkStore,
} from '../core/store.js'
import { createFallbackTranslator } from '../core/uiLocale.js'
import {
  getFrameMeta,
  isSamePageDocument,
  normalizePageDocKey,
  probeElementAt,
  scrollToPin,
  scrollWebviewBy,
  stopPinWatch,
  trackPinLayouts,
} from '../core/webviewProbe.js'
import { AnnotationsDrawer } from './AnnotationsDrawer.jsx'
import { CommentPopover } from './CommentPopover.jsx'
import { FloatingDock } from './FloatingDock.jsx'
import { IconClose, IconSend, IconTrash } from './Icons.jsx'
import { RegionBoxLayer } from './RegionBoxLayer.jsx'

const HOVER_THROTTLE_MS = 45
const PREFETCH_MAX_AGE_MS = 45000
const fallbackT = createFallbackTranslator('zh')

function formatCaptureReason(t, reason) {
  const known = ['timeout', 'empty_frame', 'no_capture_api', 'decode_timeout', 'decode_failed', 'detached']
  if (reason && known.includes(reason)) return t(`ui.captureReason.${reason}`)
  return t('ui.captureReason.default')
}

function buildPrefetchKey(url, viewport) {
  if (!viewport) return ''
  return `${url || ''}|${Math.round(viewport.width)}x${Math.round(viewport.height)}`
}

function resolveSceneOverviewThumb(item, overviewShots, overviewShot) {
  if (Array.isArray(overviewShots) && overviewShots.length > 0) {
    const matched = item.sceneKey
      ? overviewShots.find((entry) => entry?.shot && entry.sceneKey === item.sceneKey)
      : overviewShots[overviewShots.length - 1]
    return matched?.shot ? shotUrl(matched.shot) : ''
  }
  return !item.sceneKey && overviewShot ? shotUrl(overviewShot) : ''
}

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
  const candidates = document.querySelectorAll('webview[data-sidebar-browser-frame="webview"], iframe[data-sidebar-browser-frame]')
  if (candidates.length === 0) return null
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

function hasBlockingHostModal() {
  const dialogs = document.querySelectorAll('dialog[open], [role="dialog"][aria-modal="true"]')
  for (const el of dialogs) {
    if (el.closest('.bm-stage, .bm-composer-popover, .bm-lightbox')) continue
    const r = el.getBoundingClientRect()
    if (r.width > 120 && r.height > 80) return true
  }
  return false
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

function computeComposerPopoverStyle(anchorRect) {
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1024
  const vh = typeof window !== 'undefined' ? window.innerHeight : 768
  const width = Math.min(410, Math.max(260, vw - 24))
  if (!anchorRect) {
    return {
      left: `${Math.round((vw - width) / 2)}px`,
      bottom: '92px',
      width: `${Math.round(width)}px`,
    }
  }
  const desiredLeft = anchorRect.left + anchorRect.width / 2 - width / 2
  const left = Math.max(12, Math.min(vw - width - 12, Math.round(desiredLeft)))
  const bottom = Math.max(20, Math.min(vh - 220, Math.round(vh - anchorRect.top + 8)))
  return {
    left: `${left}px`,
    bottom: `${bottom}px`,
    width: `${Math.round(width)}px`,
  }
}

/**
 * 渲染在 DSH shell.overlay 中的侧栏浏览器宿主叠加层、输入框预览浮卡与大图预览。
 * 几何位置 1:1 锁定活跃 <webview>，完全不注入目标网页 DOM，免疫任何弹窗、毛玻璃遮罩、inert 与焦点陷阱。
 */
export function BrowserMarkOverlay({ t = fallbackT } = {}) {
  const store = useMarkStore()
  const [frameState, setFrameState] = useState({ frame: null, rect: null, url: '', docKey: '', modalBlocked: false })
  const [activeDocId, setActiveDocId] = useState('')
  const [hoverTarget, setHoverTarget] = useState(null)
  const [pickedTarget, setPickedTarget] = useState(null)
  const [editingPin, setEditingPin] = useState(null)
  const [regionHasBox, setRegionHasBox] = useState(false)
  const [recapturingId, setRecapturingId] = useState(null)

  const pickPointRef = useRef({ x: 0, y: 0, depth: 0 })
  const hoverPendingRef = useRef(false)
  const hoverNextPointRef = useRef(null)
  const hoverLastAtRef = useRef(0)
  const hoverTimerRef = useRef(null)
  const wheelAccumRef = useRef({ dx: 0, dy: 0, x: 0, y: 0, raf: 0 })
  const popoverDirtyRef = useRef(false)
  const captureLayerRef = useRef(null)
  const frameRef = useRef(null)
  const activeDocIdRef = useRef('')
  const commitSeqRef = useRef(0)
  const wakePinTrackRef = useRef(null)
  const prefetchRef = useRef(null)
  frameRef.current = frameState.frame
  activeDocIdRef.current = activeDocId

  useEffect(() => {
    setStoreTranslator(t)
  }, [t])

  // 启动时加载一次宿主保存的批注偏好，初始化默认工具栏形态与标记可见性
  useEffect(() => {
    void hydrateSettingsFromHost()
  }, [])

  // 轻量监听侧栏浏览器挂载与容器缩放，不再全局监听 style/class 属性变动和聊天区滚动，避免拖慢宿主
  useEffect(() => {
    let ro = null
    let observedFrame = null
    let observedParent = null
    let navCleanup = null
    let rafId = 0
    let moDebounce = null

    const syncFrame = () => {
      const active = findActiveBrowserFrame()
      const modalBlocked = active ? hasBlockingHostModal() : false
      if (!active) {
        if (navCleanup) {
          navCleanup()
          navCleanup = null
        }
        if (ro) {
          if (observedFrame) ro.unobserve(observedFrame)
          if (observedParent) ro.unobserve(observedParent)
          observedFrame = null
          observedParent = null
        }
        setFrameState((prev) => (prev.frame === null ? prev : { frame: null, rect: null, url: '', docKey: '', modalBlocked: false }))
        return
      }
      if (observedFrame !== active) {
        if (navCleanup) {
          navCleanup()
          navCleanup = null
        }
        if (ro) {
          if (observedFrame) ro.unobserve(observedFrame)
          if (observedParent) ro.unobserve(observedParent)
        }
        observedFrame = active
        observedParent = active.parentElement
        if (ro) {
          ro.observe(active)
          if (observedParent) ro.observe(observedParent)
        }
        // 直接监听 Electron <webview> 原生导航事件，跨页与页内改 URL 零延迟同步，不再傻等轮询
        if (typeof active.addEventListener === 'function') {
          const onNav = () => {
            scheduleSync()
            wakePinTrackRef.current?.(600)
          }
          active.addEventListener('did-navigate', onNav)
          active.addEventListener('did-navigate-in-page', onNav)
          navCleanup = () => {
            active.removeEventListener('did-navigate', onNav)
            active.removeEventListener('did-navigate-in-page', onNav)
          }
        }
      }
      const r = active.getBoundingClientRect()
      const nextRect = {
        left: Math.round(r.left),
        top: Math.round(r.top),
        width: Math.round(r.width),
        height: Math.round(r.height),
      }
      const nextUrl = getFrameMeta(active).url
      const nextDocKey = normalizePageDocKey(nextUrl)
      setFrameState((prev) => {
        if (
          prev.frame === active &&
          prev.url === nextUrl &&
          prev.docKey === nextDocKey &&
          prev.modalBlocked === modalBlocked &&
          sameRect(prev.rect, nextRect)
        ) {
          return prev
        }
        return { frame: active, rect: nextRect, url: nextUrl, docKey: nextDocKey, modalBlocked }
      })
    }

    const scheduleSync = () => {
      if (rafId) return
      rafId = requestAnimationFrame(() => {
        rafId = 0
        syncFrame()
      })
    }

    const scheduleDebouncedSync = () => {
      if (moDebounce) return
      moDebounce = setTimeout(() => {
        moDebounce = null
        scheduleSync()
      }, 120)
    }

    if (typeof ResizeObserver === 'function') {
      ro = new ResizeObserver(scheduleSync)
    }

    // 仅观察 DOM 增删（如侧栏打开/关闭、系统弹窗挂载/卸载），绝不监听高频 style/class 变动
    const mo = new MutationObserver(scheduleDebouncedSync)
    mo.observe(document.body || document.documentElement, {
      childList: true,
      subtree: true,
    })

    window.addEventListener('resize', scheduleSync, { passive: true })
    // 低频兜底检测 URL 跳转或标签切换
    const poll = setInterval(syncFrame, 1500)
    syncFrame()

    return () => {
      cancelAnimationFrame(rafId)
      if (moDebounce) clearTimeout(moDebounce)
      clearInterval(poll)
      if (navCleanup) navCleanup()
      mo.disconnect()
      if (ro) ro.disconnect()
      window.removeEventListener('resize', scheduleSync)
    }
  }, [])

  // 点击外部自动收起预览浮卡、批注抽屉与快捷设置
  useEffect(() => {
    if (!store.composerOpen && !store.drawerOpen && !store.quickSettingsOpen) return undefined
    const onOutsidePointer = (e) => {
      const target = e.target
      if (!target || typeof target.closest !== 'function') return
      if (store.composerOpen && !target.closest('.bm-composer-popover, .bm-pill, .bm-lightbox')) {
        setComposerOpen(false)
      }
      if (store.drawerOpen && !target.closest('.bm-drawer, .bm-dock, .bm-lightbox')) {
        setDrawerOpen(false)
      }
      if (store.quickSettingsOpen && !target.closest('.bm-quick-popover, .bm-dock')) {
        setQuickSettingsOpen(false)
      }
    }
    window.addEventListener('pointerdown', onOutsidePointer, true)
    return () => window.removeEventListener('pointerdown', onOutsidePointer, true)
  }, [store.composerOpen, store.drawerOpen, store.quickSettingsOpen])

  // 当存在待发批注且需要显示标记时，对选块与框选执行自适应高帧率实时追踪（含弹窗/局部滚动/缩放/裁剪）
  useEffect(() => {
    const frame = frameState.frame
    const shouldTrack = Boolean(
      frame &&
      !frameState.modalBlocked &&
      store.mode !== 'region' &&
      (store.pinsVisible || store.highlightItemId) &&
      store.items.length > 0,
    )
    if (!shouldTrack) {
      wakePinTrackRef.current = null
      clearLivePins()
      if (frame) void stopPinWatch(frame)
      return undefined
    }

    let alive = true
    let timerId = null
    let rafId = 0
    let lastRev = 0
    let fastUntil = Date.now() + 500
    let inFlight = false
    let pendingForce = true

    const cancelNext = () => {
      if (timerId) {
        clearTimeout(timerId)
        timerId = null
      }
      if (rafId) {
        cancelAnimationFrame(rafId)
        rafId = 0
      }
    }

    const scheduleNext = (delayMs) => {
      if (!alive) return
      cancelNext()
      if (delayMs <= 16) {
        rafId = requestAnimationFrame(() => {
          rafId = 0
          void tick(false)
        })
      } else {
        timerId = setTimeout(() => {
          timerId = null
          void tick(false)
        }, delayMs)
      }
    }

    const tick = async (forceNow = false) => {
      if (!alive) return
      if (forceNow) pendingForce = true
      if (inFlight) return
      inFlight = true
      const force = pendingForce
      pendingForce = false
      try {
        const current = getMarkState().items
        const activeUrl = getFrameMeta(frame).url
        const samePage = current.filter((i) => isSamePageDocument(i, activeDocIdRef.current, activeUrl))
        if (samePage.length === 0) {
          setLivePins({})
          return
        }
        const hostRect = frame.getBoundingClientRect?.()
        const hostViewport = hostRect && hostRect.width > 0 && hostRect.height > 0
          ? { width: hostRect.width, height: hostRect.height }
          : null
        const res = await trackPinLayouts(frame, samePage, {
          hostViewport,
          lastRev,
          force,
          timeoutMs: 1200,
        })
        if (!alive) return
        if (res) {
          if (res.docId && res.docId !== activeDocIdRef.current) {
            activeDocIdRef.current = res.docId
            setActiveDocId(res.docId)
          }
          if (res.changed) {
            lastRev = res.rev
            fastUntil = Date.now() + 450
            if (res.pins) setLivePins(res.pins)
          } else if (res.rev) {
            lastRev = res.rev
          }
        }
      } finally {
        inFlight = false
        if (alive) {
          if (pendingForce) {
            scheduleNext(0)
          } else {
            // 滚动/布局变化期间以 60fps 紧贴跟随，静止 450ms 后退回 50ms 极轻整数版本号心跳（划回秒显）
            scheduleNext(Date.now() < fastUntil ? 16 : 50)
          }
        }
      }
    }

    wakePinTrackRef.current = (durationMs = 700) => {
      fastUntil = Math.max(fastUntil, Date.now() + durationMs)
      void tick(true)
    }

    void tick(true)

    return () => {
      alive = false
      wakePinTrackRef.current = null
      cancelNext()
      void stopPinWatch(frame)
    }
  }, [frameState.frame, frameState.docKey, frameState.rect?.width, frameState.rect?.height, frameState.modalBlocked, store.pinsVisible, store.highlightItemId, store.items.length, store.mode])

  // 批注条目列表变化（新增/删除）时立即强制刷新一次实时坐标
  useEffect(() => {
    wakePinTrackRef.current?.()
  }, [store.snapshotId])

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

  // 切换标签页或真正跨页跳转时清理旧页面上的悬停与锁定态（同页滚楼层改 URL 不清空）
  useEffect(() => {
    commitSeqRef.current += 1
    setActiveDocId('')
    setHoverTarget(null)
    setPickedTarget(null)
    setEditingPin(null)
  }, [frameState.frame, frameState.docKey])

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

  useEffect(() => () => {
    if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current)
    if (wheelAccumRef.current.raf) cancelAnimationFrame(wheelAccumRef.current.raf)
  }, [])

  // 全局 Esc / 上下键调整父子元素层级
  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.key === 'Escape' && store.lightbox) {
        e.preventDefault()
        e.stopPropagation()
        closeLightbox()
        return
      }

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
        if (store.quickSettingsOpen) {
          setQuickSettingsOpen(false)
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
        const vp = captureLayerRef.current?.getBoundingClientRect()
        void probeElementAt(frame, pickPointRef.current.x, pickPointRef.current.y, nextDepth, {
          hostViewport: vp ? { width: vp.width, height: vp.height } : null,
        }).then((res) => {
          if (!res) return
          if (pickedTarget) setPickedTarget(res)
          else setHoverTarget(res)
        })
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [store.mode, store.drawerOpen, store.quickSettingsOpen, store.composerOpen, store.lightbox, pickedTarget, hoverTarget, editingPin])

  const runHoverProbe = useCallback((x, y) => {
    const frame = frameRef.current
    if (!frame) return
    hoverNextPointRef.current = { x, y }
    if (hoverPendingRef.current) return

    const pump = async () => {
      hoverPendingRef.current = true
      try {
        while (hoverNextPointRef.current) {
          const waitMs = HOVER_THROTTLE_MS - (Date.now() - hoverLastAtRef.current)
          if (waitMs > 0) {
            await new Promise((resolve) => {
              hoverTimerRef.current = setTimeout(() => {
                hoverTimerRef.current = null
                resolve()
              }, waitMs)
            })
          }
          const pt = hoverNextPointRef.current
          if (!pt) break
          hoverNextPointRef.current = null
          hoverLastAtRef.current = Date.now()
          // 鼠标明显移动后才重置父子层级，微抖动保留用户刚调好的层级
          const moved = Math.hypot(pt.x - pickPointRef.current.x, pt.y - pickPointRef.current.y) > 6
          const depth = moved ? 0 : pickPointRef.current.depth
          pickPointRef.current = { x: pt.x, y: pt.y, depth }
          const vp = captureLayerRef.current?.getBoundingClientRect()
          const hit = await probeElementAt(frame, pt.x, pt.y, depth, {
            hostViewport: vp ? { width: vp.width, height: vp.height } : null,
          })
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

  // 选块模式下允许滚轮滚动网页，不再需要频繁切回浏览
  const handlePickWheel = (e) => {
    if (pickedTarget || !frameState.frame || !captureLayerRef.current) return
    prefetchRef.current = null
    const r = captureLayerRef.current.getBoundingClientRect()
    const acc = wheelAccumRef.current
    acc.dx += e.deltaX
    acc.dy += e.deltaY
    acc.x = Math.round(e.clientX - r.left)
    acc.y = Math.round(e.clientY - r.top)
    setHoverTarget(null)
    if (!acc.raf) {
      acc.raf = requestAnimationFrame(() => {
        const { dx, dy, x, y } = acc
        acc.dx = 0
        acc.dy = 0
        acc.raf = 0
        if (frameRef.current) {
          void scrollWebviewBy(frameRef.current, dx, dy, x, y).then(() => {
            wakePinTrackRef.current?.()
          })
        }
      })
    }
  }

  const handlePickClick = async (e) => {
    if (e.button !== 0 || !captureLayerRef.current || !frameState.frame) return
    e.preventDefault()
    e.stopPropagation()
    const r = captureLayerRef.current.getBoundingClientRect()
    const x = Math.round(e.clientX - r.left)
    const y = Math.round(e.clientY - r.top)
    // 保留点击前通过 ↑↓ 调好的父子层级，避免点击瞬间重置回最内层子元素
    const nearPrev = Math.hypot(x - pickPointRef.current.x, y - pickPointRef.current.y) <= 8
    const depth = nearPrev ? pickPointRef.current.depth : 0
    pickPointRef.current = { x, y, depth }
    const hit = await probeElementAt(frameState.frame, x, y, depth, {
      hostViewport: { width: r.width, height: r.height },
    })
    if (hit) {
      setHoverTarget(hit)
      setPickedTarget(hit)
    } else {
      showToast('info', t('ui.toastPickMiss'))
    }
  }

  const handleStepAncestor = async (delta) => {
    if (!pickedTarget || !frameState.frame) return
    const maxD = Number(pickedTarget.maxAncestorDepth) || 0
    const nextDepth = Math.max(0, Math.min(maxD, (Number(pickedTarget.ancestorDepth) || 0) + delta))
    pickPointRef.current.depth = nextDepth
    const vp = captureLayerRef.current?.getBoundingClientRect()
    const hit = await probeElementAt(frameState.frame, pickPointRef.current.x, pickPointRef.current.y, nextDepth, {
      hostViewport: vp ? { width: vp.width, height: vp.height } : null,
    })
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
      const itemPageUrl = meta.pageUrl || frameMeta.url
      const itemPageTitle = meta.pageTitle || frameMeta.title
      const scrollX = Number(meta.scrollX) || 0
      const scrollY = Number(meta.scrollY) || 0
      const sceneKey = computeSceneKey({
        pageUrl: itemPageUrl,
        scrollX,
        scrollY,
        inModal: itemBase.inModal,
        modalLabel: itemBase.modalLabel,
      })

      const id = `bm-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
      const { sessionId, items, snapshotId } = getMarkState()
      const nextIndex = items.length + 1

      // 若用户在输入批注期间已完成后台预抓图，保存时直接复用，避免再等 Electron capturePage
      const prefetchKey = buildPrefetchKey(frameMeta.url, viewport)
      const cachedPrefetch = prefetchRef.current
      const usablePrefetch = cachedPrefetch &&
        cachedPrefetch.frame === frame &&
        cachedPrefetch.key === prefetchKey &&
        Date.now() - cachedPrefetch.createdAt <= PREFETCH_MAX_AGE_MS
        ? cachedPrefetch.promise
        : null
      prefetchRef.current = null

      const settings = await fetchMarkSettings({ timeoutMs: 4000 }).catch(() => (
        getMarkState().settingsHydrated ? getMarkState().settings : null
      ))
      if (commitId !== commitSeqRef.current) return false
      if (!settings) {
        showToast('error', t('ui.toastSettingsFail'))
        return false
      }
      applyLocalSettings(settings)
      const enrichedBase = {
        ...itemBase,
        docId: meta.docId || activeDocIdRef.current || '',
        pageUrl: itemPageUrl,
        pageTitle: itemPageTitle,
        scrollX,
        scrollY,
        sceneKey,
      }
      const previewItems = [...items, { ...enrichedBase, id, index: nextIndex }]
      let captureFailReason = ''
      let detailCoveredByOverview = false
      const { shotDataUrl, overviewDataUrl } = await captureAnnotation(frame, viewport, previewItems, settings, {
        prefetchedCapture: usablePrefetch,
        onCaptureFailure: (reason) => {
          if (!captureFailReason) captureFailReason = reason
        },
        onDetailSkipped: () => {
          detailCoveredByOverview = true
        },
        onRawCaptured: (rawDataUrl) => {
          cacheRawSceneViewport(sceneKey, {
            dataUrl: rawDataUrl,
            viewport,
            pageUrl: itemPageUrl,
            pageTitle: itemPageTitle,
          })
        },
      })
      if (commitId !== commitSeqRef.current) return false
      const current = getMarkState()
      if (current.sessionId !== sessionId || current.snapshotId !== snapshotId || frame !== frameRef.current || getFrameMeta(frame).url !== frameMeta.url) {
        showToast('info', t('ui.toastStateChanged'))
        return false
      }
      const added = await addAnnotationItem(
        {
          ...enrichedBase,
          id,
          index: nextIndex,
          shotDataUrl,
          createdAt: Date.now(),
        },
        {
          pageUrl: itemPageUrl,
          pageTitle: itemPageTitle,
          viewport,
          overviewDataUrl,
          overviewSceneKey: sceneKey,
        },
      )
      if (!added || commitId !== commitSeqRef.current) return false
      applyAfterAddBehavior(settings)
      const needDetail = ['both', 'detail'].includes(settings.scope) && !detailCoveredByOverview
      const needOverview = ['both', 'overview'].includes(settings.scope)
      const allMissing = (needDetail || needOverview) && !shotDataUrl && !overviewDataUrl
      const partialMissing = (needDetail && !shotDataUrl) || (needOverview && !overviewDataUrl)
      if (allMissing) {
        showToast('error', t('ui.toastAddedNoShot', { index: nextIndex, reason: formatCaptureReason(t, captureFailReason) }), 5000)
      } else if (partialMissing) {
        showToast('info', t('ui.toastAddedPartialReason', { index: nextIndex, reason: formatCaptureReason(t, captureFailReason) }), 4200)
      }
      else showToast('ok', t('ui.toastAdded', { index: nextIndex, kind: t(itemBase.kind === 'region' ? 'ui.region' : 'ui.pick') }))
      return true
    } catch (error) {
      if (commitId === commitSeqRef.current) {
        showToast('error', t('ui.toastSaveFail', { reason: error?.message || '' }))
      }
      return false
    }
  }

  // 在批注列表对缺图条目一键补拍，复用当前视口重新裁剪局部图与同场景总览图
  const handleRecaptureItem = async (item) => {
    const frame = frameRef.current
    const viewport = frameState.rect
      ? { width: frameState.rect.width, height: frameState.rect.height }
      : null
    if (!frame || !viewport || !item) {
      showToast('error', t('ui.toastRecaptureFail', { reason: formatCaptureReason(t, 'detached') }))
      return false
    }
    const settings = await fetchMarkSettings({ timeoutMs: 4000 }).catch(() => (
      getMarkState().settingsHydrated ? getMarkState().settings : null
    ))
    if (!settings) {
      showToast('error', t('ui.toastSettingsFail'))
      return false
    }
    applyLocalSettings(settings)
    const livePin = getMarkState().livePins?.[item.id]
    const targetRect = livePin?.visible && livePin?.rect ? livePin.rect : item.rect
    const allItems = getMarkState().items
    const targetWithRect = { ...item, rect: targetRect }
    const orderedItems = [...allItems.filter((entry) => entry.id !== item.id), targetWithRect]
    let failReason = ''
    const { shotDataUrl, overviewDataUrl } = await captureAnnotation(frame, viewport, orderedItems, settings, {
      onCaptureFailure: (reason) => {
        if (!failReason) failReason = reason
      },
      onRawCaptured: (rawDataUrl) => {
        if (item.sceneKey) {
          cacheRawSceneViewport(item.sceneKey, {
            dataUrl: rawDataUrl,
            viewport,
            pageUrl: item.pageUrl,
            pageTitle: item.pageTitle,
          })
        }
      },
    })
    if (!shotDataUrl && !overviewDataUrl) {
      showToast('error', t('ui.toastRecaptureFail', { reason: formatCaptureReason(t, failReason) }), 4200)
      return false
    }
    const frameMeta = getFrameMeta(frame)
    const ok = await recaptureAnnotationItem(item.id, {
      shotDataUrl,
      overviewDataUrl,
      overviewSceneKey: item.sceneKey || '',
      pageUrl: frameMeta.url || item.pageUrl,
      pageTitle: frameMeta.title || item.pageTitle,
      viewport,
    })
    if (ok) showToast('ok', t('ui.toastRecaptured', { index: item.index }))
    return ok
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
        docId: pickedTarget.docId,
        pageUrl: pickedTarget.pageUrl,
        pageTitle: pickedTarget.pageTitle,
        scrollX: pickedTarget.scrollX,
        scrollY: pickedTarget.scrollY,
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
        label: t('ui.regionLabel', { width: regionPayload.rect.width, height: regionPayload.rect.height }),
        text: '',
        inModal: regionPayload.inModal,
        modalLabel: regionPayload.modalLabel,
        rect: regionPayload.rect,
        includedElements: regionPayload.includedElements,
        anchor: regionPayload.anchor || null,
      },
      {
        docId: regionPayload.docId,
        pageUrl: regionPayload.pageUrl,
        pageTitle: regionPayload.pageTitle,
        scrollX: regionPayload.scrollX,
        scrollY: regionPayload.scrollY,
      },
    )
  }

  const handleSendAll = () => sendAllToAgent()

  const viewport = frameState.rect
    ? { width: frameState.rect.width, height: frameState.rect.height }
    : null
  const activeReticle = pickedTarget || hoverTarget
  const currentUrl = frameState.url
  const composerPopoverStyle = computeComposerPopoverStyle(store.composerAnchorRect)

  // 页面、视口或截图范围变化时清空旧的预抓图缓存
  useEffect(() => {
    prefetchRef.current = null
  }, [frameState.frame, frameState.url, frameState.docKey, viewport?.width, viewport?.height, store.settings.scope])

  // 选块或画完框选弹出批注浮窗后，趁用户打字时在后台静默预抓一帧视口底图，点保存时零等待
  useEffect(() => {
    const waitingForComment = Boolean(pickedTarget) || (store.mode === 'region' && regionHasBox)
    if (!waitingForComment) {
      prefetchRef.current = null
      return undefined
    }
    if (store.settings.scope === 'none' || !frameState.frame || !viewport) return undefined
    const frame = frameState.frame
    const key = buildPrefetchKey(frameState.url, viewport)
    const existing = prefetchRef.current
    if (existing && existing.frame === frame && existing.key === key && Date.now() - existing.createdAt < 30000) {
      return undefined
    }
    const timer = setTimeout(() => {
      const latest = prefetchRef.current
      if (latest && latest.frame === frame && latest.key === key && Date.now() - latest.createdAt < 30000) return
      const promise = captureWebviewViewport(frame, { viewport, onFailure: () => {} }).catch(() => null)
      prefetchRef.current = { frame, key, createdAt: Date.now(), promise }
    }, 90)
    return () => clearTimeout(timer)
  }, [pickedTarget, store.mode, regionHasBox, store.settings.scope, frameState.frame, frameState.url, viewport?.width, viewport?.height])

  const samePageItems = store.items.filter((item) => isSamePageDocument(item, activeDocId, currentUrl))
  const showOffscreenCompass = Boolean(store.pinsVisible && store.mode !== 'region' && samePageItems.length > 0)
  const topOffscreen = showOffscreenCompass
    ? samePageItems.filter((item) => store.livePins[item.id]?.visible === false && store.livePins[item.id]?.offscreenDir === 'top')
    : []
  const bottomOffscreen = showOffscreenCompass
    ? samePageItems.filter((item) => store.livePins[item.id]?.visible === false && store.livePins[item.id]?.offscreenDir === 'bottom')
    : []
  const hasTopBanner = Boolean(store.toast || (store.mode === 'pick' && !pickedTarget))

  const jumpToItem = (item) => {
    if (frameRef.current) {
      void scrollToPin(frameRef.current, item).then(() => {
        wakePinTrackRef.current?.(1000)
      })
    }
    flashHighlightItem(item.id, 2200)
  }

  return (
    <>
      {/* 1. 侧栏浏览器宿主覆盖层：系统弹窗打开时自动退让，绝不压过 DSH 设置或确认框 */}
      {frameState.frame && frameState.rect && !frameState.modalBlocked ? (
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

          {/* 已添加批注的编号角标与轮廓框（按实时追踪坐标与弹窗/滚动容器裁剪区精确渲染） */}
          {store.mode !== 'region' && (store.pinsVisible || store.highlightItemId) ? (
            <div className="bm-pins-layer">
              {samePageItems
                .filter((item) => store.pinsVisible || item.id === store.highlightItemId)
                .map((item) => {
                  const tracked = Object.prototype.hasOwnProperty.call(store.livePins, item.id)
                    ? store.livePins[item.id]
                    : null
                  // 追踪结果到达后严格服从可见性（滚出视野或弹窗关闭时立即隐藏）
                  if (tracked && (!tracked.visible || !tracked.rect)) return null
                  // 未完成首帧追踪前不盲画旧坐标，避免滚屏切换瞬间闪现错位残影
                  if (!tracked) return null
                  const rect = tracked.rect
                  const clip = tracked.clip || (viewport ? { x: 0, y: 0, width: viewport.width, height: viewport.height } : null)
                  if (!clip || clip.width < 2 || clip.height < 2) return null
                  const relX = rect.x - clip.x
                  const relY = rect.y - clip.y
                  // 当框体边缘接近裁剪区顶部/左侧时，自动将编号角标内收至可见区，避免角标被切半
                  const badgeLeft = Math.min(Math.max(2 - relX, -10), Math.max(2, rect.width - 24))
                  const badgeTop = Math.min(Math.max(2 - relY, -10), Math.max(2, rect.height - 24))
                  const isFlashed = store.highlightItemId === item.id
                  const isEditing = editingPin?.id === item.id
                  return (
                    <div
                      key={item.id}
                      className="bm-pin-clip"
                      style={{
                        left: `${clip.x}px`,
                        top: `${clip.y}px`,
                        width: `${clip.width}px`,
                        height: `${clip.height}px`,
                      }}
                    >
                      <div
                        className={`bm-pin-box is-${item.kind}${isFlashed ? ' is-flash' : ''}${isEditing ? ' is-active' : ''}`}
                        style={{
                          transform: `translate3d(${relX}px, ${relY}px, 0)`,
                          width: `${rect.width}px`,
                          height: `${rect.height}px`,
                        }}
                      >
                        <button
                          type="button"
                          className={`bm-pin-badge is-${item.kind}`}
                          style={{ left: `${badgeLeft}px`, top: `${badgeTop}px` }}
                          title={t('ui.pinTooltip', { index: item.index, text: item.comment || item.label || t('ui.pinEditDefault') })}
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
                    </div>
                  )
                })}
            </div>
          ) : null}

          {/* 离屏边缘快捷回跳胶囊：滚出视口的同页标记轻提示，点击平滑滚回原位 */}
          {topOffscreen.length > 0 ? (
            <div className={`bm-compass-bar is-top${hasTopBanner ? ' is-shifted' : ''}`}>
              {topOffscreen.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className={`bm-compass-chip is-${item.kind}`}
                  title={t('ui.jumpToMark', { index: item.index, text: item.comment || item.label || '' })}
                  onMouseDown={(e) => e.stopPropagation()}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation()
                    jumpToItem(item)
                  }}
                >
                  <span aria-hidden="true">↑</span>
                  <span>#{item.index}</span>
                </button>
              ))}
            </div>
          ) : null}

          {bottomOffscreen.length > 0 && !store.drawerOpen && !store.quickSettingsOpen ? (
            <div className="bm-compass-bar is-bottom">
              {bottomOffscreen.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className={`bm-compass-chip is-${item.kind}`}
                  title={t('ui.jumpToMark', { index: item.index, text: item.comment || item.label || '' })}
                  onMouseDown={(e) => e.stopPropagation()}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation()
                    jumpToItem(item)
                  }}
                >
                  <span aria-hidden="true">↓</span>
                  <span>#{item.index}</span>
                </button>
              ))}
            </div>
          ) : null}

          {/* 选块模式捕获层：支持滚轮滚页、保留 ↑↓ 层级、未写字时直接点击切换元素 */}
          {store.mode === 'pick' ? (
            <div
              ref={captureLayerRef}
              className={`bm-pick-layer${pickedTarget ? ' is-locked' : ''}`}
              onPointerMove={handlePickMove}
              onWheel={handlePickWheel}
              onPointerLeave={() => {
                if (!pickedTarget) setHoverTarget(null)
              }}
              onPointerDown={(e) => {
                if (e.button !== 0) return
                if (!pickedTarget || !popoverDirtyRef.current) {
                  void handlePickClick(e)
                }
              }}
            >
              {!pickedTarget ? (
                <div className="bm-stage-hint">{t('ui.pickHint')}</div>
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
                    {activeReticle.inModal ? <span className="bm-reticle-modal">{t('ui.modalBadge')}</span> : null}
                    <span>{activeReticle.label || `<${activeReticle.tag}>`}</span>
                    <span className="bm-reticle-dim">
                      {activeReticle.rect.width}×{activeReticle.rect.height}
                    </span>
                  </div>
                </div>
              ) : null}

              {pickedTarget?.rect ? (
                <CommentPopover
                  t={t}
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
                  onDirtyChange={(dirty) => { popoverDirtyRef.current = dirty }}
                  onStepAncestor={handleStepAncestor}
                  onCancel={() => {
                    commitSeqRef.current += 1
                    popoverDirtyRef.current = false
                    setPickedTarget(null)
                  }}
                  onSubmit={handleConfirmElement}
                />
              ) : null}
            </div>
          ) : null}

          {/* 截图式可调大小框选层（按文档主路径隔离选框草稿） */}
          {store.mode === 'region' && viewport ? (
            <RegionBoxLayer
              key={frameState.docKey || 'region'}
              t={t}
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
              t={t}
              kind={editingPin.kind}
              anchorRect={store.livePins[editingPin.id]?.rect || editingPin.rect}
              viewport={viewport}
              title={`#${editingPin.index} ${editingPin.label || t('ui.markShort')}`}
              tooltip={editingPin.selector || `${editingPin.rect.width} × ${editingPin.rect.height} px`}
              inModal={editingPin.inModal}
              modalLabel={editingPin.modalLabel}
              initialComment={editingPin.comment || ''}
              submitLabel={t('ui.saveEdit')}
              reserveBottomPx={62}
              onCancel={() => setEditingPin(null)}
              onSubmit={async (nextComment) => {
                if (!await updateAnnotationComment(editingPin.id, nextComment)) return
                setEditingPin(null)
                showToast('ok', t('ui.toastUpdated', { index: editingPin.index }))
              }}
            />
          ) : null}

          {/* 批注清单抽屉 */}
          {store.drawerOpen ? (
            <AnnotationsDrawer
              t={t}
              items={store.items}
              overviewShots={store.overviewShots}
              overviewShot={store.overviewShot}
              settings={store.settings}
              sending={store.sending}
              onSelectItem={(item) => {
                setDrawerOpen(false)
                setMode('browse')
                if (frameRef.current) {
                  void scrollToPin(frameRef.current, item).then(() => {
                    wakePinTrackRef.current?.(1000)
                  })
                }
                flashHighlightItem(item.id, 2200)
              }}
              onPreviewImage={(src, alt) => openLightbox(src, alt)}
              onOpenQuickSettings={() => setQuickSettingsOpen(true)}
              onUpdateComment={(id, text) => updateAnnotationComment(id, text)}
              onRecaptureItem={handleRecaptureItem}
              onDeleteItem={(id) => void deleteAnnotationItem(id)}
              onClearAll={() => void clearAllAnnotations()}
              onSendAll={() => void handleSendAll()}
              onClose={() => setDrawerOpen(false)}
            />
          ) : null}

          {/* 底部悬浮胶囊工具栏（框选已画框时隐藏让位，避免遮挡底部手柄） */}
          <FloatingDock
            t={t}
            mode={store.mode}
            count={store.items.length}
            pinsVisible={store.pinsVisible}
            collapsed={store.collapsed}
            drawerOpen={store.drawerOpen}
            quickSettingsOpen={store.quickSettingsOpen}
            settings={store.settings}
            sending={store.sending || store.syncing}
            hidden={store.mode === 'region' && regionHasBox}
            viewport={viewport}
            onChangeMode={setMode}
            onTogglePins={togglePinsVisible}
            onToggleDrawer={() => setDrawerOpen((v) => !v)}
            onToggleQuickSettings={(next) => setQuickSettingsOpen((v) => (typeof next === 'boolean' ? next : !v))}
            onUpdateQuickSettings={updateQuickSettings}
            onToggleCollapsed={toggleCollapsed}
            onSend={() => void handleSendAll()}
          />
        </div>
      ) : null}

      {/* 2. 对话输入框胶囊展开的批注预览浮卡（锚定于胶囊正上方，点外部即收起） */}
      {store.composerOpen && store.items.length > 0 ? (
        <div
          className="bm-composer-popover"
          style={composerPopoverStyle}
          onMouseDown={(e) => e.stopPropagation()}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <div className="bm-drawer-head">
            <div className="bm-drawer-title">
              <span>{t('ui.drawerTitle')}</span>
              <span className="bm-count-badge">{store.items.length}</span>
            </div>
            <button type="button" className="bm-icon-btn sm" title={t('ui.collapse')} onClick={() => setComposerOpen(false)}>
              <IconClose />
            </button>
          </div>
          <div className="bm-composer-note">
            {store.settings.scope === 'none'
              ? t('ui.composerNoteNoImages')
              : store.settings.autoAttach
                ? t('ui.composerNoteAuto')
                : t('ui.composerNoteManual')}
          </div>
          <ul className="bm-drawer-list">
            {store.items.map((item) => {
              const thumb = item.shotDataUrl || shotUrl(item.shot) || resolveSceneOverviewThumb(item, store.overviewShots, store.overviewShot)
              return (
                <li key={item.id} className="bm-drawer-row">
                  <div className="bm-drawer-content">
                    <button
                      type="button"
                      className="bm-drawer-main"
                      onClick={() => {
                        if (frameRef.current) {
                          void scrollToPin(frameRef.current, item).then(() => {
                            wakePinTrackRef.current?.(1000)
                          })
                        }
                        flashHighlightItem(item.id, 2200)
                      }}
                    >
                      <div className="bm-drawer-row-top">
                        <span className={`bm-num-dot is-${item.kind}`}>{item.index}</span>
                        <span className={`bm-kind-tag is-${item.kind}`}>
                          {t(item.kind === 'region' ? 'ui.region' : 'ui.pick')}
                        </span>
                        {item.inModal ? <span className="bm-modal-tag">{t('ui.modalBadge')}</span> : null}
                        <span className="bm-drawer-target">
                          {item.kind === 'region'
                            ? `${item.rect?.width || 0}×${item.rect?.height || 0} px`
                            : item.label || item.selector}
                        </span>
                      </div>
                      <div className="bm-drawer-comment">
                        {item.comment || <span className="bm-muted">{t('ui.noText')}</span>}
                      </div>
                    </button>
                  </div>
                  <div className="bm-drawer-side">
                    {thumb ? (
                      <button
                        type="button"
                        className="bm-thumb-btn"
                        title={t('ui.lightboxZoomHint')}
                        onClick={() => openLightbox(thumb, `#${item.index} ${item.comment || ''}`)}
                      >
                        <img className="bm-thumb" src={thumb} alt={`#${item.index}`} />
                      </button>
                    ) : store.settings.scope !== 'none' ? (
                      <div className="bm-missing-shot">
                        <span className="bm-missing-shot-tag">{t('ui.missingShot')}</span>
                        <button
                          type="button"
                          className="bm-link-btn is-accent"
                          disabled={store.sending || store.syncing || recapturingId === item.id}
                          onClick={async () => {
                            setRecapturingId(item.id)
                            try {
                              await handleRecaptureItem(item)
                            } finally {
                              setRecapturingId((cur) => (cur === item.id ? null : cur))
                            }
                          }}
                        >
                          {recapturingId === item.id ? t('ui.recapturing') : t('ui.recapture')}
                        </button>
                      </div>
                    ) : null}
                    <button
                      type="button"
                      className="bm-icon-btn sm danger"
                      title={t('ui.remove')}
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
              {t('ui.clear')}
            </button>
            <button
              type="button"
              className="bm-btn primary sm"
              disabled={store.sending || store.syncing}
              onClick={() => void handleSendAll()}
            >
              <IconSend size={12} />
              <span>{store.sending ? t('ui.sendingEllipsis') : t('ui.sendNow')}</span>
            </button>
          </div>
        </div>
      ) : null}

      {/* 3. 截图大图预览灯箱（点击遮罩或按 Esc 关闭） */}
      {store.lightbox ? (
        <div
          className="bm-lightbox"
          role="dialog"
          aria-modal="true"
          aria-label={store.lightbox.alt || t('receiptOverview')}
          onClick={closeLightbox}
        >
          <div className="bm-lightbox-inner" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              className="bm-lightbox-close"
              title={t('ui.lightboxClose')}
              aria-label={t('ui.lightboxClose')}
              onClick={closeLightbox}
            >
              <IconClose size={16} />
            </button>
            <img className="bm-lightbox-img" src={store.lightbox.src} alt={store.lightbox.alt || ''} />
            {store.lightbox.alt ? <div className="bm-lightbox-caption">{store.lightbox.alt}</div> : null}
          </div>
        </div>
      ) : null}
    </>
  )
}
