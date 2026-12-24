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

// 优先使用会话持久附件，支持点击弹出大图预览；保留 overlay children（如编号角标）渲染能力。
function ReceiptImage({ attachment, loadImage, filename, className, btnClassName, alt, unavailable, zoomHint, children }) {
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
  if (failed) {
    return (
      <div className={`bm-tile-fallback ${btnClassName || ''}`}>
        {children}
        <span className="bm-chat-unavailable">{unavailable}</span>
      </div>
    )
  }
  if (!src) {
    return (
      <div className={`bm-tile-loading ${btnClassName || ''}`}>
        {children}
      </div>
    )
  }
  return (
    <button
      type="button"
      className={btnClassName ? `bm-img-zoom-btn ${btnClassName}` : 'bm-img-zoom-btn'}
      title={zoomHint || alt}
      onClick={(e) => {
        e.stopPropagation()
        openLightbox(src, alt)
      }}
    >
      <img className={className} src={src} alt={alt} onError={handleError} />
      {children}
    </button>
  )
}

function resolveDefaultExpand(pref, count) {
  if (pref === 'always') return true
  if (pref === 'collapsed') return false
  return count <= 3
}

function extractHostLabel(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return ''
  try {
    const u = new URL(rawUrl)
    if (u.protocol === 'file:') return 'local'
    return u.host.replace(/^www\./, '')
  } catch {
    return ''
  }
}

function buildPageContextLabel(pageUrl, pageTitle) {
  const host = extractHostLabel(pageUrl)
  const title = (pageTitle || '').trim()
  if (host && title) return `${host} — ${title}`
  return host || title
}

function buildTechTooltip(item) {
  const parts = []
  if (item.kind === 'region') {
    if (item.rect?.width && item.rect?.height) parts.push(`${item.rect.width}×${item.rect.height} px`)
  } else if (item.selector || item.label) {
    parts.push(item.selector || item.label)
  }
  if (item.pageTitle) parts.push(item.pageTitle)
  return parts.join(' · ')
}

