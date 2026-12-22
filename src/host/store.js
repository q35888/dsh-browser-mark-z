import { randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, stat, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { MAX_ANNOTATIONS, MAX_SHOT_BYTES } from '#shared/constants.js'

const SAFE_SHOT_NAME = /^[a-zA-Z0-9_-]{4,80}\.(png|jpg|jpeg|webp)$/
const DATA_URL_RE = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=\s]+)$/

export function resolveDataDir(customDir) {
  if (typeof customDir === 'string' && customDir.trim() !== '') {
    return path.resolve(customDir.trim())
  }
  const base = process.env.DSH_HOME || path.join(homedir(), '.dsh')
  return path.join(base, 'browser-mark')
}

function clampRect(rect) {
  if (!rect || typeof rect !== 'object') return null
  const x = Math.round(Number(rect.x))
  const y = Math.round(Number(rect.y))
  const width = Math.round(Number(rect.width ?? rect.w))
  const height = Math.round(Number(rect.height ?? rect.h))
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(width) || !Number.isFinite(height)) {
    return null
  }
  if (width <= 0 || height <= 0) return null
  return { x, y, width, height }
}

function cleanText(value, maxLen = 400) {
  if (typeof value !== 'string') return ''
  return value.replace(/\r\n?/g, '\n').trim().slice(0, maxLen)
}

function sanitizeIncludedElements(list) {
  if (!Array.isArray(list)) return []
  const result = []
  for (const item of list.slice(0, 12)) {
    if (!item || typeof item !== 'object') continue
    const tag = cleanText(item.tag, 40).toLowerCase()
    const selector = cleanText(item.selector, 220)
    if (!tag && !selector) continue
    result.push({
      tag: tag || 'el',
      selector,
      text: cleanText(item.text, 120),
      role: cleanText(item.role, 40),
      inModal: Boolean(item.inModal),
      rect: clampRect(item.rect),
    })
  }
  return result
}

function sanitizeStyles(styles) {
  if (!styles || typeof styles !== 'object') return {}
  const out = {}
  const allowed = [
    'display', 'position', 'fontSize', 'fontWeight', 'color',
    'backgroundColor', 'borderRadius', 'padding', 'margin', 'zIndex',
  ]
  for (const key of allowed) {
    if (typeof styles[key] === 'string' && styles[key].trim() !== '') {
      out[key] = styles[key].trim().slice(0, 80)
    }
  }
  return out
}

