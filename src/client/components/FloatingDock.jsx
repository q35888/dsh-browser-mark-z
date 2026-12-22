import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  IconCursor,
  IconEye,
  IconEyeOff,
  IconGrip,
  IconList,
  IconMarkBadge,
  IconMinimize,
  IconPick,
  IconRegion,
  IconSend,
} from './Icons.jsx'
import { SlidingTabs } from './SlidingTabs.jsx'

/**
 * 浏览器底部悬浮工具栏（渲染于 DSH 宿主层，绝不受网页弹窗与虚化遮罩阻挡）。
 */
export function FloatingDock({
  mode,
  count,
  pinsVisible,
  collapsed,
  drawerOpen,
  sending,
  hidden = false,
  viewport,
  onChangeMode,
  onTogglePins,
  onToggleDrawer,
  onToggleCollapsed,
  onSend,
}) {
  const [offset, setOffset] = useState({ x: 0, y: 0 })
  const dragCleanupRef = useRef(null)

  const modeItems = useMemo(
    () => [
      { id: 'browse', label: '浏览', icon: <IconCursor />, title: '正常浏览网页 (Esc)' },
      { id: 'pick', label: '选块', icon: <IconPick />, title: '点击网页或弹窗元素添加批注' },
      { id: 'region', label: '框选', icon: <IconRegion />, title: '拖拽可调选框圈选区域批注' },
    ],
    [],
  )

  useEffect(() => () => {
    dragCleanupRef.current?.()
    dragCleanupRef.current = null
  }, [])

  const startDrag = (e) => {
    if (e.button !== 0) return
    e.preventDefault()
    e.stopPropagation()
    dragCleanupRef.current?.()

    const startX = e.clientX
    const startY = e.clientY
    const originX = offset.x
    const originY = offset.y
    const maxShiftX = Math.max(0, (viewport?.width || 420) / 2 - 90)
    const maxShiftUp = Math.max(0, (viewport?.height || 500) - 86)

    const onMove = (ev) => {
      const nx = Math.max(-maxShiftX, Math.min(maxShiftX, originX + (ev.clientX - startX)))
      const ny = Math.max(-maxShiftUp, Math.min(8, originY + (ev.clientY - startY)))
      setOffset({ x: Math.round(nx), y: Math.round(ny) })
    }
    const cleanup = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', cleanup)
      window.removeEventListener('pointercancel', cleanup)
      if (dragCleanupRef.current === cleanup) dragCleanupRef.current = null
    }
    dragCleanupRef.current = cleanup
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', cleanup)
    window.addEventListener('pointercancel', cleanup)
  }

  if (hidden) return null

  if (collapsed) {
    return (
      <div
        className="bm-dock-collapsed"
        onMouseDown={(e) => e.stopPropagation()}
        onPointerDown={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          className="bm-fab"
          title="展开批注工具栏"
          onClick={onToggleCollapsed}
        >
          <IconMarkBadge size={14} />
          <span>批注</span>
          {count > 0 ? <span className="bm-count-badge">{count}</span> : null}
        </button>
      </div>
    )
  }

  return (
    <div
      className="bm-dock-wrap"
      style={{ transform: `translate(calc(-50% + ${offset.x}px), ${offset.y}px)` }}
      onMouseDown={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="bm-dock" role="toolbar" aria-label="页面批注工具栏">
        <button
          type="button"
          className="bm-grip"
          title="拖拽移动"
          aria-label="拖拽移动工具栏"
          onPointerDown={startDrag}
        >
          <IconGrip />
        </button>

        <SlidingTabs
          items={modeItems}
          value={mode}
          onChange={onChangeMode}
          ariaLabel="批注模式"
        />

        <span className="bm-divider" aria-hidden="true" />

        <button
          type="button"
          className={`bm-tool-btn${drawerOpen ? ' active' : ''}`}
          title={count > 0 ? `查看 ${count} 条批注` : '批注列表'}
          onClick={onToggleDrawer}
        >
          <IconList />
          {count > 0 ? <span className="bm-count-badge">{count}</span> : null}
        </button>

        {count > 0 ? (
          <button
            type="button"
            className={`bm-tool-btn${!pinsVisible ? ' is-muted' : ''}`}
            title={pinsVisible ? '隐藏标记' : '显示标记'}
            onClick={onTogglePins}
          >
            {pinsVisible ? <IconEye /> : <IconEyeOff />}
          </button>
        ) : null}

        {count > 0 ? (
          <button
            type="button"
            className="bm-send-btn"
            disabled={sending}
            title="立即发送给 Agent"
            onClick={onSend}
          >
            <IconSend />
            <span>{sending ? '发送中' : '发送'}</span>
          </button>
        ) : null}

        <button
          type="button"
          className="bm-tool-btn bm-collapse-btn"
          title="收起"
          onClick={onToggleCollapsed}
        >
          <IconMinimize />
        </button>
      </div>
    </div>
  )
}
