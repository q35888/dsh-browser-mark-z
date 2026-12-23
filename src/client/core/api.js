import { API_PREFIX } from '#shared/constants.js'

const DEFAULT_TIMEOUT_MS = 10000
const SEND_TIMEOUT_MS = 20000

async function requestJson(path, options = {}) {
  const { timeoutMs = DEFAULT_TIMEOUT_MS, signal: externalSignal, headers: customHeaders, ...rest } = options
  const headers = {
    ...(rest.body !== undefined ? { 'content-type': 'application/json' } : {}),
    ...(customHeaders || {}),
  }
  const controller = typeof AbortController === 'function' ? new AbortController() : null
  let timedOut = false
  let timer = null
  const onExternalAbort = () => controller?.abort()

  if (controller && externalSignal) {
    if (externalSignal.aborted) controller.abort()
    else externalSignal.addEventListener('abort', onExternalAbort, { once: true })
  }
  if (controller && Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0) {
    timer = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, Number(timeoutMs))
  }

  try {
    const res = await fetch(`${API_PREFIX}${path}`, {
      cache: 'no-store',
      credentials: 'same-origin',
      ...rest,
      headers,
      ...(controller ? { signal: controller.signal } : {}),
    })
    const data = await res.json().catch(() => null)
    if (!res.ok || !data || data.ok === false) {
      throw Object.assign(new Error(data?.error || `HTTP ${res.status}`), { stale: data?.stale === true, status: res.status })
    }
    return data
  } catch (error) {
    if (timedOut) {
      throw Object.assign(new Error('请求超时，请重试'), { timedOut: true, status: 0 })
    }
    throw error
  } finally {
    if (timer) clearTimeout(timer)
    if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort)
  }
}

export function shotUrl(filename) {
  if (!filename) return ''
  return `${API_PREFIX}/shots/${encodeURIComponent(filename)}`
}

export async function fetchMarkSettings(options = {}) {
  return (await requestJson('/settings', { method: 'GET', ...options })).settings
}

export async function saveMarkSettings(patch, options = {}) {
  return (await requestJson('/settings', { method: 'POST', body: JSON.stringify(patch), ...options })).settings
}

export async function fetchStorageStats(options = {}) {
  return (await requestJson('/storage', { method: 'GET', ...options })).storage
}

export async function clearStorageShots(mode = 'orphan', options = {}) {
  return requestJson('/storage/clear', { method: 'POST', body: JSON.stringify({ mode }), ...options })
}

export async function fetchPendingState(sessionId, options = {}) {
  const qs = sessionId ? `?sessionId=${encodeURIComponent(sessionId)}` : ''
  return requestJson(`/state${qs}`, { method: 'GET', ...options })
}

export async function syncPendingBatch(sessionId, payload, options = {}) {
  return requestJson('/pending', {
    method: 'POST',
    body: JSON.stringify({ sessionId: sessionId || '', ...payload }),
    ...options,
  })
}

export async function removePendingItem(sessionId, itemId, options = {}) {
  return requestJson('/pending/remove', {
    method: 'POST',
    body: JSON.stringify({ sessionId: sessionId || '', itemId }),
    ...options,
  })
}

export async function clearPendingBatch(sessionId, options = {}) {
  return requestJson('/pending/clear', {
    method: 'POST',
    body: JSON.stringify({ sessionId: sessionId || '' }),
    ...options,
  })
}

export async function sendPendingBatch(sessionId, payload = {}, options = {}) {
  return requestJson('/send', {
    method: 'POST',
    body: JSON.stringify({ sessionId: sessionId || '', ...payload }),
    timeoutMs: SEND_TIMEOUT_MS,
    ...options,
  })
}
