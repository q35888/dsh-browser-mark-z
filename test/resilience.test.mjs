import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'
import { fetchMarkSettings, syncPendingBatch } from '../src/client/core/api.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

async function loadClientStore() {
  const result = await esbuild.build({
    entryPoints: [path.join(ROOT, 'src/client/core/store.js')],
    bundle: true,
    format: 'esm',
    platform: 'node',
    write: false,
    plugins: [
      {
        name: 'stub-react',
        setup(build) {
          build.onResolve({ filter: /^react$/ }, () => ({ path: 'react', namespace: 'stub' }))
          build.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
            contents: 'export function useSyncExternalStore(_sub, getSnap) { return getSnap() }',
            loader: 'js',
          }))
        },
      },
    ],
  })
  const code = result.outputFiles[0].text
  const url = `data:text/javascript;base64,${Buffer.from(code, 'utf8').toString('base64')}`
  return import(url)
}

test('hung API fetch aborts via AbortController and rejects with timedOut error', async (t) => {
  const origFetch = globalThis.fetch
  let observedSignal = null
  globalThis.fetch = (_url, init = {}) => {
    observedSignal = init.signal
    return new Promise((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => {
        const err = new Error('aborted')
        err.name = 'AbortError'
        reject(err)
      })
    })
  }
  t.after(() => {
    globalThis.fetch = origFetch
  })

  await assert.rejects(
    () =>
      Promise.race([
        fetchMarkSettings({ timeoutMs: 40 }),
        new Promise((_, reject) => setTimeout(() => reject(new Error('fetchMarkSettings hung')), 500)),
      ]),
    (err) => err?.timedOut === true && /超时/.test(err.message),
  )
  assert.equal(observedSignal?.aborted, true)
})

test('GET API requests omit content-type header while POST requests send JSON content-type', async (t) => {
  const origFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url, method: init.method || 'GET', headers: init.headers || {} })
    return new Response(JSON.stringify({ ok: true, settings: { quality: 'balanced', scope: 'both' }, pending: null }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  }
  t.after(() => {
    globalThis.fetch = origFetch
  })

  await fetchMarkSettings()
  await syncPendingBatch('s1', { items: [{ id: '1' }] })

  assert.equal(calls[0].headers['content-type'], undefined)
  assert.equal(calls[1].headers['content-type'], 'application/json')
})

test('addAnnotationItem releases syncing lock after sync timeout so subsequent saves still work', async (t) => {
  const origFetch = globalThis.fetch
  let attempt = 0
  globalThis.fetch = async (_url, init = {}) => {
    attempt += 1
    if (attempt === 1) {
      return new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => {
          const err = new Error('aborted')
          err.name = 'AbortError'
          reject(err)
        })
      })
    }
    return new Response(
      JSON.stringify({
        ok: true,
        pending: {
          snapshotId: 'snap-2',
          items: [{ id: 'a1', index: 1, kind: 'element', comment: 'ok' }],
        },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    )
  }
  t.after(() => {
    globalThis.fetch = origFetch
  })

  const store = await loadClientStore()
  const first = await Promise.race([
    store.addAnnotationItem({ id: 'a1', kind: 'element', comment: 'ok' }, { timeoutMs: 40 }),
    new Promise((_, reject) => setTimeout(() => reject(new Error('addAnnotationItem hung')), 500)),
  ])
  assert.equal(first, false)
  assert.equal(store.getMarkState().syncing, false)
  assert.equal(store.getMarkState().toast?.kind, 'error')

  const second = await store.addAnnotationItem({ id: 'a1', kind: 'element', comment: 'ok' }, { timeoutMs: 200 })
  assert.equal(second, true)
  assert.equal(store.getMarkState().items.length, 1)
})
