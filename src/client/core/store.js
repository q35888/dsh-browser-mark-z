import { useSyncExternalStore } from 'react'
import { MAX_ANNOTATIONS } from '#shared/constants.js'
import { captureOptions, DEFAULT_SETTINGS, normalizeSettings } from '#shared/settings.js'
import {
  clearPendingBatch,
  fetchMarkSettings,
  fetchPendingState,
  removePendingItem,
  saveMarkSettings,
  sendPendingBatch,
  syncPendingBatch,
} from './api.js'
import { renderAnnotatedOverview } from './capture.js'
import { createFallbackTranslator } from './uiLocale.js'

const MAX_RAW_SCENE_CACHE = 6

const initialState = {
  sessionId: '',
  mode: 'browse', // 'browse' | 'pick' | 'region'
  pinsVisible: false,
  collapsed: false,
  drawerOpen: false,
  quickSettingsOpen: false,
  composerOpen: false,
  composerAnchorRect: null,
  lightbox: null, // { src, alt }
  settings: { ...DEFAULT_SETTINGS },
  settingsHydrated: false,
  pageUrl: '',
  pageTitle: '',
  viewport: null,
  snapshotId: '',
  overviewShot: '',
  overviewShots: [],
  items: [],
  livePins: {}, // id -> { visible, rect, clip }（仅用于页面标记框实时渲染，不污染快照 rect）
  sending: false,
  syncing: false,
  receipt: null,
  sendError: '',
  highlightItemId: null,
  toast: null,
}

let state = initialState
const listeners = new Set()
const rawSceneCache = new Map() // sceneKey -> { dataUrl, viewport, pageUrl, pageTitle }
let toastTimer = null
let highlightTimer = null
let hydrateSeq = 0
let activeTranslator = createFallbackTranslator('zh')

export function setStoreTranslator(fn) {
  if (typeof fn === 'function') activeTranslator = fn
}

function tr(key, params) {
  try {
    return activeTranslator(key, params)
  } catch {
    return createFallbackTranslator('zh')(key, params)
  }
}

export function computeSceneKey({ pageUrl = '', scrollX = 0, scrollY = 0, inModal = false, modalLabel = '' } = {}) {
  const sx = Math.round((Number(scrollX) || 0) / 24)
  const sy = Math.round((Number(scrollY) || 0) / 24)
  const modalPart = inModal ? `m:${String(modalLabel || 'dialog').trim().slice(0, 40)}` : 'p'
  return `${String(pageUrl || '').trim().slice(0, 400)}#${sx}:${sy}:${modalPart}`
}

export function cacheRawSceneViewport(sceneKey, entry) {
  if (!sceneKey || !entry?.dataUrl || !entry?.viewport) return
  if (rawSceneCache.has(sceneKey)) rawSceneCache.delete(sceneKey)
  rawSceneCache.set(sceneKey, entry)
  while (rawSceneCache.size > MAX_RAW_SCENE_CACHE) {
    const oldestKey = rawSceneCache.keys().next().value
    rawSceneCache.delete(oldestKey)
  }
}

function emit() {
  for (const fn of [...listeners]) {
    try {
      fn()
    } catch {
      // 忽略单个订阅者异常
    }
  }
}

function setState(patch) {
  const next = typeof patch === 'function' ? patch(state) : { ...state, ...patch }
  if (next === state) return state
  state = next
  emit()
  return state
}

export function getMarkState() {
  return state
}

export function subscribeMarkState(listener) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function useMarkStore(selector = (s) => s) {
  const snap = useSyncExternalStore(subscribeMarkState, getMarkState, getMarkState)
  return selector(snap)
}

export function showToast(kind, text, durationMs = 2800) {
  if (toastTimer) {
    clearTimeout(toastTimer)
    toastTimer = null
  }
  setState({ toast: { kind, text, id: Date.now() } })
  if (durationMs > 0) {
    toastTimer = setTimeout(() => {
      toastTimer = null
      setState({ toast: null })
    }, durationMs)
  }
}

export function clearToast() {
  if (toastTimer) {
    clearTimeout(toastTimer)
    toastTimer = null
  }
  setState({ toast: null })
}

