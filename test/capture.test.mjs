import test from 'node:test'
import assert from 'node:assert/strict'
import { captureOptions } from '../src/shared/settings.js'
import * as capture from '../src/client/core/capture.js'

test('all quality profiles cap both edges proportionally, never upscale, and vary JPEG compression', () => {
  let previous = 0
  for (const [quality, detail, overview] of [['compact',800,960], ['balanced',1200,1440], ['high',1920,2160]]) {
    const plan = captureOptions({quality,scope:'both'})
    assert.equal(plan.detail.maxEdge, detail)
    assert.equal(plan.overview.maxEdge, overview)
    assert.ok(plan.detail.jpegQuality > previous && plan.detail.jpegQuality <= 1)
    previous = plan.detail.jpegQuality
    assert.deepEqual(capture.outputSize(4096,2048,plan.detail.maxEdge), {width:detail, height:detail/2, scale:detail/4096})
    assert.deepEqual(capture.outputSize(2048,4096,plan.overview.maxEdge), {width:overview/2, height:overview, scale:overview/4096})
    assert.deepEqual(capture.outputSize(313,160,plan.detail.maxEdge), {width:313, height:160, scale:1})
  }
})

test('no screenshot mode never calls Electron, including when the preference is unavailable', async () => {
  let calls = 0
  const frame = { capturePage: () => { calls++; return null } }
  for (const scope of ['none', undefined]) {
    const shots = await capture.captureAnnotation(frame, { width:800, height:600 }, [{kind:'region'}], { quality:'high', scope })
    assert.deepEqual(shots, { shotDataUrl:'', overviewDataUrl:'' })
  }
  assert.equal(calls, 0)
  assert.equal(captureOptions({quality:'high',scope:'detail'}).overview, null)
  assert.equal(captureOptions({quality:'compact',scope:'overview'}).detail, null)
  assert.equal(captureOptions({quality:'balanced',scope:'both',highlightShot:true}).detail.highlight, true)
  assert.equal(captureOptions({quality:'balanced',scope:'both',highlightShot:false}).detail.highlight, false)
})

test('hung Electron capturePage times out cleanly instead of blocking annotation save forever', async () => {
  const hungFrame = {
    isConnected: true,
    capturePage: () => new Promise(() => {}),
  }
  const started = Date.now()
  const shots = await Promise.race([
    capture.captureAnnotation(
      hungFrame,
      { width: 800, height: 600 },
      [{ id: 'b1', kind: 'element', rect: { x: 10, y: 10, width: 100, height: 40 } }],
      { quality: 'balanced', scope: 'both' },
      { captureTimeoutMs: 40 },
    ),
    new Promise((_, reject) => setTimeout(() => reject(new Error('captureAnnotation hung')), 500)),
  ])
  assert.deepEqual(shots, { shotDataUrl: '', overviewDataUrl: '' })
  assert.ok(Date.now() - started < 450)
})

test('detached webview frame skips capturePage and returns null immediately', async () => {
  let calls = 0
  const detached = {
    isConnected: false,
    capturePage: () => {
      calls += 1
      return new Promise(() => {})
    },
  }
  const res = await capture.captureWebviewViewport(detached, { timeoutMs: 40 })
  assert.equal(res, null)
  assert.equal(calls, 0)
})

test('hung image decode times out cleanly in cropTargetFromViewport and renderAnnotatedOverview', async (t) => {
  const prevImage = globalThis.Image
  globalThis.Image = class HungImage {
    set src(_v) {}
  }
  t.after(() => {
    globalThis.Image = prevImage
  })
  const crop = await Promise.race([
    capture.cropTargetFromViewport('data:image/png;base64,AAAA', { width: 400, height: 300 }, { x: 0, y: 0, width: 50, height: 50 }, { decodeTimeoutMs: 40 }),
    new Promise((_, reject) => setTimeout(() => reject(new Error('crop hung')), 500)),
  ])
  const overview = await Promise.race([
    capture.renderAnnotatedOverview('data:image/png;base64,AAAA', { width: 400, height: 300 }, [], { decodeTimeoutMs: 40 }),
    new Promise((_, reject) => setTimeout(() => reject(new Error('overview hung')), 500)),
  ])
  assert.equal(crop, '')
  assert.equal(overview, '')
})

