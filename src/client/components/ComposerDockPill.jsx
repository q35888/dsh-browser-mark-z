import React, { useEffect, useRef } from 'react'
import { countQueuedMarks, hasChatReceipt } from '../core/receipts.js'
import {
  dismissReceipt,
  sendAllToAgent,
  setActiveSessionId,
  setComposerOpen,
  useMarkStore,
} from '../core/store.js'
import { IconClose, IconMarkBadge, IconSend } from './Icons.jsx'

/**
 * 挂载在 conversation.composer.dock 的状态胶囊。
 * 待发、已提交和对话记录各有独立依据；离开队列本身不等于送达。
 */
export function ComposerDockPill({ sessionId, useProjection, useChat, t }) {
  const store = useMarkStore()
  const pillRef = useRef(null)
  const active = store.sessionId === sessionId
  const { items, composerOpen, sending, syncing, settings } = store
  const receipt = active ? store.receipt : null
  const error = active ? store.sendError : ''
  const queued = useProjection('inbox', countQueuedMarks)
  const inChat = useChat(chat => hasChatReceipt(chat, receipt?.id))

  useEffect(() => {
    if (sessionId) setActiveSessionId(sessionId)
  }, [sessionId])

  useEffect(() => {
    // 仅在宿主聊天流已真实呈现该回执且无排队时，再延迟收起临时状态胶囊，避免长回复时提前吞掉回执。
    if (!receipt || queued > 0 || !inChat) return undefined
    const timer = setTimeout(dismissReceipt, 6000)
    return () => clearTimeout(timer)
  }, [receipt, queued, inChat])

  const pending = active && items.length > 0
  if (!pending && !receipt && !queued && !error) return null
  const status = queued ? t('receiptQueued', { count: queued })
    : inChat ? t('receiptAdded') : receipt ? t('receiptSubmitted', { count: receipt.count }) : ''

  const noImages = settings?.scope === 'none'
  const manualOnly = settings?.autoAttach === false

  const togglePopover = () => {
    const r = pillRef.current?.getBoundingClientRect?.()
    const anchor = r
      ? { left: Math.round(r.left), top: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) }
      : null
    setComposerOpen((v) => !v, anchor)
  }

  return (
    <div className="bm-composer-entry">
      {status ? <span className="bm-receipt" role="status"><IconMarkBadge size={14} />{status}</span> : null}
      {error ? <span className="bm-receipt is-error" role="alert">
        <span>{t('receiptError', { reason: error })}</span>
        <button type="button" aria-label={t('receiptDismiss')} onClick={dismissReceipt}><IconClose /></button>
      </span> : null}
      {pending ? <div ref={pillRef} className="bm-pill" data-expanded={composerOpen ? 'true' : 'false'}>
        <button
          type="button"
          className="bm-pill-main"
          title={t('receiptReview')}
          aria-expanded={composerOpen}
          onClick={togglePopover}
        >
          <span className="bm-pill-badge">
            <IconMarkBadge size={12} />
          </span>
          <span className="bm-pill-text">{t('receiptCount', { count: items.length })}</span>
          {noImages ? <span className="bm-pill-flag" title={t('ui.statusNoImagesTitle')}>{t('ui.statusNoImages')}</span> : null}
          {!noImages && manualOnly ? <span className="bm-pill-flag" title={t('ui.statusManualTitle')}>{t('ui.statusManual')}</span> : null}
        </button>
        <button
          type="button"
          className="bm-pill-send"
          disabled={sending || syncing}
          aria-busy={sending || syncing || undefined}
          title={t('receiptSendAll')}
          onClick={() => void sendAllToAgent()}
        >
          <IconSend size={11} />
          <span>{t(sending ? 'receiptSending' : syncing ? 'receiptSyncing' : 'receiptSend')}</span>
        </button>
      </div> : null}
    </div>
  )
}
