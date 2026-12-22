import React, { useEffect, useId, useState } from 'react'
import { NODE_KIND, SOURCE_KIND } from '#shared/constants.js'
import { shotUrl } from '../core/api.js'
import { useMarkStore } from '../core/store.js'
import { IconChevronDown, IconChevronUp, IconMarkBadge } from './Icons.jsx'

export function createMarkChatNodeDefinition() {
  return {
    kind: NODE_KIND,
    target: 'chat',
    match(event) {
      if (event?.type !== 'user/message') return null
      if (event?.surfaceOp !== 'append') return null
      if (event.data?.source?.kind !== SOURCE_KIND) return null
      return { id: String(event.data.id || event.data.source.snapshotId || event.seq), role: 'start', exclusive: true }
    },
    start(_context, match) {
      const src = match.event?.data?.source || {}
      const content = match.event?.data?.content
      const images = Array.isArray(content) ? content.filter(block => block?.type === 'image') : []
      return {
        form: src.form,
        attachedImages: images.length,
        attachments: images.map(block => block.attachment).filter(Boolean),
        pageTitle: typeof src.pageTitle === 'string' ? src.pageTitle : '',
        pageUrl: typeof src.pageUrl === 'string' ? src.pageUrl : '',
        overviewShot: typeof src.overviewShot === 'string' ? src.overviewShot : '',
        items: Array.isArray(src.items) ? src.items : [],
      }
    },
    update(context) {
      return context.state
    },
    buildViewNode(context) {
      const seq = context.start?.event.seq ?? context.matches[0]?.event.seq ?? 0
      const loc = context.start?.location ?? context.matches[0]?.location ?? { kind: 'unresolved' }
      // 定义由所有会话共享；回放顺序、上一条用户输入都不能决定本条的位置。
      const opening = loc.kind === 'step' && loc.step.step === 1 && context.state.form !== 'snapshot'
      return {
        key: context.key,
        kind: NODE_KIND,
        id: context.id,
        target: 'chat',
        anchorSeq: seq,
        location: loc,
        visibility: 'visible',
        data: context.state,
        groupTree: opening ? 'exchange' : 'input',
      }
    },
  }
}

// 优先使用会话持久附件，旧版批注的临时文件可能已被清理。
function ReceiptImage({ attachment, loadImage, filename, className, alt, unavailable }) {
  const [src, setSrc] = useState(() => attachment && loadImage?.peek?.(attachment) || '')
  const [failed, setFailed] = useState(false)
  const [triedFallback, setTriedFallback] = useState(false)
  useEffect(() => {
    let live = true
    setFailed(false)
    setTriedFallback(false)
    const fallback = shotUrl(filename)
    if (attachment && loadImage) {
      loadImage(attachment).then(
        url => {
          if (!live) return
          if (url) setSrc(url)
          else if (fallback) { setTriedFallback(true); setSrc(fallback) }
          else setFailed(true)
        },
        () => {
          if (!live) return
          if (fallback) { setTriedFallback(true); setSrc(fallback) }
          else setFailed(true)
        },
      )
    } else if (fallback) {
      setTriedFallback(true)
      setSrc(fallback)
    } else {
      setFailed(true)
    }
    return () => { live = false }
  }, [attachment, filename, loadImage])
  const handleError = () => {
    const fallback = shotUrl(filename)
    if (!triedFallback && fallback && src !== fallback) {
      setTriedFallback(true)
      setSrc(fallback)
      return
    }
    setFailed(true)
  }
  if (failed) return <span className="bm-chat-unavailable">{unavailable}</span>
  return src ? <img className={className} src={src} alt={alt} onError={handleError} /> : null
}

export function ChatAnnotationCard({ node, loadImage, t }) {
  const data = node?.data || {}
  const items = Array.isArray(data.items) ? data.items : []
  const bodyId = useId()
  const expandPref = useMarkStore((s) => s.settings.chatCardExpand)
  const [expanded, setExpanded] = useState(() => (
    expandPref === 'always' ? true : expandPref === 'collapsed' ? false : items.length <= 3
  ))
  const imageFor = name => data.attachments?.find(ref => ref.name === name)
  const overview = imageFor('page-mark-overview.jpg')

  return (
    <div className="bm-chat-card">
      <button
        type="button"
        className="bm-chat-card-head"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded ? 'true' : 'false'}
        aria-controls={bodyId}
      >
        <span className="bm-pill-badge">
          <IconMarkBadge size={12} />
        </span>
        <span className="bm-chat-card-title">
          {t('receiptCount', { count: items.length })} · {data.attachedImages ? t('receiptImages', { count: data.attachedImages }) : t('receiptNoImages')}
          {data.pageTitle ? <span className="bm-chat-card-page"> · {data.pageTitle}</span> : null}
        </span>
        <span className="bm-chat-confirmed">{t('receiptAdded')}</span>
        <span className="bm-chat-card-toggle">
          {expanded ? <IconChevronUp size={13} /> : <IconChevronDown size={13} />}
        </span>
      </button>

      {expanded ? (
        <div id={bodyId} className="bm-chat-card-body">
          {overview || (data.overviewShot && !data.attachments?.length && data.attachedImages) ? (
            <div className="bm-chat-overview">
              <ReceiptImage attachment={overview} loadImage={loadImage} filename={data.overviewShot}
                alt={t('receiptOverview')} unavailable={t('receiptImageUnavailable')} />
            </div>
          ) : null}
          <ul className="bm-chat-list">
            {items.map((item, idx) => {
              const detail = imageFor(`page-mark-${item.index}-${item.kind === 'region' ? 'region' : 'element'}.jpg`)
              const showDetail = Boolean(detail || (item.shot && !data.attachments?.length && data.attachedImages))
              return (
              <li key={item.id || idx} className="bm-chat-row">
                <span className={`bm-num-dot is-${item.kind || 'element'}`}>{item.index || idx + 1}</span>
                <span className={`bm-kind-tag is-${item.kind || 'element'}`}>
                  {t(item.kind === 'region' ? 'receiptRegion' : 'receiptPick')}
                </span>
                {item.inModal ? <span className="bm-modal-tag">{t('receiptModal')}</span> : null}
                <div className="bm-chat-row-body">
                  <div className="bm-chat-row-comment">{item.comment || t('receiptEmpty')}</div>
                  <div className="bm-chat-row-meta">
                    {item.kind === 'region'
                      ? `${item.rect?.width || 0}×${item.rect?.height || 0} px`
                      : item.selector || item.label}
                  </div>
                </div>
                {showDetail ? <ReceiptImage className="bm-thumb" attachment={detail} loadImage={loadImage} filename={item.shot}
                  alt={t('receiptDetail', { index: item.index || idx + 1 })} unavailable={t('receiptImageUnavailable')} /> : null}
              </li>
              )
            })}
          </ul>
        </div>
      ) : null}
    </div>
  )
}
