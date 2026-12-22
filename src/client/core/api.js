import { API_PREFIX } from '#shared/constants.js'

async function requestJson(path, options = {}) {
  const res = await fetch(`${API_PREFIX}${path}`, {
    cache: 'no-store',
    credentials: 'same-origin',
    ...options,
    headers: {
      'content-type': 'application/json',
      ...(options.headers || {}),
    },
  })
  const data = await res.json().catch(() => null)
  if (!res.ok || !data || data.ok === false) {
    throw Object.assign(new Error(data?.error || `HTTP ${res.status}`), { stale: data?.stale === true, status: res.status })
  }
  return data
}

export function shotUrl(filename) {
  if (!filename) return ''
  return `${API_PREFIX}/shots/${encodeURIComponent(filename)}`
}

export async function fetchMarkSettings() {
  return (await requestJson('/settings')).settings
}

export async function saveMarkSettings(patch) {
  return (await requestJson('/settings', { method: 'POST', body: JSON.stringify(patch) })).settings
}

export async function fetchStorageStats() {
  return (await requestJson('/storage', { method: 'GET', headers: {} })).storage
}

export async function clearStorageShots(mode = 'orphan') {
  return requestJson('/storage/clear', { method: 'POST', body: JSON.stringify({ mode }) })
}

export async function fetchPendingState(sessionId) {
  const qs = sessionId ? `?sessionId=${encodeURIComponent(sessionId)}` : ''
  return requestJson(`/state${qs}`, { method: 'GET', headers: {} })
}

export async function syncPendingBatch(sessionId, payload) {
  return requestJson('/pending', {
    method: 'POST',
    body: JSON.stringify({ sessionId: sessionId || '', ...payload }),
  })
}

export async function removePendingItem(sessionId, itemId) {
  return requestJson('/pending/remove', {
    method: 'POST',
    body: JSON.stringify({ sessionId: sessionId || '', itemId }),
  })
}

export async function clearPendingBatch(sessionId) {
  return requestJson('/pending/clear', {
    method: 'POST',
    body: JSON.stringify({ sessionId: sessionId || '' }),
  })
}

export async function sendPendingBatch(sessionId, payload = {}) {
  return requestJson('/send', {
    method: 'POST',
    body: JSON.stringify({ sessionId: sessionId || '', ...payload }),
  })
}
