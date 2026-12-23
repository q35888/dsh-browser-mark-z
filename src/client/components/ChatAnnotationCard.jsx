import React, { useEffect, useId, useRef, useState } from 'react'
import { NODE_KIND, SOURCE_KIND } from '#shared/constants.js'
import { shotUrl } from '../core/api.js'
import { openLightbox, useMarkStore } from '../core/store.js'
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
      const textBlocks = Array.isArray(content) ? content.filter(block => block?.type === 'text' && typeof block.text === 'string') : []
      // 优先读取 source.extraText；兼容旧消息里附带在 content[1+] 的补充说明文本
      const extraFromContent = textBlocks.length > 1
        ? textBlocks.slice(1).map((b) => b.text.trim()).filter(Boolean).join('\n')
        : ''
      const extraText = typeof src.extraText === 'string' && src.extraText.trim()
        ? src.extraText.trim()
        : extraFromContent
      return {
        form: src.form,
        attachedImages: images.length,
        attachments: images.map(block => block.attachment).filter(Boolean),
        pageTitle: typeof src.pageTitle === 'string' ? src.pageTitle : '',
        pageUrl: typeof src.pageUrl === 'string' ? src.pageUrl : '',
        extraText,
        overviewShot: typeof src.overviewShot === 'string' ? src.overviewShot : '',
        overviewShots: Array.isArray(src.overviewShots) ? src.overviewShots : [],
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

// 优先使用会话持久附件，支持点击弹出大图预览。
function ReceiptImage({ attachment, loadImage, filename, className, alt, unavailable, zoomHint }) {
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
  if (!src) return null
  return (
    <button
      type="button"
      className="bm-img-zoom-btn"
      title={zoomHint || alt}
      onClick={(e) => {
        e.stopPropagation()
        openLightbox(src, alt)
      }}
    >
      <img className={className} src={src} alt={alt} onError={handleError} />
    </button>
  )
}

function resolveDefaultExpand(pref, count) {
  if (pref === 'always') return true
  if (pref === 'collapsed') return false
  return count <= 3
}

export function ChatAnnotationCard({ node, loadImage, t }) {
  const data = node?.data || {}
  const items = Array.isArray(data.items) ? data.items : []
  const bodyId = useId()
  const expandPref = useMarkStore((s) => s.settings.chatCardExpand)
  const settingsHydrated = useMarkStore((s) => s.settingsHydrated)
  const userToggledRef = useRef(false)
  const [expanded, setExpanded] = useState(() => resolveDefaultExpand(expandPref, items.length))

  // 配置从宿主异步拉取完成后，若用户尚未手动切换过该卡片，则立即同步折叠策略
  useEffect(() => {
    if (!settingsHydrated || userToggledRef.current) return
    setExpanded(resolveDefaultExpand(expandPref, items.length))
  }, [expandPref, settingsHydrated, items.length])

  const imageFor = name => data.attachments?.find(ref => ref.name === name)

  // 支持单屏与多屏总览图
  const overviewEntries = []
  const namedOverviews = (data.attachments || []).filter((ref) => /^page-mark-overview(?:-\d+)?\.jpg$/.test(ref?.name || ''))
  if (namedOverviews.length > 0) {
    namedOverviews.forEach((att, idx) => {
      const meta = data.overviewShots?.[idx]
      overviewEntries.push({
        key: att.name || `ov-${idx}`,
        attachment: att,
        filename: meta?.shot || (idx === 0 ? data.overviewShot : ''),
        alt: meta?.pageTitle ? `${t('receiptOverview')} · ${meta.pageTitle}` : t('receiptOverview'),
      })
    })
  } else if (data.overviewShot && !data.attachments?.length && data.attachedImages) {
    overviewEntries.push({
      key: 'ov-fallback',
      attachment: null,
      filename: data.overviewShot,
      alt: t('receiptOverview'),
    })
  }

  const zoomHint = t('ui.lightboxZoomHint')

  return (
    <div className="bm-chat-card">
      <button
        type="button"
        className="bm-chat-card-head"
        onClick={() => {
          userToggledRef.current = true
          setExpanded((v) => !v)
        }}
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

      {data.extraText ? (
        <div className="bm-chat-extra">
          <span className="bm-chat-extra-label">{t('ui.extraNoteLabel')}</span>
          <span className="bm-chat-extra-text">{data.extraText}</span>
        </div>
      ) : null}

      {expanded ? (
        <div id={bodyId} className="bm-chat-card-body">
          {overviewEntries.length > 0 ? (
            <div className={`bm-chat-overviews${overviewEntries.length > 1 ? ' is-multi' : ''}`}>
              {overviewEntries.map((entry) => (
                <div key={entry.key} className="bm-chat-overview">
                  <ReceiptImage
                    attachment={entry.attachment}
                    loadImage={loadImage}
                    filename={entry.filename}
                    alt={entry.alt}
                    unavailable={t('receiptImageUnavailable')}
                    zoomHint={zoomHint}
                  />
                </div>
              ))}
            </div>
          ) : null}
          <ul className="bm-chat-list">
            {items.map((item, idx) => {
              const detail = imageFor(`page-mark-${item.index}-${item.kind === 'region' ? 'region' : 'element'}.jpg`)
              const showDetail = Boolean(detail || (item.shot && !data.attachments?.length && data.attachedImages))
              const showItemPage = item.pageTitle && item.pageTitle !== data.pageTitle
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
                      {showItemPage ? ` · ${item.pageTitle}` : ''}
                    </div>
                  </div>
                  {showDetail ? (
                    <ReceiptImage
                      className="bm-thumb"
                      attachment={detail}
                      loadImage={loadImage}
                      filename={item.shot}
                      alt={t('receiptDetail', { index: item.index || idx + 1 })}
                      unavailable={t('receiptImageUnavailable')}
                      zoomHint={zoomHint}
                    />
                  ) : null}
                </li>
              )
            })}
          </ul>
        </div>
      ) : null}
    </div>
  )
}
