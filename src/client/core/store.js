import { useSyncExternalStore } from 'react'
import { MAX_ANNOTATIONS } from '#shared/constants.js'
import { DEFAULT_SETTINGS, normalizeSettings } from '#shared/settings.js'
import {
  clearPendingBatch,
  fetchMarkSettings,
  fetchPendingState,
  removePendingItem,
  sendPendingBatch,
  syncPendingBatch,
} from './api.js'

const initialState = {
  sessionId: '',
  mode: 'browse', // 'browse' | 'pick' | 'region'
  pinsVisible: false,
  collapsed: false,
  drawerOpen: false,
  composerOpen: false,
  settings: { ...DEFAULT_SETTINGS },
  settingsHydrated: false,
  pageUrl: '',
  pageTitle: '',
  viewport: null,
  snapshotId: '',
  overviewShot: '',
  items: [],
  sending: false,
  syncing: false,
  receipt: null,
  sendError: '',
  highlightItemId: null,
  toast: null,
}

let state = initialState
const listeners = new Set()
let toastTimer = null
let highlightTimer = null
let hydrateSeq = 0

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

export function showToast(kind, text, durationMs = 2600) {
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

export function setActiveSessionId(sessionId) {
  const clean = typeof sessionId === 'string' ? sessionId.trim() : ''
  if (!clean || clean === state.sessionId) return
  // 切换会话时先清理上一个会话的本地缓存状态，避免串会话
  setState({
    sessionId: clean,
    snapshotId: '',
    items: [],
    overviewShot: '',
    receipt: null,
    sendError: '',
    sending: false,
    syncing: false,
    toast: null,
    drawerOpen: false,
    composerOpen: false,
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
  }))
}

export function setDrawerOpen(open) {
  setState((prev) => ({ ...prev, drawerOpen: typeof open === 'function' ? open(prev.drawerOpen) : Boolean(open) }))
}

export function setComposerOpen(open) {
  setState((prev) => ({ ...prev, composerOpen: typeof open === 'function' ? open(prev.composerOpen) : Boolean(open) }))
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
    setState({
      items: [],
      snapshotId: '',
      overviewShot: '',
      composerOpen: false,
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
    showToast('info', '正在处理上一条批注，请稍候重试')
    return false
  }
  if (state.items.length >= MAX_ANNOTATIONS) {
    showToast('info', `每次最多添加 ${MAX_ANNOTATIONS} 条，请先发送这一批`)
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
        items: nextItems,
      },
      meta.timeoutMs !== undefined ? { timeoutMs: meta.timeoutMs } : undefined,
    )
    if (seq !== hydrateSeq || !res.pending) return false
    applyHostSummary(res.pending)
    return true
  } catch (error) {
    if (seq === hydrateSeq) showToast('error', `同步批注失败：${error.message}`)
    return false
  } finally {
    if (seq === hydrateSeq) setState({ syncing: false })
  }
}

export async function updateAnnotationComment(itemId, comment, meta = {}) {
  if (state.syncing || state.sending) {
    showToast('info', '正在同步批注，请稍候重试')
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
    showToast('error', `更新失败：${error.message}`)
    return false
  } finally {
    if (seq === hydrateSeq) setState({ syncing: false })
  }
}

export async function deleteAnnotationItem(itemId) {
  if (state.syncing || state.sending) return
  const seq = ++hydrateSeq
  const prevItems = state.items
  const nextItems = reindexItems(state.items.filter((item) => item.id !== itemId))
  setState({
    syncing: true,
    items: nextItems,
    drawerOpen: nextItems.length === 0 ? false : state.drawerOpen,
    composerOpen: nextItems.length === 0 ? false : state.composerOpen,
  })
  try {
    const res = await removePendingItem(state.sessionId, itemId)
    if (seq === hydrateSeq) applyHostSummary(res.pending)
  } catch (error) {
    if (seq !== hydrateSeq) return
    setState({ items: prevItems })
    showToast('error', `删除失败：${error.message}`)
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
    snapshotId: state.snapshotId,
  }
  setState({
    syncing: true,
    items: [],
    overviewShot: '',
    snapshotId: '',
    sendError: '',
    drawerOpen: false,
    composerOpen: false,
  })
  try {
    await clearPendingBatch(state.sessionId)
  } catch (error) {
    if (seq !== hydrateSeq) return
    setState(prevState)
    showToast('error', `清空失败：${error.message}`)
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
    setState({
      sending: false,
      receipt: { id: res.messageId, count: res.count, images: res.attachedImages },
      items: [],
      snapshotId: '',
      highlightItemId: null,
      overviewShot: '',
      drawerOpen: false,
      composerOpen: false,
      mode: 'browse',
    })
    showToast('ok', `已提交 ${res.count} 条批注 · ${res.attachedImages} 张截图`)
    return true
  } catch (error) {
    if (seq !== hydrateSeq) return false
    const reason = error.message || '发送失败'
    setState({ sending: false, sendError: reason })
    showToast('error', reason)
    if (error.stale) void hydrateFromHost(sessionId)
    return false
  }
}
