import React, { useEffect, useRef, useState } from 'react'
import { createFallbackTranslator } from '../core/uiLocale.js'
import { probeElementsInRect } from '../core/webviewProbe.js'
import { CommentPopover } from './CommentPopover.jsx'

const MIN_SIZE = 20
const HANDLE_IDS = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']
const fallbackT = createFallbackTranslator('zh')

function clampBox(box, vw, vh) {
  const maxW = Math.max(MIN_SIZE, vw)
  const maxH = Math.max(MIN_SIZE, vh)
  const width = Math.max(MIN_SIZE, Math.min(maxW, Math.round(box.width)))
  const height = Math.max(MIN_SIZE, Math.min(maxH, Math.round(box.height)))
  const x = Math.max(0, Math.min(Math.max(0, vw - width), Math.round(box.x)))
  const y = Math.max(0, Math.min(Math.max(0, vh - height), Math.round(box.y)))
  return { x, y, width, height }
}

/**
 * 截图式可调框选层：
 * 1) 拖拽画框（四面遮罩，选区内部 100% 清晰）；
 * 2) 松手保留 8 个边角拖拽手柄与整体平移，随时滑动微调大小；
 * 3) 草稿文字提升至本层，重画选框不会丢失已写批注；
 * 4) 有选框时通知父层隐藏底部工具栏让出空间，彻底杜绝遮挡。
 */