test('captureWebviewViewport prefers nativeImg.toJPEG over lossless PNG toDataURL', async () => {
  let jpegCalled = 0
  let pngCalled = 0
  const frame = {
    isConnected: true,
    capturePage: async () => ({
      isEmpty: () => false,
      toJPEG: (q) => {
        jpegCalled += 1
        assert.equal(q, 96)
        return new Uint8Array([0xff, 0xd8, 0xff, 0xd9])
      },
      toDataURL: () => {
        pngCalled += 1
        return 'data:image/png;base64,AAAA'
      },
      getSize: () => ({ width: 1200, height: 800 }),
    }),
  }
  const res = await capture.captureWebviewViewport(frame)
  assert.ok(res)
  assert.equal(jpegCalled, 1)
  assert.equal(pngCalled, 0)
  assert.ok(res.dataUrl.startsWith('data:image/jpeg;base64,'))
  assert.equal(res.pixelWidth, 1200)
})

test('captureWebviewViewport wakes compositor and retries when first capture returns empty frame', async () => {
  let captureCalls = 0
  let wakeCalls = 0
  let seenRect = null
  const frame = {
    isConnected: true,
    executeJavaScript: async () => {
      wakeCalls += 1
      return true
    },
    capturePage: async (rect) => {
      captureCalls += 1
      if (captureCalls === 1) {
        return { isEmpty: () => true, toDataURL: () => '' }
      }
      seenRect = rect
      return {
        isEmpty: () => false,
        toDataURL: () => 'data:image/jpeg;base64,/9j/2w==',
        getSize: () => ({ width: 1344, height: 974 }),
      }
    },
  }
  const res = await capture.captureWebviewViewport(frame, { viewport: { width: 1344, height: 974 } })
  assert.ok(res)
  assert.equal(captureCalls, 2)
  assert.equal(wakeCalls, 1)
  assert.deepEqual(seenRect, { x: 0, y: 0, width: 1344, height: 974 })
})

test('captureAnnotation reuses prefetchedCapture without calling capturePage and reports structured failure reasons', async () => {
  let captureCalls = 0
  const frame = {
    isConnected: true,
    capturePage: async () => {
      captureCalls += 1
      return { isEmpty: () => true }
    },
  }
  let failureReason = ''
  const shots = await capture.captureAnnotation(
    frame,
    { width: 800, height: 600 },
    [{ id: 'b1', kind: 'region', rect: { x: 10, y: 10, width: 100, height: 50 } }],
    { quality: 'balanced', scope: 'both' },
    {
      prefetchedCapture: Promise.resolve({ dataUrl: 'data:image/jpeg;base64,AAAA', pixelWidth: 800, pixelHeight: 600 }),
      decodeTimeoutMs: 40,
      onCaptureFailure: (r) => { failureReason = r },
    },
  )
  // Node 环境下没有 DOM Image，但确认跳过了 frame.capturePage 并通过回调上报 decode_failed
  assert.equal(captureCalls, 0)
  assert.deepEqual(shots, { shotDataUrl: '', overviewDataUrl: '' })
  assert.equal(failureReason, 'decode_failed')

  let apiReason = ''
  const noApi = await capture.captureWebviewViewport({ isConnected: true }, { onFailure: (r) => { apiReason = r } })
  assert.equal(noApi, null)
  assert.equal(apiReason, 'no_capture_api')
})

test('encodeCanvas prefers WebP and falls back to JPEG when WebP is unsupported', () => {
  const webpCanvas = {
    toDataURL(mime, quality) {
      if (mime === 'image/webp') return `data:image/webp;base64,WEBP_${quality}`
      return `data:image/jpeg;base64,JPEG_${quality}`
    },
  }
  assert.equal(capture.encodeCanvas(webpCanvas, 0.88), 'data:image/webp;base64,WEBP_0.88')

  // 模拟浏览器不支持 webp 时按规范回退返回 png，应自动改用 jpeg 而非放大成无损 png
  const pngFallbackCanvas = {
    toDataURL(mime, quality) {
      if (mime === 'image/webp') return 'data:image/png;base64,BIGPNG'
      return `data:image/jpeg;base64,JPEG_${quality}`
    },
  }
  assert.equal(capture.encodeCanvas(pngFallbackCanvas, 0.86), 'data:image/jpeg;base64,JPEG_0.86')
})

