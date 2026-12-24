import { randomUUID } from 'node:crypto'
import { MAX_BODY_BYTES, MAX_IMAGES_PER_SEND, SOURCE_KIND } from '#shared/constants.js'
import { admitRequest } from './auth.js'
import { formatBatchForAgent } from './formatter.js'

function sendJson(res, status, data) {
  const body = JSON.stringify(data)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  res.end(body)
}

async function readJsonBody(req) {
  const chunks = []
  let total = 0
  for await (const chunk of req) {
    total += chunk.length
    if (total > MAX_BODY_BYTES) {
      const err = new Error('request body too large')
      err.status = 413
      throw err
    }
    chunks.push(chunk)
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim()
  if (!raw) return {}
  try {
    return JSON.parse(raw)
  } catch {
    const err = new Error('invalid JSON body')
    err.status = 400
    throw err
  }
}

/**
 * 构造符合 DSH Agent Inbox 契约的不可变 UserMessage（必须携带稳定字符串 id）。
 */
export function createMarkUserMessage({ source, content }) {
  return Object.freeze({
    id: randomUUID(),
    role: 'user',
    source: Object.freeze({ ...source }),
    content: Object.freeze([...content]),
  })
}

async function agentSupportsImages(ctx, agent) {
  try {
    const current = agent?.model?.current?.()
    const llm = ctx && typeof ctx.get === 'function' ? ctx.get('llm') : null
    if (!current || !llm || typeof llm.resolveModelInfo !== 'function') return true
    const info = await llm.resolveModelInfo(current.provider, current.model)
    if (Array.isArray(info?.inputModalities)) {
      return info.inputModalities.includes('image')
    }
    return true
  } catch {
    return true
  }
}

/**
 * 将批次中的总览图与各局部裁剪图通过 ctx.attachments.saveImage 持久化为原生图片块。
 * 同时校验宿主图片张数与总字节预算，并返回精准的略过原因与可自动回收的临时截图列表。
 */
export async function buildBatchMessageContent(ctx, store, batch, extraText = '', agent = null, options = {}) {
  const trimmedExtra = typeof extraText === 'string' ? extraText.trim() : ''

  // 收集本批全部候选截图（先各屏总览，再各条局部）
  const candidates = []
  const seen = new Set()
  const shotExt = (shot) => {
    if (shot?.mediaType === 'image/webp' || /\.webp$/i.test(shot?.filename || '')) return 'webp'
    if (shot?.mediaType === 'image/png' || /\.png$/i.test(shot?.filename || '')) return 'png'
    return 'jpg'
  }
  const addCandidate = (shot, name) => {
    if (!shot?.filename || seen.has(shot.filename)) return
    seen.add(shot.filename)
    candidates.push({ filename: shot.filename, name })
  }

  const overviews = Array.isArray(batch.overviewShots) && batch.overviewShots.length > 0
    ? batch.overviewShots
    : batch.overviewShot
      ? [{ shot: batch.overviewShot }]
      : []

  overviews.forEach((entry, idx) => {
    const ext = shotExt(entry?.shot)
    const name = idx === 0 ? `page-mark-overview.${ext}` : `page-mark-overview-${idx + 1}.${ext}`
    addCandidate(entry?.shot, name)
  })
  for (const item of batch.items || []) {
    if (item.shot) {
      const prefix = item.kind === 'region' ? 'region' : 'element'
      addCandidate(item.shot, `page-mark-${item.index}-${prefix}.${shotExt(item.shot)}`)
    }
  }

  const attachments = ctx && typeof ctx.get === 'function' ? ctx.get('attachments') : null
  const attachedFilenames = new Set()
  const savedShotFilenames = []
  const imageBlocks = []
  let skipReason = ''
  let skippedImages = 0

  if (candidates.length === 0) {
    skipReason = batch.scope === 'none' ? 'scope_none' : ''
  } else if (!attachments || typeof attachments.saveImage !== 'function') {
    skipReason = 'no_attachments_service'
    skippedImages = candidates.length
  } else if (agent && !(await agentSupportsImages(ctx, agent))) {
    skipReason = 'model_no_image'
    skippedImages = candidates.length
  } else {
    const configuredMax = Number.isFinite(Number(options.maxImages)) && Number(options.maxImages) > 0
      ? Math.min(12, Math.floor(Number(options.maxImages)))
      : MAX_IMAGES_PER_SEND
    const hostMax = Number(attachments.imageLimits?.maxImagesPerMessage)
    const maxImages = Number.isFinite(hostMax) && hostMax > 0 ? Math.min(configuredMax, hostMax) : configuredMax
    const hostMaxBytes = Number(attachments.imageLimits?.maxMessageImageBytes)
    const hasByteCap = Number.isFinite(hostMaxBytes) && hostMaxBytes > 0
    let usedBytes = 0

    for (const entry of candidates) {
      if (imageBlocks.length >= maxImages) {
        skippedImages += 1
        skipReason = 'limit_reached'
        continue
      }
      try {
        const file = await store.readShot(entry.filename)
        if (!file) continue
        if (hasByteCap && usedBytes + file.data.length > hostMaxBytes) {
          skippedImages += 1
          skipReason = 'limit_reached'
          continue
        }
        const saved = await attachments.saveImage({
          data: new Uint8Array(file.data),
          mediaType: file.mediaType,
          name: entry.name,
        })
        imageBlocks.push({ type: 'image', attachment: saved })
        attachedFilenames.add(entry.filename)
        savedShotFilenames.push(entry.filename)
        usedBytes += file.data.length
      } catch {
        skippedImages += 1
        if (!skipReason) skipReason = 'save_failed'
      }
    }
  }

  const text = formatBatchForAgent(batch, {
    detail: options.contextDetail,
    attachedFilenames: candidates.length > 0 ? attachedFilenames : null,
    skippedImages,
    skipReason,
  })
  const content = [{ type: 'text', text }]
  if (trimmedExtra) {
    content.push({ type: 'text', text: trimmedExtra })
  }
  for (const block of imageBlocks) {
    content.push(block)
  }

  return {
    content,
    attachedImages: imageBlocks.length,
    skippedImages,
    skipReason,
    savedShotFilenames,
  }
}

export function buildSourceMeta(batch, form = 'snapshot', extraText = '') {
  const overviews = Array.isArray(batch.overviewShots) && batch.overviewShots.length > 0
    ? batch.overviewShots.map((entry) => ({
        sceneKey: entry.sceneKey || '',
        pageUrl: entry.pageUrl || '',
        pageTitle: entry.pageTitle || '',
        shot: entry.shot?.filename || '',
      }))
    : []
  return {
    kind: SOURCE_KIND,
    producer: SOURCE_KIND,
    plugin: SOURCE_KIND,
    form,
    snapshotId: batch.snapshotId,
    pageTitle: batch.pageTitle,
    pageUrl: batch.pageUrl,
    extraText: typeof extraText === 'string' ? extraText.trim() : '',
    overviewShot: batch.overviewShot?.filename || '',
    overviewShots: overviews,
    items: batch.items.map((item) => ({
      id: item.id,
      index: item.index,
      kind: item.kind,
      comment: item.comment,
      tag: item.tag,
      selector: item.selector,
      label: item.label,
      inModal: item.inModal,
      modalLabel: item.modalLabel,
      rect: item.rect,
      sceneKey: item.sceneKey || '',
      pageUrl: item.pageUrl || batch.pageUrl || '',
      pageTitle: item.pageTitle || batch.pageTitle || '',
      shot: item.shot?.filename || '',
    })),
  }
}

export function createRouter({ ctx, apiPrefix, store, settings }) {
  return async function handler(req, res, peer) {
    const admission = admitRequest(ctx, req, peer)
    if (admission.rejection) return sendJson(res, admission.rejection, { ok: false, error: 'unauthorized' })

    const url = new URL(req.url || '/', 'http://localhost')
    let sub = url.pathname.slice(apiPrefix.length) || '/'
    if (sub.length > 1 && sub.endsWith('/')) sub = sub.slice(0, -1)
    const method = String(req.method || 'GET').toUpperCase()

    try {
      if (sub === '/settings' && method === 'GET') {
        return sendJson(res, 200, { ok: true, settings: settings.get() })
      }
      if (sub === '/settings' && method === 'POST') {
        if (admission.peer?.principal?.kind !== 'owner') {
          return sendJson(res, 403, { ok: false, error: '仅主设备可修改截图设置' })
        }
        const updated = await settings.edit(await readJsonBody(req))
        return sendJson(res, 200, { ok: true, settings: updated })
      }

      if (sub === '/storage' && method === 'GET') {
        return sendJson(res, 200, { ok: true, storage: await store.getStorageStats() })
      }
      if (sub === '/storage/clear' && method === 'POST') {
        if (admission.peer?.principal?.kind !== 'owner') {
          return sendJson(res, 403, { ok: false, error: '仅主设备可清理缓存' })
        }
        const body = await readJsonBody(req)
        const mode = body?.mode === 'all' ? 'all' : body?.mode === 'orphan' ? 'orphan' : null
        if (!mode) return sendJson(res, 400, { ok: false, error: '无效的清理模式' })
        const cleared = await store.clearShots({ mode })
        const storage = await store.getStorageStats()
        return sendJson(res, 200, { ok: true, ...cleared, storage })
      }

      if (method === 'GET' && sub === '/state') {
        const sessionId = url.searchParams.get('sessionId') || ''
        const batch = store.getPending(sessionId)
        return sendJson(res, 200, { ok: true, pending: store.toClientSummary(batch) })
      }

      if (method === 'POST' && sub === '/pending') {
        const body = await readJsonBody(req)
        const batch = await store.savePending(body.sessionId || '', body)
        return sendJson(res, 200, { ok: true, pending: store.toClientSummary(batch) })
      }

      if (method === 'POST' && sub === '/pending/remove') {
        const body = await readJsonBody(req)
        const batch = store.removeItem(body.sessionId || '', String(body.itemId || ''))
        return sendJson(res, 200, { ok: true, pending: store.toClientSummary(batch) })
      }

      if (method === 'POST' && sub === '/pending/clear') {
        const body = await readJsonBody(req)
        store.clearPending(body.sessionId || '')
        return sendJson(res, 200, { ok: true, pending: null })
      }

      if (method === 'POST' && sub === '/send') {
        const body = await readJsonBody(req)
        const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : ''
        // 新客户端只提交已同步的快照编号，避免重传截图或复活已自动附带的批次。
        if (!body.snapshotId && Array.isArray(body.items) && body.items.length > 0) {
          await store.savePending(sessionId, body)
        }
        const agents = ctx.get('agents')
        let targetAgent = null
        if (sessionId) {
          targetAgent = agents?.get ? agents.get(sessionId) : null
          if (!targetAgent) {
            return sendJson(res, 409, { ok: false, error: '当前会话尚未就绪，请先在对话中激活或切换到活跃会话' })
          }
        } else if (agents?.list) {
          const all = agents.list()
          targetAgent = all.length > 0 ? all[all.length - 1] : null
        }
        if (!targetAgent || typeof targetAgent.followup !== 'function') {
          return sendJson(res, 409, { ok: false, error: '当前没有活跃会话，请先打开一个会话' })
        }
        const resolvedId = String(targetAgent.id || sessionId)
        const batch = store.getPending(resolvedId)
        if (body.snapshotId && batch?.snapshotId !== body.snapshotId) {
          return sendJson(res, 409, { ok: false, stale: true, error: '批注已发送或有变动，请核对待发送列表' })
        }
        if (!batch) {
          return sendJson(res, 400, { ok: false, error: '暂无待发送的批注' })
        }
        const currentSettings = settings.get()
        const extraText = typeof body.extraText === 'string' ? body.extraText : ''
        const { content, attachedImages, skippedImages, skipReason, savedShotFilenames } = await buildBatchMessageContent(
          ctx,
          store,
          batch,
          extraText,
          targetAgent,
          { maxImages: currentSettings.maxImages, contextDetail: currentSettings.contextDetail },
        )
        const userMessage = createMarkUserMessage({
          source: buildSourceMeta(batch, 'direct', extraText),
          content,
        })
        if (!store.isCurrent(resolvedId, batch)) {
          return sendJson(res, 409, { ok: false, stale: true, error: '批注或截图设置已变动，请核对后再试' })
        }
        targetAgent.followup(userMessage)
        store.commitPending(resolvedId, batch.snapshotId, { cleanupShots: savedShotFilenames })
        return sendJson(res, 200, {
          ok: true,
          messageId: userMessage.id,
          count: batch.items.length,
          attachedImages,
          skippedImages,
          skipReason,
          sessionId: String(targetAgent.id),
        })
      }

      if (method === 'GET' && sub.startsWith('/shots/')) {
        const filename = sub.slice('/shots/'.length)
        const file = await store.readShot(filename)
        if (!file) return sendJson(res, 404, { ok: false, error: 'shot not found' })
        res.writeHead(200, {
          'content-type': file.mediaType,
          'cache-control': 'private, max-age=3600',
        })
        res.end(file.data)
        return
      }

      return sendJson(res, 404, { ok: false, error: 'not found', sub })
    } catch (error) {
      const status = Number(error?.status) || 500
      return sendJson(res, status, { ok: false, error: String(error?.message || error) })
    }
  }
}