export function ChatAnnotationCard({ node, loadImage, t }) {
  const data = node?.data || {}
  const items = Array.isArray(data.items) ? data.items : []
  const bodyId = useId()
  const expandPref = useMarkStore((s) => s.settings.chatCardExpand)
  const settingsHydrated = useMarkStore((s) => s.settingsHydrated)
  const userToggledRef = useRef(false)
  const [expanded, setExpanded] = useState(() => resolveDefaultExpand(expandPref, items.length))
  const [activeTab, setActiveTab] = useState('marks')
  const [focusScreen, setFocusScreen] = useState(0)

  // 配置从宿主异步拉取完成后，若用户尚未手动切换过该卡片，则立即同步折叠策略
  useEffect(() => {
    if (!settingsHydrated || userToggledRef.current) return
    setExpanded(resolveDefaultExpand(expandPref, items.length))
  }, [expandPref, settingsHydrated, items.length])

  useEffect(() => {
    if (!focusScreen) return
    const timer = setTimeout(() => setFocusScreen(0), 1400)
    return () => clearTimeout(timer)
  }, [focusScreen])

  const detailImageFor = (indexNum, kind) => {
    const re = new RegExp(`^page-mark-${indexNum}-${kind}\\.(?:webp|jpe?g|png)$`, 'i')
    return data.attachments?.find((ref) => re.test(ref?.name || ''))
  }

  // 支持单屏与多屏总览图
  const overviewEntries = []
  const sceneIndexByKey = new Map()
  const namedOverviews = (data.attachments || []).filter((ref) => /^page-mark-overview(?:-\d+)?\.(?:webp|jpe?g|png)$/i.test(ref?.name || ''))
  if (namedOverviews.length > 0) {
    namedOverviews.forEach((att, idx) => {
      const meta = data.overviewShots?.[idx]
      if (meta?.sceneKey) sceneIndexByKey.set(meta.sceneKey, idx + 1)
      overviewEntries.push({
        key: att.name || `ov-${idx}`,
        screenIndex: idx + 1,
        pageTitle: meta?.pageTitle || '',
        attachment: att,
        filename: meta?.shot || (idx === 0 ? data.overviewShot : ''),
        alt: meta?.pageTitle ? `${t('receiptOverview')} · ${meta.pageTitle}` : t('receiptOverview'),
      })
    })
  } else if (data.overviewShot && !data.attachments?.length && data.attachedImages) {
    overviewEntries.push({
      key: 'ov-fallback',
      screenIndex: 1,
      pageTitle: data.pageTitle || '',
      attachment: null,
      filename: data.overviewShot,
      alt: t('receiptOverview'),
    })
  }

  // 当历史消息未带 item.sceneKey 但多屏数量与批注条数一致时，不强行猜测，仅在有明确匹配时显示屏号
  const multiScreen = overviewEntries.length > 1
  const zoomHint = t('ui.lightboxZoomHint')
  const pageContext = buildPageContextLabel(data.pageUrl, data.pageTitle)
  const hasAnyDetailShot = items.some((item) => {
    const detail = detailImageFor(item.index, item.kind === 'region' ? 'region' : 'element')
    return Boolean(detail || (item.shot && !data.attachments?.length && data.attachedImages))
  })
  // 单条批注（例如大框跳过重复局部图或仅总览模式）直接以总览图作为卡片主图，避免图文割裂
  const singleOverviewFallback = items.length === 1 && !hasAnyDetailShot && overviewEntries.length === 1
    ? overviewEntries[0]
    : null
  const isSingleFeatured = items.length === 1 && (hasAnyDetailShot || Boolean(singleOverviewFallback))
  const gridColsClass = items.length === 1
    ? 'is-single'
    : items.length === 2
      ? 'is-two'
      : 'is-multi'

  const toggleExpand = () => {
    userToggledRef.current = true
    setExpanded((v) => !v)
  }

  const switchTab = (nextTab) => {
    setActiveTab(nextTab)
    if (!expanded) {
      userToggledRef.current = true
      setExpanded(true)
    }
  }

  const jumpToOverviewScreen = (screenIdx) => {
    setActiveTab('overview')
    setFocusScreen(screenIdx)
    if (!expanded) {
      userToggledRef.current = true
      setExpanded(true)
    }
  }

  return (
    <div className="bm-chat-card">
      <div className="bm-chat-card-head">
        <button
          type="button"
          className="bm-chat-head-main"
          onClick={toggleExpand}
          aria-expanded={expanded ? 'true' : 'false'}
          aria-controls={bodyId}
        >
          <span className="bm-chat-head-icon" aria-hidden="true">
            <IconMarkBadge size={12} />
          </span>
          <span className="bm-chat-card-title">{t('receiptCount', { count: items.length })}</span>
          {!data.attachedImages ? (
            <span className="bm-chat-head-muted">· {t('receiptNoImages')}</span>
          ) : null}
          {pageContext ? (
            <>
              <span className="bm-chat-head-dot" aria-hidden="true">·</span>
              <span className="bm-chat-card-page" title={pageContext}>{pageContext}</span>
            </>
          ) : null}
        </button>

        <div className="bm-chat-head-actions">
          {overviewEntries.length > 0 ? (
            <div className="bm-chat-seg" role="tablist" aria-label={t('receiptOverview')}>
              <button
                type="button"
                role="tab"
                aria-selected={expanded && activeTab === 'marks'}
                className={`bm-chat-seg-btn${expanded && activeTab === 'marks' ? ' is-active' : ''}`}
                onClick={() => switchTab('marks')}
              >
                {t('ui.cardTabMarks')}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={expanded && activeTab === 'overview'}
                className={`bm-chat-seg-btn${expanded && activeTab === 'overview' ? ' is-active' : ''}`}
                onClick={() => switchTab('overview')}
              >
                {overviewEntries.length > 1
                  ? t('ui.cardTabOverviewCount', { count: overviewEntries.length })
                  : t('ui.cardTabOverview')}
              </button>
            </div>
          ) : null}
          <button
            type="button"
            className="bm-chat-card-toggle"
            onClick={toggleExpand}
            aria-expanded={expanded ? 'true' : 'false'}
            aria-controls={bodyId}
            aria-label={t(expanded ? 'ui.cardToggleCollapse' : 'ui.cardToggleExpand')}
            title={t(expanded ? 'ui.cardToggleCollapse' : 'ui.cardToggleExpand')}
          >
            {expanded ? <IconChevronUp size={14} /> : <IconChevronDown size={14} />}
          </button>
        </div>
      </div>

      {data.extraText ? (
        <div className="bm-chat-extra">
          <span className="bm-chat-extra-label">{t('ui.extraNoteLabel')}</span>
          <span className="bm-chat-extra-text">{data.extraText}</span>
        </div>
      ) : null}

      {expanded ? (
        <div id={bodyId} className="bm-chat-card-body">
          {activeTab === 'overview' && overviewEntries.length > 0 ? (
            <div className={`bm-chat-overview-grid${overviewEntries.length === 1 ? ' is-single' : overviewEntries.length === 2 ? ' is-two' : ' is-multi'}`}>
              {overviewEntries.map((entry) => (
                <div
                  key={entry.key}
                  className={`bm-chat-overview-tile${focusScreen === entry.screenIndex ? ' is-focus' : ''}`}
                >
                  <ReceiptImage
                    btnClassName="bm-overview-img-btn"
                    className="bm-overview-img"
                    attachment={entry.attachment}
                    loadImage={loadImage}
                    filename={entry.filename}
                    alt={entry.alt}
                    unavailable={t('receiptImageUnavailable')}
                    zoomHint={zoomHint}
                  >
                    {multiScreen ? (
                      <span className="bm-tile-badge is-screen">
                        {t('ui.cardScreenIndex', { index: entry.screenIndex })}
                      </span>
                    ) : null}
                  </ReceiptImage>
                </div>
              ))}
            </div>
          ) : (
            <div className={`bm-chat-gallery ${gridColsClass}`}>
              {items.map((item, idx) => {
                const indexNum = item.index || idx + 1
                const kind = item.kind === 'region' ? 'region' : 'element'
                const detail = detailImageFor(indexNum, kind)
                const hasOwnDetail = Boolean(detail || (item.shot && !data.attachments?.length && data.attachedImages))
                const mediaAttachment = hasOwnDetail ? detail : singleOverviewFallback?.attachment || null
                const mediaFilename = hasOwnDetail ? item.shot : singleOverviewFallback?.filename || ''
                const showDetail = Boolean(hasOwnDetail || singleOverviewFallback)
                const screenIndex = multiScreen && item.sceneKey ? (sceneIndexByKey.get(item.sceneKey) || 0) : 0
                const showOverviewLink = !showDetail && overviewEntries.length > 0
                const kindLabel = t(kind === 'region' ? 'receiptRegion' : 'receiptPick')
                const techHint = buildTechTooltip(item)
                const commentText = (item.comment || '').trim()
                const lightCaption = commentText
                  ? `#${indexNum} · ${commentText}`
                  : t('receiptDetail', { index: indexNum })

                return (
                  <article
                    key={item.id || idx}
                    className={`bm-chat-tile${showDetail ? ' has-thumb' : ' is-text-only'}${isSingleFeatured ? ' is-horizontal' : ''}`}
                    title={techHint || undefined}
                  >
                    {showDetail ? (
                      <div className="bm-tile-media">
                        <ReceiptImage
                          btnClassName="bm-tile-img-btn"
                          className="bm-tile-img"
                          attachment={mediaAttachment}
                          loadImage={loadImage}
                          filename={mediaFilename}
                          alt={lightCaption}
                          unavailable={t('receiptImageUnavailable')}
                          zoomHint={zoomHint}
                        >
                          <span className="bm-tile-badge">
                            <span className={`bm-tile-dot is-${kind}`} aria-hidden="true" />
                            <span>{indexNum}</span>
                          </span>
                          {item.inModal ? (
                            <span className="bm-tile-modal-pill">{t('receiptModal')}</span>
                          ) : null}
                        </ReceiptImage>
                      </div>
                    ) : null}

                    <div className="bm-tile-body">
                      <div className={`bm-tile-comment${!commentText ? ' is-empty' : ''}`}>
                        {!showDetail ? (
                          <span className="bm-tile-inline-badge">
                            <span className={`bm-tile-dot is-${kind}`} aria-hidden="true" />
                            <span>{indexNum}</span>
                          </span>
                        ) : null}
                        <span>{commentText || t('receiptEmpty')}</span>
                      </div>
                      <div className="bm-tile-foot">
                        <span className="bm-tile-kind">
                          {kindLabel}
                          {!showDetail && item.inModal ? ` · ${t('receiptModal')}` : ''}
                        </span>
                        {screenIndex > 0 ? (
                          <button
                            type="button"
                            className="bm-tile-screen-btn"
                            onClick={() => jumpToOverviewScreen(screenIndex)}
                            title={t('receiptOverview')}
                          >
                            {t('ui.cardScreenIndex', { index: screenIndex })}
                          </button>
                        ) : showOverviewLink ? (
                          <button
                            type="button"
                            className="bm-tile-screen-btn"
                            onClick={() => jumpToOverviewScreen(1)}
                            title={t('receiptOverview')}
                          >
                            {t('ui.cardTabOverview')}
                          </button>
                        ) : null}
                      </div>
                    </div>
                  </article>
                )
              })}
            </div>
          )}
        </div>
      ) : null}
    </div>
  )
}