export function createMarkStore({ dataDir, getScope = () => 'both' } = {}) {
  const rootDir = resolveDataDir(dataDir)
  const shotsDir = path.join(rootDir, 'shots')
  const pendingBySession = new Map()
  let globalPending = null
  let lastSessionId = ''

  async function ensureShotsDir() {
    await mkdir(shotsDir, { recursive: true })
  }

  async function saveDataUrlShot(dataUrl, prefix = 'shot') {
    if (typeof dataUrl !== 'string' || dataUrl === '') return null
    const match = DATA_URL_RE.exec(dataUrl.trim())
    if (!match) return null
    const mediaType = match[1]
    const b64 = match[2].replace(/\s+/g, '')
    const buf = Buffer.from(b64, 'base64')
    if (buf.length === 0 || buf.length > MAX_SHOT_BYTES) return null
    const ext = mediaType === 'image/png' ? 'png' : mediaType === 'image/webp' ? 'webp' : 'jpg'
    const safePrefix = String(prefix).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24) || 'shot'
    const filename = `${safePrefix}-${Date.now().toString(36)}-${randomUUID().slice(0, 8)}.${ext}`
    await ensureShotsDir()
    const fullPath = path.join(shotsDir, filename)
    await writeFile(fullPath, buf)
    return { filename, fullPath, mediaType, bytes: buf.length }
  }

  function resolveSafeShotPath(filename) {
    if (typeof filename !== 'string' || !SAFE_SHOT_NAME.test(filename)) return null
    const resolved = path.resolve(shotsDir, filename)
    if (!resolved.startsWith(path.resolve(shotsDir) + path.sep)) return null
    return resolved
  }

  async function readShot(filename) {
    const fullPath = resolveSafeShotPath(filename)
    if (!fullPath) return null
    try {
      const data = await readFile(fullPath)
      const ext = path.extname(filename).toLowerCase()
      const mediaType = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg'
      return { data, mediaType, fullPath, filename }
    } catch {
      return null
    }
  }

  async function pruneOldShots(maxFiles = 160, maxAgeMs = 24 * 60 * 60 * 1000) {
    try {
      const names = await readdir(shotsDir)
      const now = Date.now()
      const entries = []
      for (const name of names) {
        if (!SAFE_SHOT_NAME.test(name)) continue
        const fullPath = path.join(shotsDir, name)
        try {
          const st = await stat(fullPath)
          entries.push({ fullPath, mtimeMs: st.mtimeMs })
        } catch {
          // 忽略并发清理的文件
        }
      }
      entries.sort((a, b) => b.mtimeMs - a.mtimeMs)
      const toDelete = entries.filter((entry, idx) => idx >= maxFiles || now - entry.mtimeMs > maxAgeMs)
      await Promise.all(toDelete.map((entry) => unlink(entry.fullPath).catch(() => {})))
    } catch {
      // shots 目录尚未创建时忽略
    }
  }

  function collectActiveShotNames() {
    const active = new Set()
    const record = (batch) => {
      if (!batch) return
      if (batch.overviewShot?.filename) active.add(batch.overviewShot.filename)
      for (const item of batch.items || []) {
        if (item.shot?.filename) active.add(item.shot.filename)
      }
    }
    for (const batch of pendingBySession.values()) record(batch)
    record(globalPending)
    return active
  }

  async function getStorageStats() {
    const activeNames = collectActiveShotNames()
    let shotFiles = 0
    let shotBytes = 0
    let orphanFiles = 0
    let orphanBytes = 0
    try {
      const names = await readdir(shotsDir)
      for (const name of names) {
        if (!SAFE_SHOT_NAME.test(name)) continue
        try {
          const st = await stat(path.join(shotsDir, name))
          shotFiles += 1
          shotBytes += st.size
          if (!activeNames.has(name)) {
            orphanFiles += 1
            orphanBytes += st.size
          }
        } catch {
          // 忽略并发删除的文件
        }
      }
    } catch {
      // shots 目录尚未创建
    }
    let pendingSessions = pendingBySession.size
    let pendingItems = 0
    for (const batch of pendingBySession.values()) pendingItems += batch.items?.length || 0
    if (globalPending && globalPending.items?.length) {
      pendingSessions += 1
      pendingItems += globalPending.items.length
    }
    return {
      shotFiles,
      shotBytes,
      orphanFiles,
      orphanBytes,
      pendingSessions,
      pendingItems,
      shotsDir,
    }
  }

  async function clearShots({ mode = 'orphan' } = {}) {
    const all = mode === 'all'
    const activeNames = all ? new Set() : collectActiveShotNames()
    let removedFiles = 0
    let removedBytes = 0
    try {
      const names = await readdir(shotsDir)
      for (const name of names) {
        if (!SAFE_SHOT_NAME.test(name)) continue
        if (!all && activeNames.has(name)) continue
        const fullPath = path.join(shotsDir, name)
        try {
          const st = await stat(fullPath)
          await unlink(fullPath)
          removedFiles += 1
          removedBytes += st.size
        } catch {
          // 忽略并发删除
        }
      }
    } catch {
      // shots 目录尚未创建
    }
    if (all) {
      const stripShots = (batch) => ({
        ...batch,
        snapshotId: randomUUID(),
        overviewShot: null,
        items: batch.items.map((item) => ({ ...item, shot: null })),
      })
      for (const [key, batch] of pendingBySession.entries()) {
        pendingBySession.set(key, stripShots(batch))
      }
      if (globalPending) globalPending = stripShots(globalPending)
    }
    return { removedFiles, removedBytes }
  }

  function resolveSessionKey(sessionId) {
    const clean = typeof sessionId === 'string' ? sessionId.trim() : ''
    if (clean !== '') {
      lastSessionId = clean
      return clean
    }
    return ''
  }

  function adoptGlobalIfNeeded(sessionId) {
    if (!sessionId || !globalPending || pendingBySession.has(sessionId)) return
    pendingBySession.set(sessionId, globalPending)
    globalPending = null
  }

  function findPending(sessionId = '') {
    const key = resolveSessionKey(sessionId)
    if (key) {
      adoptGlobalIfNeeded(key)
      return pendingBySession.get(key) || null
    }
    if (lastSessionId && pendingBySession.has(lastSessionId)) {
      return pendingBySession.get(lastSessionId)
    }
    return globalPending
  }

  // 三条发送路径共用同一份裁过范围的快照，文本路径、回执和实际附件不会各用一套规则。
  function getPending(sessionId = '') {
    const batch = findPending(sessionId)
    if (!batch) return null
    const scope = getScope()
    return {
      ...batch, scope,
      overviewShot: scope === 'both' || scope === 'overview' ? batch.overviewShot : null,
      items: scope === 'both' || scope === 'detail' ? batch.items : batch.items.map(item => ({ ...item, shot: null })),
    }
  }

  function isCurrent(sessionId, batch) {
    return batch.scope === getScope() && batch.snapshotId === findPending(sessionId)?.snapshotId
  }

  function toClientSummary(batch) {
    if (!batch) return null
    return {
      snapshotId: batch.snapshotId,
      sessionId: batch.sessionId,
      pageUrl: batch.pageUrl,
      pageTitle: batch.pageTitle,
      viewport: batch.viewport,
      overviewShot: batch.overviewShot ? batch.overviewShot.filename : '',
      updatedAt: batch.updatedAt,
      items: batch.items.map((item) => ({
        id: item.id,
        index: item.index,
        kind: item.kind,
        comment: item.comment,
        tag: item.tag,
        selector: item.selector,
        label: item.label,
        text: item.text,
        componentName: item.componentName,
        role: item.role,
        ariaLabel: item.ariaLabel,
        inModal: item.inModal,
        modalLabel: item.modalLabel,
        rect: item.rect,
        styles: item.styles,
        domSnippet: item.domSnippet,
        includedElements: item.includedElements,
        shot: item.shot ? item.shot.filename : '',
        createdAt: item.createdAt,
      })),
    }
  }

  async function savePending(sessionId, payload) {
    const key = resolveSessionKey(sessionId)
    const rawItems = Array.isArray(payload?.items) ? payload.items.slice(0, MAX_ANNOTATIONS) : []
    if (rawItems.length === 0) {
      clearPending(key)
      return null
    }

    const existing = getPending(key)
    const scope = getScope()
    const allowOverview = scope === 'both' || scope === 'overview'
    const allowDetail = scope === 'both' || scope === 'detail'
    const existingShotById = new Map()
    if (existing) {
      for (const oldItem of existing.items) {
        if (oldItem.shot) existingShotById.set(oldItem.id, oldItem.shot)
      }
    }

    let overviewShot = null
    if (allowOverview && typeof payload.overviewDataUrl === 'string' && payload.overviewDataUrl.startsWith('data:image/')) {
      overviewShot = await saveDataUrlShot(payload.overviewDataUrl, 'overview')
    } else if (allowOverview && existing?.overviewShot && payload.overviewShot === existing.overviewShot.filename) {
      overviewShot = existing.overviewShot
    }

    const items = []
    for (let i = 0; i < rawItems.length; i += 1) {
      const raw = rawItems[i]
      if (!raw || typeof raw !== 'object') continue
      const id = cleanText(raw.id, 64) || randomUUID().slice(0, 12)
      const kind = raw.kind === 'region' ? 'region' : 'element'

      let shot = null
      if (allowDetail && typeof raw.shotDataUrl === 'string' && raw.shotDataUrl.startsWith('data:image/')) {
        shot = await saveDataUrlShot(raw.shotDataUrl, kind === 'region' ? 'region' : 'el')
      } else if (allowDetail && existingShotById.has(id) && raw.shot === existingShotById.get(id).filename) {
        shot = existingShotById.get(id)
      }

      items.push({
        id,
        index: i + 1,
        kind,
        comment: cleanText(raw.comment, 2000),
        tag: cleanText(raw.tag, 40).toLowerCase(),
        selector: cleanText(raw.selector, 320),
        label: cleanText(raw.label, 120),
        text: cleanText(raw.text, 240),
        componentName: cleanText(raw.componentName, 80),
        role: cleanText(raw.role, 40),
        ariaLabel: cleanText(raw.ariaLabel, 120),
        inModal: Boolean(raw.inModal),
        modalLabel: cleanText(raw.modalLabel, 80),
        rect: clampRect(raw.rect),
        styles: sanitizeStyles(raw.styles),
        domSnippet: cleanText(raw.domSnippet, 480),
        includedElements: sanitizeIncludedElements(raw.includedElements),
        shot,
        createdAt: Number(raw.createdAt) || Date.now(),
      })
    }

    if (items.length === 0) {
      clearPending(key)
      return null
    }

    const vpW = Math.round(Number(payload?.viewport?.width ?? payload?.viewport?.w))
    const vpH = Math.round(Number(payload?.viewport?.height ?? payload?.viewport?.h))

    const batch = {
      snapshotId: randomUUID(),
      sessionId: key,
      pageUrl: cleanText(payload?.pageUrl, 1000),
      pageTitle: cleanText(payload?.pageTitle, 240),
      viewport: Number.isFinite(vpW) && Number.isFinite(vpH) && vpW > 0 && vpH > 0
        ? { width: vpW, height: vpH }
        : null,
      overviewShot,
      items,
      updatedAt: Date.now(),
    }

    if (key) {
      pendingBySession.set(key, batch)
      globalPending = null
    } else {
      globalPending = batch
    }

    void pruneOldShots()
    return getPending(key)
  }

  function removeItem(sessionId, itemId) {
    const key = resolveSessionKey(sessionId)
    const batch = getPending(key)
    if (!batch) return null
    const nextItems = batch.items
      .filter((item) => item.id !== itemId)
      .map((item, idx) => ({ ...item, index: idx + 1 }))
    if (nextItems.length === 0) {
      clearPending(key)
      return null
    }
    const updated = {
      ...batch,
      snapshotId: randomUUID(),
      // 删除后编号重排，旧总览会指向错误位置。
      overviewShot: null,
      items: nextItems,
      updatedAt: Date.now(),
    }
    if (key) pendingBySession.set(key, updated)
    else if (lastSessionId && pendingBySession.has(lastSessionId)) pendingBySession.set(lastSessionId, updated)
    else globalPending = updated
    return updated
  }

  function clearPending(sessionId = '') {
    const key = resolveSessionKey(sessionId)
    if (key) {
      pendingBySession.delete(key)
    } else if (lastSessionId && pendingBySession.has(lastSessionId)) {
      pendingBySession.delete(lastSessionId)
    }
    if (!key) globalPending = null
  }

  function commitPending(sessionId = '', expectedSnapshotId = '') {
    const key = resolveSessionKey(sessionId)
    const targetKey = key || (lastSessionId && pendingBySession.has(lastSessionId) ? lastSessionId : '')
    if (targetKey) {
      const current = pendingBySession.get(targetKey)
      if (!current) return false
      if (expectedSnapshotId && current.snapshotId !== expectedSnapshotId) return false
      pendingBySession.delete(targetKey)
      return true
    }
    if (!globalPending) return false
    if (expectedSnapshotId && globalPending.snapshotId !== expectedSnapshotId) return false
    globalPending = null
    return true
  }

  function takePending(sessionId = '') {
    const found = getPending(sessionId)
    if (!found) return null
    commitPending(sessionId, found.snapshotId)
    return found
  }

  return {
    rootDir,
    shotsDir,
    getPending,
    isCurrent,
    savePending,
    removeItem,
    clearPending,
    commitPending,
    takePending,
    readShot,
    pruneOldShots,
    getStorageStats,
    clearShots,
    toClientSummary,
  }
}
