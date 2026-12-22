import React, { useState } from 'react'
import { shotUrl } from '../core/api.js'
import { IconClose, IconSend, IconTrash } from './Icons.jsx'

/**
 * 悬浮在底部工具栏上方的批注清单面板：支持预览缩略图、点选定位、编辑评论、单条删除、清空与一键发送。
 */
export function AnnotationsDrawer({
  items,
  sending,
  onSelectItem,
  onUpdateComment,
  onDeleteItem,
  onClearAll,
  onSendAll,
  onClose,
}) {
  const [editingId, setEditingId] = useState(null)
  const [draft, setDraft] = useState('')

  const startEdit = (item) => {
    setEditingId(item.id)
    setDraft(item.comment || '')
  }

  const saveEdit = async (itemId) => {
    if (await onUpdateComment(itemId, draft)) setEditingId(null)
  }

  return (
    <div
      className="bm-drawer"
      onMouseDown={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="bm-drawer-head">
        <div className="bm-drawer-title">
          <span>页面批注</span>
          <span className="bm-count-badge">{items.length}</span>
        </div>
        <button type="button" className="bm-icon-btn sm" title="关闭" onClick={onClose}>
          <IconClose />
        </button>
      </div>

      {items.length === 0 ? (
        <div className="bm-drawer-empty">
          选择「选块」或「框选」即可添加批注。
        </div>
      ) : (
        <ul className="bm-drawer-list">
          {items.map((item) => {
            const thumb = item.shotDataUrl || shotUrl(item.shot)
            const isEditing = editingId === item.id
            const targetText =
              item.kind === 'region'
                ? `${item.rect?.width || 0}×${item.rect?.height || 0} px${
                    item.includedElements?.length ? ` · ${item.includedElements.length} 个元素` : ''
                  }`
                : item.label || item.selector || `<${item.tag || 'el'}>`

            return (
              <li key={item.id} className="bm-drawer-row">
                <button
                  type="button"
                  className="bm-drawer-main"
                  onClick={() => onSelectItem(item)}
                  title="点击在页面上高亮定位"
                >
                  <div className="bm-drawer-row-top">
                    <span className={`bm-num-dot is-${item.kind}`}>{item.index}</span>
                    <span className={`bm-kind-tag is-${item.kind}`}>
                      {item.kind === 'region' ? '框选' : '选块'}
                    </span>
                    {item.inModal ? <span className="bm-modal-tag">弹窗</span> : null}
                    <span className="bm-drawer-target" title={item.selector || targetText}>
                      {targetText}
                    </span>
                  </div>

                  {!isEditing ? (
                    <div className="bm-drawer-comment">
                      {item.comment || <span className="bm-muted">（未填写文字）</span>}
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
                      onChange={(e) => setDraft(e.target.value)}
                      onKeyDown={(e) => {
                        e.stopPropagation()
                        if (e.key === 'Escape') setEditingId(null)
                        if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') void saveEdit(item.id)
                      }}
                    />
                    <div className="bm-inline-edit-actions">
                      <button type="button" className="bm-btn ghost sm" onClick={() => setEditingId(null)}>
                        取消
                      </button>
                      <button type="button" className="bm-btn primary sm" onClick={() => void saveEdit(item.id)}>
                        保存
                      </button>
                    </div>
                  </div>
                ) : null}

                <div className="bm-drawer-side">
                  {thumb ? <img className="bm-thumb" src={thumb} alt={`批注 #${item.index}`} /> : null}
                  <div className="bm-drawer-row-actions">
                    {!isEditing ? (
                      <button type="button" className="bm-link-btn" onClick={() => startEdit(item)}>
                        编辑
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="bm-icon-btn sm danger"
                      title="删除此条"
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
            清空全部
          </button>
          <button type="button" className="bm-btn primary sm" onClick={onSendAll} disabled={sending}>
            <IconSend size={12} />
            <span>{sending ? '发送中…' : '立即发送给 Agent'}</span>
          </button>
        </div>
      ) : null}
    </div>
  )
}