test('shouldSkipRedundantDetail skips viewport-dominating boxes while keeping cards and narrow headers', () => {
  const vp = { width: 1344, height: 974 }
  // 图谱页大框（81% 宽 × 57% 高）：总览像素密度已等同局部图，应跳过重复局部
  assert.equal(capture.shouldSkipRedundantDetail(vp, { x: 244, y: 345, width: 1089, height: 556 }), true)
  // 近全屏大框（>55% 面积）：跳过重复局部
  assert.equal(capture.shouldSkipRedundantDetail(vp, { x: 40, y: 40, width: 1100, height: 700 }), true)
  // 常规卡片（33% 宽 × 60% 高，20% 面积）：保留高清局部图
  assert.equal(capture.shouldSkipRedundantDetail(vp, { x: 384, y: 257, width: 407, height: 583 }), false)
  // 顶部通栏导航（97% 宽 × 8% 高）：保留局部缩略图方便辨认
  assert.equal(capture.shouldSkipRedundantDetail(vp, { x: 20, y: 0, width: 1300, height: 78 }), false)
})

test('captureAnnotation skips redundant detail on large box with overview and uses expanded padding on normal elements', async (t) => {
  const prevImage = globalThis.Image
  const prevDocument = globalThis.document
  const drawCalls = []
  globalThis.Image = class MockImage {
    constructor() {
      this.naturalWidth = 2688
      this.naturalHeight = 1948
    }
    set src(_v) {
      queueMicrotask(() => this.onload?.())
    }
  }
  globalThis.document = {
    createElement: () => ({
      width: 0,
      height: 0,
      getContext: () => ({
        drawImage: (...args) => drawCalls.push(args),
        save() {},
        restore() {},
        strokeRect() {},
        fillRect() {},
        setLineDash() {},
        beginPath() {},
        arc() {},
        fill() {},
        fillText() {},
      }),
      toDataURL: (mime) => (mime === 'image/webp' ? 'data:image/webp;base64,UklGRg==' : 'data:image/jpeg;base64,/9j/'),
    }),
  }
  t.after(() => {
    globalThis.Image = prevImage
    globalThis.document = prevDocument
  })

  const vp = { width: 1344, height: 974 }
  const prefetched = Promise.resolve({ dataUrl: 'data:image/jpeg;base64,/9j/', pixelWidth: 2688, pixelHeight: 1948 })

  // 1) 大框 + both 模式：跳过重复局部图并回调 onDetailSkipped
  let skippedReason = ''
  const bigRes = await capture.captureAnnotation(
    { isConnected: true },
    vp,
    [{ id: 'big', index: 1, kind: 'region', rect: { x: 244, y: 345, width: 1089, height: 556 } }],
    { quality: 'balanced', scope: 'both' },
    { prefetchedCapture: prefetched, onDetailSkipped: (r) => { skippedReason = r } },
  )
  assert.equal(skippedReason, 'covered_by_overview')
  assert.equal(bigRes.shotDataUrl, '')
  assert.equal(bigRes.overviewDataUrl, 'data:image/webp;base64,UklGRg==')

  // 2) 常规小元素 + detail 模式：使用扩大后的 36px 留白并输出 WebP
  drawCalls.length = 0
  const smallRes = await capture.captureAnnotation(
    { isConnected: true },
    vp,
    [{ id: 'sm', index: 1, kind: 'element', rect: { x: 200, y: 200, width: 100, height: 40 } }],
    { quality: 'balanced', scope: 'detail' },
    { prefetchedCapture: prefetched },
  )
  assert.equal(smallRes.shotDataUrl, 'data:image/webp;base64,UklGRg==')
  assert.equal(smallRes.overviewDataUrl, '')
  // Retina 2x：cropX = 200-36 = 164 -> srcX = 328；cropW = 100+72 = 172 -> srcW = 344
  assert.equal(drawCalls.length, 1)
  assert.equal(drawCalls[0][1], 328)
  assert.equal(drawCalls[0][3], 344)
})
