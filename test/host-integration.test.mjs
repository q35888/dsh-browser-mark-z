import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import http from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { API_PREFIX, SOURCE_KIND } from '../src/shared/constants.js'
import { createBrowserMarkHost } from '../src/host/plugin.js'

const TINY_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII='

async function startTestServer(handler, passPeer = true) {
  const server = http.createServer((req, res) => {
    void handler(req, res, passPeer ? { id: 'peer-1', principal: { kind: 'owner' } } : undefined)
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  return {
    base: `http://127.0.0.1:${port}${API_PREFIX}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  }
}

test('host router enforces fail-closed auth and delivers multimodal followup on /send', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'dsh-browser-mark-host-'))
  const followups = []
  const savedImages = []

  const mockAgent = {
    id: 'session-abc',
    followup(msg) {
      followups.push(msg)
    },
  }
  const mockCtx = {
    get(key) {
      if (key === 'agents') {
        return {
          get: (id) => (id === 'session-abc' ? mockAgent : undefined),
          list: () => [mockAgent],
        }
      }
      if (key === 'attachments') {
        return {
          imageLimits: { maxImagesPerMessage: 5 },
          async saveImage(input) {
            const ref = { attachmentId: `att-${savedImages.length + 1}`, mediaType: input.mediaType, name: input.name }
            savedImages.push(ref)
            return ref
          },
        }
      }
      return undefined
    },
  }

  const host = createBrowserMarkHost(mockCtx, { dataDir: dir })

  // 1) 未授权请求返回 401
  const unauthSrv = await startTestServer(host.route.handler, false)
  try {
    const res = await fetch(`${unauthSrv.base}/state`)
    assert.equal(res.status, 401)
  } finally {
    await unauthSrv.close()
  }

  // 2) 授权后的 /pending -> /shots/:name -> /send 完整链路
  const srv = await startTestServer(host.route.handler, true)
  try {
    const saveRes = await fetch(`${srv.base}/pending`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        sessionId: 'session-abc',
        pageUrl: 'http://127.0.0.1:5173/modal',
        pageTitle: '弹窗测试',
        viewport: { width: 1200, height: 800 },
        overviewDataUrl: TINY_PNG_DATA_URL,
        items: [
          {
            id: 'r1',
            kind: 'region',
            comment: '弹窗底部按钮对齐异常',
            inModal: true,
            modalLabel: '新建规则',
            rect: { x: 300, y: 400, width: 320, height: 120 },
            includedElements: [{ tag: 'button', selector: 'dialog[open] .confirm', text: '确定', inModal: true }],
            shotDataUrl: TINY_PNG_DATA_URL,
          },
        ],
      }),
    })
    assert.equal(saveRes.status, 200)
    const saveJson = await saveRes.json()
    assert.equal(saveJson.ok, true)
    assert.equal(saveJson.pending.items.length, 1)
    assert.ok(saveJson.pending.overviewShot)

    const shotRes = await fetch(`${srv.base}/shots/${saveJson.pending.items[0].shot}`)
    assert.equal(shotRes.status, 200)
    assert.equal(shotRes.headers.get('content-type'), 'image/png')

    const sendRes = await fetch(`${srv.base}/send`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId: 'session-abc', extraText: '请优先处理' }),
    })
    assert.equal(sendRes.status, 200)
    const sendJson = await sendRes.json()
    assert.equal(sendJson.count, 1)
    assert.equal(sendJson.attachedImages, 2)

    assert.equal(followups.length, 1)
    assert.equal(typeof followups[0].id, 'string')
    assert.ok(followups[0].id.length > 0)
    assert.equal(followups[0].source.kind, SOURCE_KIND)
    assert.equal(followups[0].source.form, 'direct')
    assert.equal(followups[0].content.filter((b) => b.type === 'image').length, 2)
    assert.equal(followups[0].content.filter((b) => b.type === 'image')[0].attachment.name, 'page-mark-overview.png')
    assert.equal(followups[0].content.filter((b) => b.type === 'image')[1].attachment.name, 'page-mark-1-region.png')
    assert.match(followups[0].content[0].text, /弹窗底部按钮对齐异常/)
    assert.equal(followups[0].content[1].text, '请优先处理')

    // 发送后 pending 已清空
    const stateAfter = await (await fetch(`${srv.base}/state?sessionId=session-abc`)).json()
    assert.equal(stateAfter.pending, null)

    // 3) onPreStep 自动附带路径（含保留 startsRequestSeries 字段）
    await host.store.savePending('session-abc', {
      pageUrl: 'http://127.0.0.1:5173/modal',
      pageTitle: '弹窗测试',
      items: [{ id: 'e1', kind: 'element', comment: '字号调大', tag: 'h2', selector: 'dialog[open] h2', inModal: true, rect: { x: 10, y: 10, width: 100, height: 30 } }],
    })
    const decision = await host.onPreStep(
      {
        agent: mockAgent,
        messages: [{ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '帮我改下' }] }],
        signal: new AbortController().signal,
      },
      async () => ({
        kind: 'enter',
        startsRequestSeries: true,
        messages: [{ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '帮我改下' }] }],
      }),
    )
    assert.equal(decision.kind, 'enter')
    assert.equal(decision.startsRequestSeries, true)
    assert.equal(decision.messages.length, 2)
    assert.equal(decision.messages[1].source.kind, SOURCE_KIND)
    assert.match(decision.messages[1].content[0].text, /字号调大/)
  } finally {
    await srv.close()
    await rm(dir, { recursive: true, force: true })
  }
})

test('host router reports model_no_image and respects maxMessageImageBytes budget', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'dsh-browser-mark-limits-'))
  const followups = []
  let allowImage = false
  let maxMessageImageBytes = 100

  const mockAgent = {
    id: 'session-lim',
    model: { current: () => ({ provider: 'mock', model: 'text-only' }) },
    followup(msg) {
      followups.push(msg)
    },
  }
  const mockCtx = {
    get(key) {
      if (key === 'agents') {
        return { get: (id) => (id === 'session-lim' ? mockAgent : undefined), list: () => [mockAgent] }
      }
      if (key === 'llm') {
        return {
          async resolveModelInfo() {
            return { inputModalities: allowImage ? ['text', 'image'] : ['text'] }
          },
        }
      }
      if (key === 'attachments') {
        return {
          imageLimits: { maxImagesPerMessage: 10, maxMessageImageBytes },
          async saveImage(input) {
            return { attachmentId: `att-${input.name}`, mediaType: input.mediaType, name: input.name }
          },
        }
      }
      return undefined
    },
  }

  const host = createBrowserMarkHost(mockCtx, { dataDir: dir })
  const srv = await startTestServer(host.route.handler, true)
  try {
    // 1) 纯文本模型降级，返回 skipReason='model_no_image'
    await fetch(`${srv.base}/pending`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        sessionId: 'session-lim',
        overviewDataUrl: TINY_PNG_DATA_URL,
        items: [{ id: 't1', kind: 'element', comment: '纯文本测试', shotDataUrl: TINY_PNG_DATA_URL }],
      }),
    })
    const resTextOnly = await (await fetch(`${srv.base}/send`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId: 'session-lim' }),
    })).json()
    assert.equal(resTextOnly.attachedImages, 0)
    assert.equal(resTextOnly.skipReason, 'model_no_image')
    assert.match(followups.at(-1).content[0].text, /不支持图片输入/)

    // 2) 开启图片能力但总字节上限仅够放 1 张（单张 TINY_PNG 约 68 bytes，2 张 136 bytes > 100 bytes）
    allowImage = true
    await fetch(`${srv.base}/pending`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        sessionId: 'session-lim',
        overviewDataUrl: TINY_PNG_DATA_URL,
        items: [{ id: 't2', kind: 'element', comment: '体积限制测试', shotDataUrl: TINY_PNG_DATA_URL }],
      }),
    })
    const resCapped = await (await fetch(`${srv.base}/send`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId: 'session-lim' }),
    })).json()
    assert.equal(resCapped.attachedImages, 1)
    assert.equal(resCapped.skippedImages, 1)
    assert.equal(resCapped.skipReason, 'limit_reached')
  } finally {
    await srv.close()
    await rm(dir, { recursive: true, force: true })
  }
})
