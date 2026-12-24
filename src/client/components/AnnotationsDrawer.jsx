import React, { useMemo, useState } from 'react'
import { shotUrl } from '../core/api.js'
import { createFallbackTranslator, getSubmitShortcutLabel } from '../core/uiLocale.js'
import { IconClose, IconSend, IconSliders, IconTrash } from './Icons.jsx'

const fallbackT = createFallbackTranslator('zh')

function resolveSceneOverviewThumb(item, overviewShots, overviewShot) {
  if (Array.isArray(overviewShots) && overviewShots.length > 0) {
    const matched = item.sceneKey
      ? overviewShots.find((entry) => entry?.shot && entry.sceneKey === item.sceneKey)
      : overviewShots[overviewShots.length - 1]
    return matched?.shot ? shotUrl(matched.shot) : ''
  }
  return !item.sceneKey && overviewShot ? shotUrl(overviewShot) : ''
}

/**
 * 悬浮在底部工具栏上方的批注清单面板：支持预览缩略图（可点开放大）、点选定位、行内编辑、单条删除、清空与一键发送。
 */
export function AnnotationsDrawer({
  t = fallbackT,
  items,
  overviewShots = [],
  overviewShot = '',
  settings = {},
  sending,
  onSelectItem,
  onPreviewImage,
  onOpenQuickSettings,
  onUpdateComment,
  onRecaptureItem,
  onDeleteItem,
  onClearAll,
  onSendAll,
  onClose,
}) {
  const [editingId, setEditingId] = useState(null)
  const [draft, setDraft] = useState('')
  const [recapturingId, setRecapturingId] = useState(null)
  const shortcutLabel = useMemo(() => getSubmitShortcutLabel(), [])

  const startEdit = (item) => {
    setEditingId(item.id)
    setDraft(item.comment || '')
  }

  const saveEdit = async (itemId) => {
    if (await onUpdateComment(itemId, draft)) setEditingId(null)
  }

  const noImages = settings.scope === 'none'
  const expectsAnyShot = settings.scope !== 'none'
  const manualOnly = settings.autoAttach === false

  return (
    <div
      className="bm-drawer"
      onMouseDown={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="bm-drawer-head">
        <div className="bm-drawer-title">
          <span>{t('ui.drawerTitle')}</span>
          <span className="bm-count-badge">{items.length}</span>
        </div>
        <div className="bm-drawer-head-tools">
          {typeof onOpenQuickSettings === 'function' ? (
            <button type="button" className="bm-icon-btn sm" title={t('ui.quickSettings')} onClick={onOpenQuickSettings}>
              <IconSliders size={13} />
            </button>
          ) : null}
          <button type="button" className="bm-icon-btn sm" title={t('ui.close')} onClick={onClose}>
            <IconClose />
          </button>
        </div>
      </div>

      {noImages || manualOnly ? (
        <div className="bm-composer-note">
          {noImages ? t('ui.composerNoteNoImages') : t('ui.composerNoteManual')}
        </div>
      ) : null}

      {items.length === 0 ? (
        <div className="bm-drawer-empty">
          {t('ui.drawerEmpty')}
        </div>
      ) : (
        <ul className="bm-drawer-list">
          {items.map((item) => {
            const thumb = item.shotDataUrl || shotUrl(item.shot) || resolveSceneOverviewThumb(item, overviewShots, overviewShot)
            const isEditing = editingId === item.id
            const targetText =
              item.kind === 'region'
                ? `${item.rect?.width || 0}×${item.rect?.height || 0} px${
                    item.includedElements?.length ? t('ui.regionElements', { count: item.includedElements.length }) : ''
                  }`
                : item.label || item.selector || `<${item.tag || 'el'}>`

            return (
              <li key={item.id} className="bm-drawer-row">
                <div className="bm-drawer-content">
                  <button
                    type="button"
                    className="bm-drawer-main"
                    onClick={() => onSelectItem(item)}
                    title={t('ui.locateHint')}
                  >
                    <div className="bm-drawer-row-top">
                      <span className={`bm-num-dot is-${item.kind}`}>{item.index}</span>
                      <span className={`bm-kind-tag is-${item.kind}`}>
                        {t(item.kind === 'region' ? 'ui.region' : 'ui.pick')}
                      </span>
                      {item.inModal ? <span className="bm-modal-tag">{t('ui.modalBadge')}</span> : null}
                      <span className="bm-drawer-target" title={item.selector || targetText}>
                        {targetText}
                      </span>
                    </div>

                    {!isEditing ? (
                      <div className="bm-drawer-comment">
                        {item.comment || <span className="bm-muted">{t('ui.noText')}</span>}
                      </div>
                    ) : null}
                  </button>

                  {isEditing ? (
                    <div className="bm-inline-edit">
                      <textarea
                        className="bm-textarea compact"
                        rows={2}
                        value={draft}
                        autoFocus
                        placeholder={t('ui.commentPlaceholder', { shortcut: shortcutLabel })}
                        onChange={(e) => setDraft(e.target.value)}
                        onKeyDown={(e) => {
                          e.stopPropagation()
                          if (e.key === 'Escape') setEditingId(null)
                          if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') void saveEdit(item.id)
                        }}
                      />
                      <div className="bm-inline-edit-actions">
                        <button type="button" className="bm-btn ghost sm" onClick={() => setEditingId(null)}>
                          {t('ui.cancel')}
                        </button>
                        <button type="button" className="bm-btn primary sm" onClick={() => void saveEdit(item.id)}>
                          <span>{t('ui.save')}</span>
                          <kbd className="bm-kbd">{shortcutLabel}</kbd>
                        </button>
                      </div>
                    </div>
                  ) : null}
                </div>

                <div className="bm-drawer-side">
                  {thumb ? (
                    <button
                      type="button"
                      className="bm-thumb-btn"
                      title={t('ui.lightboxZoomHint')}
                      onClick={() => onPreviewImage?.(thumb, `#${item.index} ${item.comment || targetText}`)}
                    >
                      <img className="bm-thumb" src={thumb} alt={`#${item.index}`} />
                    </button>
                  ) : expectsAnyShot ? (
                    <div className="bm-missing-shot">
                      <span className="bm-missing-shot-tag">{t('ui.missingShot')}</span>
                      {typeof onRecaptureItem === 'function' ? (
                        <button
                          type="button"
                          className="bm-link-btn is-accent"
                          disabled={sending || recapturingId === item.id}
                          onClick={async () => {
                            setRecapturingId(item.id)
                            try {
                              await onRecaptureItem(item)
                            } finally {
                              setRecapturingId((cur) => (cur === item.id ? null : cur))
                            }
                          }}
                        >
                          {recapturingId === item.id ? t('ui.recapturing') : t('ui.recapture')}
                        </button>
                      ) : null}
                    </div>
                  ) : null}
                  <div className="bm-drawer-row-actions">
                    {!isEditing ? (
                      <button type="button" className="bm-link-btn" onClick={() => startEdit(item)}>
                        {t('ui.edit')}
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="bm-icon-btn sm danger"
                      title={t('ui.deleteItem')}
                      onClick={() => onDeleteItem(item.id)}
                    >
                      <IconTrash />
                    </button>
                  </div>
                </div>
              </li>
            )
          })}
        </ul>
      )}

      {items.length > 0 ? (
        <div className="bm-drawer-foot">
          <button type="button" className="bm-btn ghost sm" onClick={onClearAll} disabled={sending}>
            {t('ui.clearAll')}
          </button>
          <button type="button" className="bm-btn primary sm" onClick={onSendAll} disabled={sending}>
            <IconSend size={12} />
            <span>{sending ? t('ui.sendingEllipsis') : t('ui.sendToAgent')}</span>
          </button>
        </div>
      ) : null}
    </div>
  )
}