export function flashHighlightItem(itemId, durationMs = 1500) {
  if (highlightTimer) {
    clearTimeout(highlightTimer)
    highlightTimer = null
  }
  setState({ highlightItemId: itemId })
  if (itemId && durationMs > 0) {
    highlightTimer = setTimeout(() => {
      highlightTimer = null
      setState((prev) => (prev.highlightItemId === itemId ? { ...prev, highlightItemId: null } : prev))
    }, durationMs)
  }
}

export function openLightbox(src, alt = '') {
  if (!src) return
  setState({ lightbox: { src, alt } })
}

export function closeLightbox() {
  setState((prev) => (prev.lightbox ? { ...prev, lightbox: null } : prev))
}

export function setActiveSessionId(sessionId) {
  const clean = typeof sessionId === 'string' ? sessionId.trim() : ''
  if (!clean || clean === state.sessionId) return
  rawSceneCache.clear()
  // 切换会话时先清理上一个会话的本地缓存状态，避免串会话
  setState({
    sessionId: clean,
    mode: 'browse',
    snapshotId: '',
    items: [],
    livePins: {},
    overviewShot: '',
    overviewShots: [],
    receipt: null,
    sendError: '',
    sending: false,
    syncing: false,
    toast: null,
    drawerOpen: false,
    quickSettingsOpen: false,
    composerOpen: false,
    composerAnchorRect: null,
    highlightItemId: null,
  })
  void hydrateFromHost(clean)
}

export function setMode(mode) {
  if (mode !== 'browse' && mode !== 'pick' && mode !== 'region') return
  setState({
    mode,
    collapsed: mode === 'browse' ? state.collapsed : false,
    drawerOpen: mode === 'browse' ? state.drawerOpen : false,
    quickSettingsOpen: false,
  })
}

export function togglePinsVisible() {
  setState((prev) => ({ ...prev, pinsVisible: !prev.pinsVisible }))
}

export function toggleCollapsed() {
  setState((prev) => ({
    ...prev,
    collapsed: !prev.collapsed,
    mode: !prev.collapsed ? 'browse' : prev.mode,
    drawerOpen: false,
    quickSettingsOpen: false,
  }))
}

export function setDrawerOpen(open) {
  setState((prev) => {
    const next = typeof open === 'function' ? open(prev.drawerOpen) : Boolean(open)
    return { ...prev, drawerOpen: next, quickSettingsOpen: next ? false : prev.quickSettingsOpen }
  })
}

export function setQuickSettingsOpen(open) {
  setState((prev) => {
    const next = typeof open === 'function' ? open(prev.quickSettingsOpen) : Boolean(open)
    return { ...prev, quickSettingsOpen: next, drawerOpen: next ? false : prev.drawerOpen }
  })
}

export function setComposerOpen(open, anchorRect = undefined) {
  setState((prev) => {
    const next = typeof open === 'function' ? open(prev.composerOpen) : Boolean(open)
    return {
      ...prev,
      composerOpen: next,
      composerAnchorRect: next && anchorRect !== undefined ? anchorRect : next ? prev.composerAnchorRect : null,
    }
  })
}

export function applyLocalSettings(nextRaw, { fromInit = false } = {}) {
  const next = normalizeSettings(nextRaw)
  setState((prev) => {
    const prevSettings = prev.settings || DEFAULT_SETTINGS
    const pinsChanged = next.showPinsAfterAdd !== prevSettings.showPinsAfterAdd
    const dockChanged = next.dockDefault !== prevSettings.dockDefault
    const shouldApplyPins = fromInit ? !prev.settingsHydrated : pinsChanged
    const shouldApplyDock = fromInit ? !prev.settingsHydrated : dockChanged
    return {
      ...prev,
      settings: next,
      settingsHydrated: true,
      pinsVisible: shouldApplyPins ? next.showPinsAfterAdd : prev.pinsVisible,
      collapsed: shouldApplyDock ? next.dockDefault === 'collapsed' : prev.collapsed,
    }
  })
}

export async function updateQuickSettings(patch) {
  const prevSettings = state.settings
  const optimistic = normalizeSettings({ ...prevSettings, ...patch })
  applyLocalSettings(optimistic)
  try {
    const saved = await saveMarkSettings(patch)
    applyLocalSettings(saved)
    return saved
  } catch (error) {
    applyLocalSettings(prevSettings)
    showToast('error', tr('ui.toastQuickSaveFail', { reason: error?.message || '' }))
    return null
  }
}

