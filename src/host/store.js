import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, readdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises'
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

function cleanNum(value) {
  const n = Math.round(Number(value))
  return Number.isFinite(n) ? n : 0
}

function defaultSceneKey(pageUrl = '', scrollX = 0, scrollY = 0, inModal = false, modalLabel = '') {
  const sx = Math.round(cleanNum(scrollX) / 24)
  const sy = Math.round(cleanNum(scrollY) / 24)
  const modalPart = inModal ? `m:${cleanText(modalLabel, 40) || 'dialog'}` : 'p'
  return `${cleanText(pageUrl, 400)}#${sx}:${sy}:${modalPart}`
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

function sanitizeAnchor(anchor) {
  if (!anchor || typeof anchor !== 'object') return null
  const width = Math.max(1, cleanNum(anchor.width))
  const height = Math.max(1, cleanNum(anchor.height))
  const rawZoom = Number(anchor.captureZoom)
  const captureZoom = Number.isFinite(rawZoom) && rawZoom > 0.1 && rawZoom < 10 ? rawZoom : 1
  return {
    selector: cleanText(anchor.selector, 420),
    offsetX: cleanNum(anchor.offsetX),
    offsetY: cleanNum(anchor.offsetY),
    width,
    height,
    isScrollContainer: Boolean(anchor.isScrollContainer),
    anchorScrollX: cleanNum(anchor.anchorScrollX),
    anchorScrollY: cleanNum(anchor.anchorScrollY),
    captureScrollX: cleanNum(anchor.captureScrollX),
    captureScrollY: cleanNum(anchor.captureScrollY),
    captureZoom,
    inModal: Boolean(anchor.inModal),
    modalSelector: cleanText(anchor.modalSelector, 420),
  }
}

function collectBatchShotNames(batch) {
  const names = []
  if (!batch) return names
  if (batch.overviewShot?.filename) names.push(batch.overviewShot.filename)
  for (const entry of batch.overviewShots || []) {
    if (entry?.shot?.filename) names.push(entry.shot.filename)
  }
  for (const item of batch.items || []) {
    if (item.shot?.filename) names.push(item.shot.filename)
  }
  return names
}

export function createMarkStore({ dataDir, getScope = () => 'both' } = {}) {
  const rootDir = resolveDataDir(dataDir)
  const shotsDir = path.join(rootDir, 'shots')
  const pendingFile = path.join(rootDir, 'pending.json')
  const pendingBySession = new Map()
  let globalPending = null
  let lastSessionId = ''
  let persistChain = Promise.resolve()
  let cleanupChain = Promise.resolve()

  function resolveSafeShotPath(filename) {
    if (typeof filename !== 'string' || !SAFE_SHOT_NAME.test(filename)) return null
    const resolved = path.resolve(shotsDir, filename)
    if (!resolved.startsWith(path.resolve(shotsDir) + path.sep)) return null
    return resolved
  }

  function restoreShotRef(raw) {
    if (!raw || typeof raw !== 'object' || typeof raw.filename !== 'string') return null
    const fullPath = resolveSafeShotPath(raw.filename)
    if (!fullPath || !existsSync(fullPath)) return null
    const ext = path.extname(raw.filename).toLowerCase()
    const mediaType = raw.mediaType || (ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg')
    return {
      filename: raw.filename,
      fullPath,
      mediaType,
      bytes: Number(raw.bytes) || 0,
    }
  }

  function restorePersistedBatch(raw) {
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.items) || raw.items.length === 0) return null
    const items = raw.items.slice(0, MAX_ANNOTATIONS).map((item, idx) => ({
      ...item,
      index: idx + 1,
      pageUrl: cleanText(item.pageUrl || raw.pageUrl, 1000),
      pageTitle: cleanText(item.pageTitle || raw.pageTitle, 240),
      scrollX: cleanNum(item.scrollX),
      scrollY: cleanNum(item.scrollY),
      sceneKey: cleanText(item.sceneKey, 500) || defaultSceneKey(item.pageUrl || raw.pageUrl, item.scrollX, item.scrollY, item.inModal, item.modalLabel),
      shot: restoreShotRef(item.shot),
    }))
    const overviewShots = []
    if (Array.isArray(raw.overviewShots)) {
      for (const entry of raw.overviewShots) {
        const shot = restoreShotRef(entry?.shot)
        if (!shot) continue
        overviewShots.push({
          sceneKey: cleanText(entry.sceneKey, 500),
          pageUrl: cleanText(entry.pageUrl, 1000),
          pageTitle: cleanText(entry.pageTitle, 240),
          shot,
        })
      }
    }
    const overviewShot = restoreShotRef(raw.overviewShot) || overviewShots[overviewShots.length - 1]?.shot || null
    return {
      ...raw,
      snapshotId: cleanText(raw.snapshotId, 80) || randomUUID(),
      overviewShot,
      overviewShots,
      items,
    }
  }

  // 启动时恢复上次未发送的批注草稿，避免重启 DSH 后丢失
  try {
    if (existsSync(pendingFile)) {
      const parsed = JSON.parse(readFileSync(pendingFile, 'utf8'))
      if (parsed && typeof parsed === 'object') {
        if (typeof parsed.lastSessionId === 'string') lastSessionId = parsed.lastSessionId
        if (parsed.sessions && typeof parsed.sessions === 'object') {
          for (const [sid, rawBatch] of Object.entries(parsed.sessions)) {
            const restored = restorePersistedBatch(rawBatch)
            if (restored) pendingBySession.set(sid, restored)
          }
        }
        if (parsed.globalPending) {
          globalPending = restorePersistedBatch(parsed.globalPending)
        }
      }
    }
  } catch {
    // 损坏的历史草稿文件不影响启动
  }

  function serializePendingSnapshot() {
    const sessions = {}
    for (const [sid, batch] of pendingBySession.entries()) {
      sessions[sid] = batch
    }
    return JSON.stringify({
      version: 1,
      lastSessionId,
      globalPending,
      sessions,
    })
  }

  function schedulePersist() {
    const payload = serializePendingSnapshot()
    const isEmpty = pendingBySession.size === 0 && !globalPending
    persistChain = persistChain
      .then(async () => {
        if (isEmpty) {
          await unlink(pendingFile).catch(() => {})
          return
        }
        await mkdir(rootDir, { recursive: true })
        const tmpFile = `${pendingFile}.${randomUUID().slice(0, 8)}.tmp`
        await writeFile(tmpFile, payload, 'utf8')
        await rename(tmpFile, pendingFile)
      })
      .catch(() => {})
    return persistChain
  }

  async function flushPersist() {
    await persistChain
  }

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

  function collectActiveShotNames() {
    const active = new Set()
    const record = (batch) => {
      if (!batch) return
      for (const name of collectBatchShotNames(batch)) active.add(name)
    }
    for (const batch of pendingBySession.values()) record(batch)
    record(globalPending)
    return active
  }

  function unlinkUnreferencedShots(candidateNames) {
    if (!candidateNames || candidateNames.length === 0) return Promise.resolve()
    const unique = [...new Set(candidateNames)]
    cleanupChain = cleanupChain
      .then(async () => {
        const active = collectActiveShotNames()
        await Promise.all(
          unique.map((name) => {
            if (!name || active.has(name)) return Promise.resolve()
            const fullPath = resolveSafeShotPath(name)
            if (!fullPath) return Promise.resolve()
            return unlink(fullPath).catch(() => {})
          }),
        )
      })
      .catch(() => {})
    return cleanupChain
  }

  async function pruneOldShots(maxFiles = 160, maxAgeMs = 24 * 60 * 60 * 1000) {
    try {
      const activeNames = collectActiveShotNames()
      const names = await readdir(shotsDir)
      const now = Date.now()
      const entries = []
      for (const name of names) {
        if (!SAFE_SHOT_NAME.test(name)) continue
        if (activeNames.has(name)) continue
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

  async function getStorageStats() {
    await cleanupChain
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
    await cleanupChain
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
        overviewShots: [],
        items: batch.items.map((item) => ({ ...item, shot: null })),
      })
      for (const [key, batch] of pendingBySession.entries()) {
        pendingBySession.set(key, stripShots(batch))
      }
      if (globalPending) globalPending = stripShots(globalPending)
      await schedulePersist()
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
    void schedulePersist()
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
    const allowOverview = scope === 'both' || scope === 'overview'
    const allowDetail = scope === 'both' || scope === 'detail'
    return {
      ...batch,
      scope,
      overviewShot: allowOverview ? batch.overviewShot : null,
      overviewShots: allowOverview ? (batch.overviewShots || []) : [],
      items: allowDetail ? batch.items : batch.items.map((item) => ({ ...item, shot: null })),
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
      overviewShots: (batch.overviewShots || []).map((entry) => ({
        sceneKey: entry.sceneKey,
        pageUrl: entry.pageUrl,
        pageTitle: entry.pageTitle,
        shot: entry.shot ? entry.shot.filename : '',
      })),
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
        anchor: item.anchor || null,
        docId: item.docId || '',
        pageUrl: item.pageUrl || batch.pageUrl,
        pageTitle: item.pageTitle || batch.pageTitle,
        scrollX: cleanNum(item.scrollX),
        scrollY: cleanNum(item.scrollY),
        sceneKey: item.sceneKey || '',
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

    const existingRaw = findPending(key)
    const prevShotNames = collectBatchShotNames(existingRaw)
    const scope = getScope()
    const allowOverview = scope === 'both' || scope === 'overview'
    const allowDetail = scope === 'both' || scope === 'detail'
    const existingShotById = new Map()
    const existingOverviewByScene = new Map()
    if (existingRaw) {
      for (const oldItem of existingRaw.items || []) {
        if (oldItem.shot) existingShotById.set(oldItem.id, oldItem.shot)
      }
      for (const entry of existingRaw.overviewShots || []) {
        if (entry?.sceneKey && entry.shot) existingOverviewByScene.set(entry.sceneKey, entry)
      }
      if (existingRaw.overviewShot && existingOverviewByScene.size === 0) {
        const fallbackKey = existingRaw.items?.[existingRaw.items.length - 1]?.sceneKey || defaultSceneKey(existingRaw.pageUrl)
        existingOverviewByScene.set(fallbackKey, {
          sceneKey: fallbackKey,
          pageUrl: existingRaw.pageUrl,
          pageTitle: existingRaw.pageTitle,
          shot: existingRaw.overviewShot,
        })
      }
    }

    const batchPageUrl = cleanText(payload?.pageUrl, 1000)
    const batchPageTitle = cleanText(payload?.pageTitle, 240)

    const items = []
    for (let i = 0; i < rawItems.length; i += 1) {
      const raw = rawItems[i]
      if (!raw || typeof raw !== 'object') continue
      const id = cleanText(raw.id, 64) || randomUUID().slice(0, 12)
      const kind = raw.kind === 'region' ? 'region' : 'element'
      const itemPageUrl = cleanText(raw.pageUrl || batchPageUrl, 1000)
      const itemPageTitle = cleanText(raw.pageTitle || batchPageTitle, 240)
      const scrollX = cleanNum(raw.scrollX)
      const scrollY = cleanNum(raw.scrollY)
      const inModal = Boolean(raw.inModal)
      const modalLabel = cleanText(raw.modalLabel, 80)
      const sceneKey = cleanText(raw.sceneKey, 500) || defaultSceneKey(itemPageUrl, scrollX, scrollY, inModal, modalLabel)

      let shot = null
      const rawShotName = typeof raw.shot === 'string' ? raw.shot : raw.shot?.filename || ''
      if (allowDetail && typeof raw.shotDataUrl === 'string' && raw.shotDataUrl.startsWith('data:image/')) {
        shot = await saveDataUrlShot(raw.shotDataUrl, kind === 'region' ? 'region' : 'el')
      } else if (allowDetail && existingShotById.has(id) && (!rawShotName || rawShotName === existingShotById.get(id).filename)) {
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
        inModal,
        modalLabel,
        rect: clampRect(raw.rect),
        styles: sanitizeStyles(raw.styles),
        domSnippet: cleanText(raw.domSnippet, 480),
        includedElements: sanitizeIncludedElements(raw.includedElements),
        anchor: sanitizeAnchor(raw.anchor),
        docId: cleanText(raw.docId, 80),
        pageUrl: itemPageUrl,
        pageTitle: itemPageTitle,
        scrollX,
        scrollY,
        sceneKey,
        shot,
        createdAt: Number(raw.createdAt) || Date.now(),
      })
    }

    if (items.length === 0) {
      clearPending(key)
      return null
    }

    // 保留仍存在批注的场景总览，并写入本次新增或重绘的场景总览
    const activeSceneKeys = new Set(items.map((item) => item.sceneKey))
    const nextOverviewByScene = new Map()
    if (allowOverview) {
      for (const [sKey, entry] of existingOverviewByScene.entries()) {
        if (activeSceneKeys.has(sKey)) nextOverviewByScene.set(sKey, entry)
      }
      // 批量更新多个场景的重绘总览（如删除条目后重排编号）
      if (Array.isArray(payload?.overviewUpdates)) {
        for (const upd of payload.overviewUpdates) {
          if (!upd?.sceneKey || !activeSceneKeys.has(upd.sceneKey)) continue
          if (typeof upd.dataUrl === 'string' && upd.dataUrl.startsWith('data:image/')) {
            const saved = await saveDataUrlShot(upd.dataUrl, 'overview')
            if (saved) {
              nextOverviewByScene.set(upd.sceneKey, {
                sceneKey: upd.sceneKey,
                pageUrl: cleanText(upd.pageUrl || batchPageUrl, 1000),
                pageTitle: cleanText(upd.pageTitle || batchPageTitle, 240),
                shot: saved,
              })
            }
          }
        }
      }
      const targetSceneKey = cleanText(payload?.overviewSceneKey, 500) || items[items.length - 1].sceneKey
      if (typeof payload?.overviewDataUrl === 'string' && payload.overviewDataUrl.startsWith('data:image/')) {
        const saved = await saveDataUrlShot(payload.overviewDataUrl, 'overview')
        if (saved) {
          nextOverviewByScene.set(targetSceneKey, {
            sceneKey: targetSceneKey,
            pageUrl: batchPageUrl || items[items.length - 1].pageUrl,
            pageTitle: batchPageTitle || items[items.length - 1].pageTitle,
            shot: saved,
          })
        }
      } else if (
        existingRaw?.overviewShot &&
        payload?.overviewShot === existingRaw.overviewShot.filename &&
        !nextOverviewByScene.has(targetSceneKey)
      ) {
        nextOverviewByScene.set(targetSceneKey, {
          sceneKey: targetSceneKey,
          pageUrl: batchPageUrl || existingRaw.pageUrl,
          pageTitle: batchPageTitle || existingRaw.pageTitle,
          shot: existingRaw.overviewShot,
        })
      }
    }

    // 按条目首次出现顺序排列各场景总览图，保证编号与总览顺序一致
    const overviewShots = []
    const seenScenes = new Set()
    for (const item of items) {
      if (seenScenes.has(item.sceneKey)) continue
      seenScenes.add(item.sceneKey)
      const entry = nextOverviewByScene.get(item.sceneKey)
      if (entry) overviewShots.push(entry)
    }
    const overviewShot = overviewShots.length > 0 ? overviewShots[overviewShots.length - 1].shot : null

    const vpW = Math.round(Number(payload?.viewport?.width ?? payload?.viewport?.w))
    const vpH = Math.round(Number(payload?.viewport?.height ?? payload?.viewport?.h))

    const batch = {
      snapshotId: randomUUID(),
      sessionId: key,
      pageUrl: batchPageUrl || items[items.length - 1].pageUrl,
      pageTitle: batchPageTitle || items[items.length - 1].pageTitle,
      viewport: Number.isFinite(vpW) && Number.isFinite(vpH) && vpW > 0 && vpH > 0
        ? { width: vpW, height: vpH }
        : existingRaw?.viewport || null,
      overviewShot,
      overviewShots,
      items,
      updatedAt: Date.now(),
    }

    if (key) {
      pendingBySession.set(key, batch)
      globalPending = null
    } else {
      globalPending = batch
    }

    await schedulePersist()
    await unlinkUnreferencedShots(prevShotNames)
    void pruneOldShots()
    return getPending(key)
  }

  function removeItem(sessionId, itemId) {
    const key = resolveSessionKey(sessionId)
    const batch = findPending(key)
    if (!batch) return null
    const removedIdx = batch.items.findIndex((item) => item.id === itemId)
    if (removedIdx === -1) return getPending(key)
    const removedItem = batch.items[removedIdx]
    const prevShotNames = collectBatchShotNames(batch)

    const nextItems = batch.items
      .filter((item) => item.id !== itemId)
      .map((item, idx) => ({ ...item, index: idx + 1 }))
    if (nextItems.length === 0) {
      clearPending(key)
      return null
    }

    // 仅使被删条目所在场景及后续编号发生变化的场景总览失效；前面未变编号的场景总览保持有效
    const shiftedScenes = new Set([removedItem.sceneKey])
    for (let i = removedIdx; i < nextItems.length; i += 1) {
      shiftedScenes.add(nextItems[i].sceneKey)
    }
    const remainingScenes = new Set(nextItems.map((item) => item.sceneKey))
    const nextOverviewShots = (batch.overviewShots || []).filter(
      (entry) => remainingScenes.has(entry.sceneKey) && !shiftedScenes.has(entry.sceneKey),
    )
    const nextOverviewShot = nextOverviewShots.length > 0 ? nextOverviewShots[nextOverviewShots.length - 1].shot : null

    const updated = {
      ...batch,
      snapshotId: randomUUID(),
      overviewShot: nextOverviewShot,
      overviewShots: nextOverviewShots,
      items: nextItems,
      updatedAt: Date.now(),
    }
    if (key) pendingBySession.set(key, updated)
    else if (lastSessionId && pendingBySession.has(lastSessionId)) pendingBySession.set(lastSessionId, updated)
    else globalPending = updated

    void schedulePersist()
    void unlinkUnreferencedShots(prevShotNames)
    return getPending(key)
  }

  function clearPending(sessionId = '') {
    const key = resolveSessionKey(sessionId)
    const prevNames = []
    if (key) {
      prevNames.push(...collectBatchShotNames(pendingBySession.get(key)))
      pendingBySession.delete(key)
    } else if (lastSessionId && pendingBySession.has(lastSessionId)) {
      prevNames.push(...collectBatchShotNames(pendingBySession.get(lastSessionId)))
      pendingBySession.delete(lastSessionId)
    }
    if (!key) {
      prevNames.push(...collectBatchShotNames(globalPending))
      globalPending = null
    }
    void schedulePersist()
    void unlinkUnreferencedShots(prevNames)
  }

  function commitPending(sessionId = '', expectedSnapshotId = '', options = {}) {
    const key = resolveSessionKey(sessionId)
    const targetKey = key || (lastSessionId && pendingBySession.has(lastSessionId) ? lastSessionId : '')
    let committed = null
    if (targetKey) {
      const current = pendingBySession.get(targetKey)
      if (!current) return false
      if (expectedSnapshotId && current.snapshotId !== expectedSnapshotId) return false
      committed = current
      pendingBySession.delete(targetKey)
    } else {
      if (!globalPending) return false
      if (expectedSnapshotId && globalPending.snapshotId !== expectedSnapshotId) return false
      committed = globalPending
      globalPending = null
    }
    void schedulePersist()
    // 已写入 DSH 持久附件库的临时截图自动回收，避免闲置缓存堆积
    if (Array.isArray(options?.cleanupShots) && options.cleanupShots.length > 0) {
      void unlinkUnreferencedShots(options.cleanupShots)
    } else if (options?.cleanupAllCommitted && committed) {
      void unlinkUnreferencedShots(collectBatchShotNames(committed))
    }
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
    pendingFile,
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
    flushPersist,
  }
}
