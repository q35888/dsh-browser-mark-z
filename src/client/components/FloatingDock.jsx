import React, { useEffect, useMemo, useRef, useState } from 'react'
import { createFallbackTranslator } from '../core/uiLocale.js'
import {
  IconClose,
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
  IconSliders,
} from './Icons.jsx'
import { SlidingTabs } from './SlidingTabs.jsx'

const fallbackT = createFallbackTranslator('zh')

function QuickSettingsPopover({ t, settings, onUpdate, onClose }) {
  const scopeOptions = [
    { id: 'both', label: t('settings.scope.both') },
    { id: 'detail', label: t('settings.scope.detail') },
    { id: 'overview', label: t('settings.scope.overview') },
    { id: 'none', label: t('settings.scope.none') },
  ]
  const qualityOptions = [
    { id: 'compact', label: t('settings.quality.compact') },
    { id: 'balanced', label: t('settings.quality.balanced') },
    { id: 'high', label: t('settings.quality.high') },
  ]
  const afterAddOptions = [
    { id: 'stay', label: t('settings.afterAdd.stay') },
    { id: 'browse', label: t('settings.afterAdd.browse') },
  ]
  const imagesOff = settings.scope === 'none'

  return (
    <div
      className="bm-quick-popover"
      onMouseDown={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="bm-drawer-head">
        <div className="bm-drawer-title">
          <IconSliders size={13} />
          <span>{t('ui.quickTitle')}</span>
        </div>
        <button type="button" className="bm-icon-btn sm" title={t('ui.close')} onClick={onClose}>
          <IconClose />
        </button>
      </div>
      <div className="bm-quick-body">
        <div className="bm-quick-group">
          <div className="bm-quick-label">{t('ui.quickScope')}</div>
          <div className="bm-quick-pills is-2col">
            {scopeOptions.map((opt) => (
              <button
                key={opt.id}
                type="button"
                className={`bm-quick-pill${settings.scope === opt.id ? ' active' : ''}`}
                onClick={() => onUpdate({ scope: opt.id })}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <div className="bm-quick-group">
          <div className="bm-quick-label">{t('ui.quickQuality')}</div>
          <div className="bm-quick-pills is-3col">
            {qualityOptions.map((opt) => (
              <button
                key={opt.id}
                type="button"
                disabled={imagesOff}
                className={`bm-quick-pill${settings.quality === opt.id ? ' active' : ''}`}
                onClick={() => onUpdate({ quality: opt.id })}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <div className="bm-quick-group">
          <div className="bm-quick-label">{t('ui.quickAfterAdd')}</div>
          <div className="bm-quick-pills is-2col">
            {afterAddOptions.map((opt) => (
              <button
                key={opt.id}
                type="button"
                className={`bm-quick-pill${settings.afterAdd === opt.id ? ' active' : ''}`}
                onClick={() => onUpdate({ afterAdd: opt.id })}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <label className="bm-quick-toggle">
          <span>{t('ui.quickAutoAttach')}</span>
          <input
            type="checkbox"
            checked={Boolean(settings.autoAttach)}
            onChange={(e) => onUpdate({ autoAttach: e.target.checked })}
          />
        </label>

        <div className="bm-quick-foot-tip">{t('ui.quickFullTip')}</div>
      </div>
    </div>
  )
}

/**
 * 浏览器底部悬浮工具栏（渲染于 DSH 宿主层，窄侧栏自动紧凑适配，支持状态角标与快捷设置）。
 */
export function FloatingDock({
  t = fallbackT,
  mode,
  count,
  pinsVisible,
  collapsed,
  drawerOpen,
  quickSettingsOpen = false,
  settings = {},
  sending,
  hidden = false,
  viewport,
  onChangeMode,
  onTogglePins,
  onToggleDrawer,
  onToggleQuickSettings,
  onUpdateQuickSettings,
  onToggleCollapsed,
  onSend,
}) {
  const [offset, setOffset] = useState({ x: 0, y: 0 })
  const dragCleanupRef = useRef(null)
  const dockRef = useRef(null)

  const vpWidth = viewport?.width || 480
  const vpHeight = viewport?.height || 500
  const isCompact = vpWidth < 430
  const isUltraCompact = vpWidth < 340

  const modeItems = useMemo(
    () => [
      { id: 'browse', label: isUltraCompact ? '' : t('ui.browse'), icon: <IconCursor />, title: t('ui.browseTitle') },
      { id: 'pick', label: isUltraCompact ? '' : t('ui.pick'), icon: <IconPick />, title: t('ui.pickTitle') },
      { id: 'region', label: isUltraCompact ? '' : t('ui.region'), icon: <IconRegion />, title: t('ui.regionTitle') },
    ],
    [t, isUltraCompact],
  )

  // 视口缩放时自动把拖过的工具栏重新限位在浏览器可视区内
  useEffect(() => {
    setOffset((prev) => {
      if (prev.x === 0 && prev.y === 0) return prev
      const dockW = dockRef.current?.offsetWidth || 320
      const maxShiftX = Math.max(0, (vpWidth - dockW) / 2 - 8)
      const maxShiftUp = Math.max(0, vpHeight - 86)
      const nx = Math.round(Math.max(-maxShiftX, Math.min(maxShiftX, prev.x)))
      const ny = Math.round(Math.max(-maxShiftUp, Math.min(8, prev.y)))
      return nx === prev.x && ny === prev.y ? prev : { x: nx, y: ny }
    })
  }, [vpWidth, vpHeight, count, collapsed, isCompact])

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
    const dockW = dockRef.current?.offsetWidth || 320
    const maxShiftX = Math.max(0, (vpWidth - dockW) / 2 - 8)
    const maxShiftUp = Math.max(0, vpHeight - 86)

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

  const noImages = settings.scope === 'none'
  const manualOnly = settings.autoAttach === false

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
          title={t('ui.expandDock')}
          onClick={onToggleCollapsed}
        >
          <IconMarkBadge size={14} />
          <span>{t('ui.markShort')}</span>
          {count > 0 ? <span className="bm-count-badge">{count}</span> : null}
          {noImages || manualOnly ? <span className="bm-status-dot" aria-hidden="true" /> : null}
        </button>
      </div>
    )
  }

  return (
    <>
      {quickSettingsOpen ? (
        <QuickSettingsPopover
          t={t}
          settings={settings}
          onUpdate={(patch) => void onUpdateQuickSettings?.(patch)}
          onClose={() => onToggleQuickSettings?.(false)}
        />
      ) : null}

      <div
        className="bm-dock-wrap"
        style={{ transform: `translate(calc(-50% + ${offset.x}px), ${offset.y}px)` }}
        onMouseDown={(e) => e.stopPropagation()}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          ref={dockRef}
          className={`bm-dock${isCompact ? ' is-compact' : ''}`}
          role="toolbar"
          aria-label={t('ui.toolbarAria')}
        >
          <button
            type="button"
            className="bm-grip"
            title={t('ui.dragDock')}
            aria-label={t('ui.dragDockAria')}
            onPointerDown={startDrag}
          >
            <IconGrip />
          </button>

          <SlidingTabs
            items={modeItems}
            value={mode}
            onChange={onChangeMode}
            ariaLabel={t('ui.modeAria')}
          />

          <span className="bm-divider" aria-hidden="true" />

          <button
            type="button"
            className={`bm-tool-btn${drawerOpen ? ' active' : ''}`}
            title={count > 0 ? t('ui.viewList', { count }) : t('ui.listTitle')}
            onClick={onToggleDrawer}
          >
            <IconList />
            {count > 0 ? <span className="bm-count-badge">{count}</span> : null}
          </button>

          {count > 0 ? (
            <button
              type="button"
              className={`bm-tool-btn${!pinsVisible ? ' is-muted' : ''}`}
              title={pinsVisible ? t('ui.hidePins') : t('ui.showPins')}
              onClick={onTogglePins}
            >
              {pinsVisible ? <IconEye /> : <IconEyeOff />}
            </button>
          ) : null}

          <button
            type="button"
            className={`bm-tool-btn${quickSettingsOpen ? ' active' : ''}${noImages || manualOnly ? ' has-flag' : ''}`}
            title={
              noImages
                ? t('ui.statusNoImagesTitle')
                : manualOnly
                  ? t('ui.statusManualTitle')
                  : t('ui.quickSettings')
            }
            onClick={() => onToggleQuickSettings?.()}
          >
            <IconSliders />
            {!isCompact && noImages ? <span className="bm-flag-tag">{t('ui.statusNoImages')}</span> : null}
            {!isCompact && !noImages && manualOnly ? <span className="bm-flag-tag">{t('ui.statusManual')}</span> : null}
            {isCompact && (noImages || manualOnly) ? <span className="bm-status-dot" aria-hidden="true" /> : null}
          </button>

          {count > 0 ? (
            <button
              type="button"
              className="bm-send-btn"
              disabled={sending}
              title={t('ui.sendToAgent')}
              onClick={onSend}
            >
              <IconSend />
              {!isCompact ? <span>{sending ? t('ui.sending') : t('ui.sendShort')}</span> : null}
            </button>
          ) : null}

          <button
            type="button"
            className="bm-tool-btn bm-collapse-btn"
            title={t('ui.collapseDock')}
            onClick={onToggleCollapsed}
          >
            <IconMinimize />
          </button>
        </div>
      </div>
    </>
  )
}