export async function hydrateSettingsFromHost() {
  try {
    const loaded = await fetchMarkSettings()
    if (loaded) applyLocalSettings(loaded, { fromInit: true })
    return loaded
  } catch {
    return null
  }
}

export function applyAfterAddBehavior(activeSettings) {
  const s = normalizeSettings(activeSettings || state.settings)
  setState((prev) => ({
    ...prev,
    pinsVisible: s.showPinsAfterAdd ? true : prev.pinsVisible,
    mode: s.afterAdd === 'browse' ? 'browse' : prev.mode,
  }))
}

function applyHostSummary(pending) {
  if (!pending || !Array.isArray(pending.items) || pending.items.length === 0) {
    rawSceneCache.clear()
    setState({
      items: [],
      livePins: {},
      snapshotId: '',
      overviewShot: '',
      overviewShots: [],
      composerOpen: false,
      composerAnchorRect: null,
      drawerOpen: false,
      highlightItemId: null,
    })
    return
  }
  setState((prev) => ({
    ...prev,
    snapshotId: pending.snapshotId,
    pageUrl: pending.pageUrl || prev.pageUrl,
    pageTitle: pending.pageTitle || prev.pageTitle,
    viewport: pending.viewport || prev.viewport,
    overviewShot: pending.overviewShot || '',
    overviewShots: Array.isArray(pending.overviewShots) ? pending.overviewShots : [],
    items: pending.items.map((item, idx) => ({
      ...item,
      index: idx + 1,
    })),
  }))
}

export async function hydrateFromHost(sessionId = state.sessionId) {
  if (state.syncing || state.sending) return
  const seq = ++hydrateSeq
  try {
    const res = await fetchPendingState(sessionId, { timeoutMs: 6000 })
    if (seq !== hydrateSeq) return
    if (sessionId && state.sessionId && sessionId !== state.sessionId) return
    applyHostSummary(res.pending)
  } catch {
    // 暂时断线不代表待发送批注已被消费，保留上一次确认的快照。
  }
}

function reindexItems(items) {
  return items.map((item, idx) => ({ ...item, index: idx + 1 }))
}

export async function addAnnotationItem(item, meta = {}) {
  if (state.syncing || state.sending) {
    showToast('info', tr('ui.toastBusy'))
    return false
  }
  if (state.items.length >= MAX_ANNOTATIONS) {
    showToast('info', tr('ui.toastMaxItems', { max: MAX_ANNOTATIONS }))
    return false
  }
  const seq = ++hydrateSeq
  const nextItems = reindexItems([...state.items, item])
  const pageUrl = meta.pageUrl || state.pageUrl
  const pageTitle = meta.pageTitle || state.pageTitle
  const viewport = meta.viewport || state.viewport
  setState({ syncing: true, sendError: '' })

  try {
    const res = await syncPendingBatch(
      state.sessionId,
      {
        pageUrl,
        pageTitle,
        viewport,
        overviewDataUrl: meta.overviewDataUrl || '',
        overviewSceneKey: meta.overviewSceneKey || item.sceneKey || '',
        items: nextItems,
      },
      meta.timeoutMs !== undefined ? { timeoutMs: meta.timeoutMs } : undefined,
    )
    if (seq !== hydrateSeq || !res.pending) return false
    applyHostSummary(res.pending)
    return true
  } catch (error) {
    if (seq === hydrateSeq) showToast('error', tr('ui.toastSyncFail', { reason: error.message }))
    return false
  } finally {
    if (seq === hydrateSeq) setState({ syncing: false })
  }
}

export async function updateAnnotationComment(itemId, comment, meta = {}) {
  if (state.syncing || state.sending) {
    showToast('info', tr('ui.toastSyncBusy'))
    return false
  }
  const seq = ++hydrateSeq
  const prevItems = state.items
  const nextItems = reindexItems(
    state.items.map((item) => (item.id === itemId ? { ...item, comment: comment.trim() } : item)),
  )
  setState({ items: nextItems, syncing: true })
  try {
    const res = await syncPendingBatch(state.sessionId, {
      pageUrl: meta.pageUrl || state.pageUrl,
      pageTitle: meta.pageTitle || state.pageTitle,
      viewport: meta.viewport || state.viewport,
      overviewDataUrl: meta.overviewDataUrl || '',
      overviewShot: state.overviewShot,
      items: nextItems,
    })
    if (seq !== hydrateSeq) return false
    applyHostSummary(res.pending)
    return true
  } catch (error) {
    if (seq !== hydrateSeq) return false
    setState({ items: prevItems })
    showToast('error', tr('ui.toastUpdateFail', { reason: error.message }))
    return false
  } finally {
    if (seq === hydrateSeq) setState({ syncing: false })
  }
}