export function RegionBoxLayer({
  t = fallbackT,
  frame,
  viewport,
  defaultIncludeDom = true,
  onBoxActiveChange,
  onConfirmRegion,
  onCancelMode,
}) {
  const layerRef = useRef(null)
  const [box, setBox] = useState(null)
  const [draftComment, setDraftComment] = useState('')
  const [dragState, setDragState] = useState(null)
  const [probeInfo, setProbeInfo] = useState(null)
  const [includeDom, setIncludeDom] = useState(Boolean(defaultIncludeDom))
  const probeSeqRef = useRef(0)

  useEffect(() => {
    if (!box) setIncludeDom(Boolean(defaultIncludeDom))
  }, [defaultIncludeDom, box])

  const vw = Math.max(1, viewport.width)
  const vh = Math.max(1, viewport.height)

  // 通知上层是否存在已画选框，用于隐藏底部工具栏避免遮挡底部手柄
  useEffect(() => {
    onBoxActiveChange?.(Boolean(box))
    return () => onBoxActiveChange?.(false)
  }, [Boolean(box), onBoxActiveChange])

  // 视口尺寸变化时立刻夹紧选框到可视区内
  useEffect(() => {
    setBox((prev) => (prev ? clampBox(prev, vw, vh) : prev))
  }, [vw, vh])

  // 选框稳定后探测框内元素与弹窗归属（附带宿主视口用于缩放换算）
  useEffect(() => {
    if (!box || dragState) return undefined
    const seq = ++probeSeqRef.current
    const timer = setTimeout(() => {
      void probeElementsInRect(frame, box, { hostViewport: viewport }).then((info) => {
        if (probeSeqRef.current !== seq) return
        setProbeInfo(info)
      })
    }, 80)
    return () => clearTimeout(timer)
  }, [box, dragState, frame, viewport])

  const getLocalPoint = (clientX, clientY) => {
    const el = layerRef.current
    if (!el) return { x: 0, y: 0 }
    const r = el.getBoundingClientRect()
    return {
      x: Math.max(0, Math.min(vw, clientX - r.left)),
      y: Math.max(0, Math.min(vh, clientY - r.top)),
    }
  }

  useEffect(() => {
    if (!dragState) return undefined

    const handleMove = (e) => {
      const pt = getLocalPoint(e.clientX, e.clientY)
      if (dragState.kind === 'draw') {
        const left = Math.min(dragState.startX, pt.x)
        const top = Math.min(dragState.startY, pt.y)
        const width = Math.abs(pt.x - dragState.startX)
        const height = Math.abs(pt.y - dragState.startY)
        setBox({
          x: Math.round(left),
          y: Math.round(top),
          width: Math.max(2, Math.round(width)),
          height: Math.max(2, Math.round(height)),
        })
        return
      }

      const dx = pt.x - dragState.startX
      const dy = pt.y - dragState.startY
      const o = dragState.originBox

      if (dragState.kind === 'move') {
        setBox(clampBox({ x: o.x + dx, y: o.y + dy, width: o.width, height: o.height }, vw, vh))
        return
      }

      if (dragState.kind === 'resize') {
        const h = dragState.handle
        let left = o.x
        let top = o.y
        let right = o.x + o.width
        let bottom = o.y + o.height

        if (h.includes('w')) left = Math.max(0, Math.min(right - MIN_SIZE, o.x + dx))
        if (h.includes('e')) right = Math.min(vw, Math.max(left + MIN_SIZE, o.x + o.width + dx))
        if (h.includes('n')) top = Math.max(0, Math.min(bottom - MIN_SIZE, o.y + dy))
        if (h.includes('s')) bottom = Math.min(vh, Math.max(top + MIN_SIZE, o.y + o.height + dy))

        setBox({
          x: Math.round(left),
          y: Math.round(top),
          width: Math.max(MIN_SIZE, Math.round(right - left)),
          height: Math.max(MIN_SIZE, Math.round(bottom - top)),
        })
      }
    }

    const handleUp = () => {
      if (dragState.kind === 'draw') {
        setBox((prev) => {
          if (!prev || (prev.width < 12 && prev.height < 12)) {
            if (dragState.prevBox) return dragState.prevBox
            const defW = Math.min(240, Math.max(120, Math.round(vw * 0.45)))
            const defH = Math.min(140, Math.max(88, Math.round(vh * 0.25)))
            return clampBox(
              { x: dragState.startX - defW / 2, y: dragState.startY - defH / 2, width: defW, height: defH },
              vw,
              vh,
            )
          }
          return clampBox(prev, vw, vh)
        })
      }
      setDragState(null)
    }

    const handleCancel = () => {
      // pointercancel 取消手势，恢复原选框而不误提交
      if (dragState.kind === 'draw') {
        setBox(dragState.prevBox || null)
      } else if (dragState.originBox) {
        setBox(dragState.originBox)
      }
      setDragState(null)
    }

    window.addEventListener('pointermove', handleMove)
    window.addEventListener('pointerup', handleUp)
    window.addEventListener('pointercancel', handleCancel)
    return () => {
      window.removeEventListener('pointermove', handleMove)
      window.removeEventListener('pointerup', handleUp)
      window.removeEventListener('pointercancel', handleCancel)
    }
  }, [dragState, vw, vh])

  const startDraw = (e) => {
    if (e.button !== 0) return
    e.preventDefault()
    e.stopPropagation()
    const pt = getLocalPoint(e.clientX, e.clientY)
    setProbeInfo(null)
    const prevBox = box
    setBox({ x: Math.round(pt.x), y: Math.round(pt.y), width: 2, height: 2 })
    setDragState({ kind: 'draw', startX: pt.x, startY: pt.y, prevBox })
  }

  const startMove = (e) => {
    if (e.button !== 0 || !box) return
    e.preventDefault()
    e.stopPropagation()
    const pt = getLocalPoint(e.clientX, e.clientY)
    setDragState({ kind: 'move', startX: pt.x, startY: pt.y, originBox: { ...box } })
  }

  const startResize = (handle, e) => {
    if (e.button !== 0 || !box) return
    e.preventDefault()
    e.stopPropagation()
    const pt = getLocalPoint(e.clientX, e.clientY)
    setDragState({ kind: 'resize', handle, startX: pt.x, startY: pt.y, originBox: { ...box } })
  }

  const handleReset = () => {
    // 保留 draftComment，用户重画选区后不用重写评论
    setBox(null)
    setProbeInfo(null)
  }

  const handleSubmit = async (comment) => {
    if (!box) return
    const added = await onConfirmRegion({
      rect: box,
      comment,
      inModal: Boolean(probeInfo?.inModal),
      modalLabel: probeInfo?.modalLabel || '',
      includedElements: includeDom ? (probeInfo?.includedElements || []) : [],
      anchor: probeInfo?.anchor || null,
      docId: probeInfo?.docId || '',
      pageUrl: probeInfo?.pageUrl || '',
      pageTitle: probeInfo?.pageTitle || '',
      scrollX: probeInfo?.scrollX || 0,
      scrollY: probeInfo?.scrollY || 0,
    })
    if (added === false) return
    setBox(null)
    setDraftComment('')
    setProbeInfo(null)
  }

  const sizeInside = box && box.y < 30

  return (
    <div
      ref={layerRef}
      className={`bm-region-layer${box ? ' has-box' : ''}`}
      onPointerDown={startDraw}
    >
      {!box ? (
        <>
          <div className="bm-dim-full" />
          <div className="bm-stage-hint">{t('ui.regionHint')}</div>
        </>
      ) : (
        <>
          {/* 四面遮罩：选框内部始终清晰 */}
          <div className="bm-dim-part" style={{ left: 0, top: 0, width: '100%', height: `${box.y}px` }} />
          <div
            className="bm-dim-part"
            style={{ left: 0, top: `${box.y}px`, width: `${box.x}px`, height: `${box.height}px` }}
          />
          <div
            className="bm-dim-part"
            style={{
              left: `${box.x + box.width}px`,
              top: `${box.y}px`,
              width: `${Math.max(0, vw - box.x - box.width)}px`,
              height: `${box.height}px`,
            }}
          />
          <div
            className="bm-dim-part"
            style={{
              left: 0,
              top: `${box.y + box.height}px`,
              width: '100%',
              height: `${Math.max(0, vh - box.y - box.height)}px`,
            }}
          />

          {/* 顶部轻退出条（底部工具栏此时已隐藏让位） */}
          <button
            type="button"
            className="bm-region-exit"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation()
              onCancelMode()
            }}
          >
            {t('ui.exitRegion')}
          </button>

          {/* 8 手柄可调大小选框 */}
          <div
            className={`bm-region-box${dragState ? ' is-dragging' : ''}`}
            style={{
              left: `${box.x}px`,
              top: `${box.y}px`,
              width: `${box.width}px`,
              height: `${box.height}px`,
            }}
            onPointerDown={startMove}
          >
            <div className={`bm-region-size${sizeInside ? ' is-inside' : ''}`}>
              {box.width} × {box.height}
            </div>
            {HANDLE_IDS.map((id) => {
              const label = t(`ui.handle.${id}`)
              return (
                <div
                  key={id}
                  className={`bm-handle bm-handle-${id}`}
                  onPointerDown={(e) => startResize(id, e)}
                  role="button"
                  tabIndex={-1}
                  aria-label={label}
                  title={label}
                />
              )
            })}
          </div>

          {!dragState || dragState.kind !== 'draw' ? (
            <CommentPopover
              t={t}
              kind="region"
              anchorRect={box}
              viewport={viewport}
              title={t('ui.regionTitleDim', { width: box.width, height: box.height })}
              tooltip={
                probeInfo?.includedElements?.length > 0
                  ? probeInfo.includedElements.slice(0, 3).map((e) => e.selector || e.tag).join(', ')
                  : ''
              }
              inModal={Boolean(probeInfo?.inModal)}
              modalLabel={probeInfo?.modalLabel || ''}
              includedElementsCount={probeInfo?.includedElements?.length || 0}
              includeDomElements={includeDom}
              onToggleIncludeDom={setIncludeDom}
              value={draftComment}
              onChangeValue={setDraftComment}
              dimmed={Boolean(dragState)}
              reserveBottomPx={0}
              onRedraw={handleReset}
              onCancel={() => {
                setDraftComment('')
                onCancelMode()
              }}
              onSubmit={handleSubmit}
            />
          ) : null}
        </>
      )}
    </div>
  )
}