export async function recaptureAnnotationItem(itemId, { shotDataUrl = '', overviewDataUrl = '', overviewSceneKey = '', pageUrl = '', pageTitle = '', viewport = null } = {}) {
  if (state.syncing || state.sending) {
    showToast('info', tr('ui.toastSyncBusy'))
    return false
  }
  if (!shotDataUrl && !overviewDataUrl) return false
  const seq = ++hydrateSeq
  const prevItems = state.items
  const nextItems = reindexItems(
    state.items.map((item) => (item.id === itemId && shotDataUrl ? { ...item, shotDataUrl } : item)),
  )
  setState({ syncing: true, sendError: '' })
  try {
    const res = await syncPendingBatch(state.sessionId, {
      pageUrl: pageUrl || state.pageUrl,
      pageTitle: pageTitle || state.pageTitle,
      viewport: viewport || state.viewport,
      overviewDataUrl,
      overviewSceneKey,
      overviewShot: state.overviewShot,
      items: nextItems,
    })
    if (seq !== hydrateSeq) return false
    applyHostSummary(res.pending)
    return true
  } catch (error) {
    if (seq !== hydrateSeq) return false
    setState({ items: prevItems })
    showToast('error', tr('ui.toastSyncFail', { reason: error.message }))
    return false
  } finally {
    if (seq === hydrateSeq) setState({ syncing: false })
  }
}

export async function deleteAnnotationItem(itemId) {
  if (state.syncing || state.sending) return
  const seq = ++hydrateSeq
  const prevItems = state.items
  const removedIdx = prevItems.findIndex((item) => item.id === itemId)
  const nextItems = reindexItems(prevItems.filter((item) => item.id !== itemId))
  setState({
    syncing: true,
    items: nextItems,
    drawerOpen: nextItems.length === 0 ? false : state.drawerOpen,
    composerOpen: nextItems.length === 0 ? false : state.composerOpen,
  })
  try {
    // 删掉某条后若剩余条目的原始底图仍在内存缓存，立刻重绘对应场景的总览编号，避免总览图丢失
    const { overview: overviewOpts } = captureOptions(state.settings)
    const overviewUpdates = []
    if (overviewOpts && nextItems.length > 0 && removedIdx >= 0) {
      const affectedScenes = new Set()
      const removedScene = prevItems[removedIdx]?.sceneKey
      if (removedScene) affectedScenes.add(removedScene)
      for (let i = removedIdx; i < nextItems.length; i += 1) {
        if (nextItems[i]?.sceneKey) affectedScenes.add(nextItems[i].sceneKey)
      }
      for (const sceneKey of affectedScenes) {
        const cached = rawSceneCache.get(sceneKey)
        const sceneItems = nextItems.filter((item) => item.sceneKey === sceneKey)
        if (!cached || sceneItems.length === 0) continue
        const redrawn = await renderAnnotatedOverview(cached.dataUrl, cached.viewport, sceneItems, overviewOpts)
        if (redrawn) {
          overviewUpdates.push({
            sceneKey,
            pageUrl: cached.pageUrl,
            pageTitle: cached.pageTitle,
            dataUrl: redrawn,
          })
        }
      }
    }

    if (overviewUpdates.length > 0) {
      const res = await syncPendingBatch(state.sessionId, {
        pageUrl: state.pageUrl,
        pageTitle: state.pageTitle,
        viewport: state.viewport,
        overviewUpdates,
        items: nextItems,
      })
      if (seq === hydrateSeq) applyHostSummary(res.pending)
    } else {
      const res = await removePendingItem(state.sessionId, itemId)
      if (seq === hydrateSeq) applyHostSummary(res.pending)
    }
  } catch (error) {
    if (seq !== hydrateSeq) return
    setState({ items: prevItems })
    showToast('error', tr('ui.toastDeleteFail', { reason: error.message }))
  } finally {
    if (seq === hydrateSeq) setState({ syncing: false })
  }
}

export async function clearAllAnnotations() {
  if (state.syncing || state.sending) return
  const seq = ++hydrateSeq
  const prevState = {
    items: state.items,
    overviewShot: state.overviewShot,
    overviewShots: state.overviewShots,
    snapshotId: state.snapshotId,
  }
  setState({
    syncing: true,
    items: [],
    livePins: {},
    overviewShot: '',
    overviewShots: [],
    snapshotId: '',
    sendError: '',
    drawerOpen: false,
    composerOpen: false,
    composerAnchorRect: null,
  })
  try {
    await clearPendingBatch(state.sessionId)
    rawSceneCache.clear()
  } catch (error) {
    if (seq !== hydrateSeq) return
    setState(prevState)
    showToast('error', tr('ui.toastClearFail', { reason: error.message }))
  } finally {
    if (seq === hydrateSeq) setState({ syncing: false })
  }
}

export async function updateItemRectsFromProbe(rectMap) {
  if (!rectMap || typeof rectMap !== 'object') return
  let changed = false
  const nextItems = state.items.map((item) => {
    if (item.kind !== 'element' || !item.selector) return item
    const nextRect = rectMap[item.id]
    if (!nextRect) return item
    const old = item.rect
    if (
      old &&
      old.x === nextRect.x &&
      old.y === nextRect.y &&
      old.width === nextRect.width &&
      old.height === nextRect.height
    ) {
      return item
    }
    changed = true
    return { ...item, rect: nextRect }
  })
  if (changed) setState({ items: nextItems })
}

function sameBox(a, b) {
  if (!a && !b) return true
  if (!a || !b) return false
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height
}

export function setLivePins(nextPins) {
  if (!nextPins || typeof nextPins !== 'object') return
  const prev = state.livePins || {}
  const prevKeys = Object.keys(prev)
  const nextKeys = Object.keys(nextPins)
  let changed = prevKeys.length !== nextKeys.length
  if (!changed) {
    for (const k of nextKeys) {
      const a = prev[k]
      const b = nextPins[k]
      if (
        !a ||
        !b ||
        a.visible !== b.visible ||
        (a.offscreenDir || null) !== (b.offscreenDir || null) ||
        !sameBox(a.rect, b.rect) ||
        !sameBox(a.clip, b.clip)
      ) {
        changed = true
        break
      }
    }
  }
  if (changed) setState({ livePins: nextPins })
}

export function clearLivePins() {
  if (Object.keys(state.livePins || {}).length > 0) {
    setState({ livePins: {} })
  }
}

export function dismissReceipt() {
  setState({ receipt: null, sendError: '' })
}

export async function sendAllToAgent({ extraText = '' } = {}) {
  if (state.sending || state.syncing || !state.snapshotId || state.items.length === 0) return false
  const seq = ++hydrateSeq
  const { sessionId, snapshotId } = state
  setState({ sending: true, sendError: '', receipt: null })
  try {
    const res = await sendPendingBatch(sessionId, { snapshotId, extraText })
    if (seq !== hydrateSeq) return true
    rawSceneCache.clear()
    setState({
      sending: false,
      receipt: { id: res.messageId, count: res.count, images: res.attachedImages },
      items: [],
      livePins: {},
      snapshotId: '',
      highlightItemId: null,
      overviewShot: '',
      overviewShots: [],
      drawerOpen: false,
      quickSettingsOpen: false,
      composerOpen: false,
      composerAnchorRect: null,
      mode: 'browse',
    })
    if (res.skipReason === 'model_no_image') {
      showToast('info', tr('ui.toastSentModelNoImage', { count: res.count }), 4000)
    } else if (res.skipReason === 'scope_none') {
      showToast('ok', tr('ui.toastSentNoImagesScope', { count: res.count }))
    } else if (res.skipReason === 'limit_reached' && res.skippedImages > 0) {
      showToast('info', tr('ui.toastSentLimited', { count: res.count, images: res.attachedImages, skipped: res.skippedImages }), 4000)
    } else {
      showToast('ok', tr('ui.toastSent', { count: res.count, images: res.attachedImages }))
    }
    return true
  } catch (error) {
    if (seq !== hydrateSeq) return false
    const reason = error.message || tr('ui.toastSendFail')
    setState({ sending: false, sendError: reason })
    showToast('error', reason)
    if (error.stale) void hydrateFromHost(sessionId)
    return false
  }
}
