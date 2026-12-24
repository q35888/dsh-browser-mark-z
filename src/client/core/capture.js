import { captureOptions } from '#shared/settings.js'

const DEFAULT_CAPTURE_TIMEOUT_MS = 5000
const DEFAULT_DECODE_TIMEOUT_MS = 4000
const DEFAULT_WAKE_AFTER_MS = 350
const DEFAULT_WAKE_TIMEOUT_MS = 450
const RAW_JPEG_QUALITY = 96

/**
 * 优先输出 WebP（高对比度界面中文小字更干净且体积省 25–35%），运行环境不支持 WebP 编码时自动回退 JPEG。
 */
export function encodeCanvas(canvas, quality = 0.88) {
  try {
    const webp = canvas.toDataURL('image/webp', quality)
    if (typeof webp === 'string' && webp.startsWith('data:image/webp;')) return webp
  } catch {
    // 回退到 JPEG
  }
  return canvas.toDataURL('image/jpeg', quality)
}

/**
 * 当开启总览图且目标框已覆盖视口主体时，再单独裁局部图几乎与总览重合且像素密度无增益，
 * 直接跳过重复局部图可省近一半图片 token。
 */
export function shouldSkipRedundantDetail(viewport, targetRect) {
  if (!viewport || !targetRect) return false
  const vw = Math.max(1, Number(viewport.width) || 0)
  const vh = Math.max(1, Number(viewport.height) || 0)
  const left = Math.max(0, Number(targetRect.x) || 0)
  const top = Math.max(0, Number(targetRect.y) || 0)
  const right = Math.min(vw, (Number(targetRect.x) || 0) + (Number(targetRect.width) || 0))
  const bottom = Math.min(vh, (Number(targetRect.y) || 0) + (Number(targetRect.height) || 0))
  const visW = Math.max(0, right - left)
  const visH = Math.max(0, bottom - top)
  if (visW <= 0 || visH <= 0) return false
  const widthRatio = visW / vw
  const heightRatio = visH / vh
  const areaRatio = (visW * visH) / (vw * vh)
  return areaRatio >= 0.55 || (widthRatio >= 0.75 && heightRatio >= 0.55)
}

/**
 * 基于 Electron webview.capturePage() 的无闪烁、Retina DPI 无关截图与标注合成引擎。
 * 宿主层 UI 本身不在 guest webview 内部，因此 capturePage 天然干净，无需隐藏/重绘。
 */

function withTimeout(promise, timeoutMs, label) {
  const limit = Number(timeoutMs)
  if (!Number.isFinite(limit) || limit <= 0) return promise
  return new Promise((resolve, reject) => {
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      reject(Object.assign(new Error(`${label} timed out after ${limit}ms`), { timedOut: true }))
    }, limit)
    Promise.resolve(promise).then(
      (value) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(value)
      },
      (err) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        reject(err)
      },
    )
  })
}

/**
 * 将 Electron NativeImage 字节转为 base64，优先走原生 C++ JPEG 编码以避开 5MP 无损 PNG 阻塞主线程。
 */
function bytesToBase64(bytes) {
  if (!bytes || bytes.length === 0) return ''
  if (typeof Buffer !== 'undefined' && typeof Buffer.from === 'function') {
    return Buffer.from(bytes).toString('base64')
  }
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  let binary = ''
  const chunkSize = 0x8000
  for (let i = 0; i < view.length; i += chunkSize) {
    binary += String.fromCharCode(...view.subarray(i, i + chunkSize))
  }
  return typeof btoa === 'function' ? btoa(binary) : ''
}

function nativeImageToDataUrl(nativeImg) {
  if (!nativeImg) return ''
  if (typeof nativeImg.toJPEG === 'function') {
    try {
      const jpegBytes = nativeImg.toJPEG(RAW_JPEG_QUALITY)
      if (jpegBytes && jpegBytes.length > 0) {
        const b64 = bytesToBase64(jpegBytes)
        if (b64) return `data:image/jpeg;base64,${b64}`
      }
    } catch {
      // 回退到 toDataURL
    }
  }
  if (typeof nativeImg.toDataURL === 'function') {
    try {
      return nativeImg.toDataURL() || ''
    } catch {
      return ''
    }
  }
  return ''
}

// 在静止的 Electron webview 中触发一帧不可见合成提交，解除 Chromium Viz CopyOutputRequest 久等。
const WAKE_COMPOSITOR_SCRIPT = `(() => new Promise((resolve) => {
  try {
    const el = document.createElement('div');
    el.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;opacity:0.001;pointer-events:none;z-index:-1;transform:translateZ(0);';
    (document.body || document.documentElement)?.appendChild(el);
    requestAnimationFrame(() => requestAnimationFrame(() => {
      try { el.remove(); } catch {}
      resolve(true);
    }));
  } catch {
    resolve(false);
  }
}))()`

export async function wakeWebviewCompositor(frame, timeoutMs = DEFAULT_WAKE_TIMEOUT_MS) {
  if (!frame || frame.isConnected === false || typeof frame.executeJavaScript !== 'function') return false
  try {
    return Boolean(await withTimeout(frame.executeJavaScript(WAKE_COMPOSITOR_SCRIPT, false), timeoutMs, 'wakeCompositor'))
  } catch {
    return false
  }
}

function loadImage(dataUrl, timeoutMs = DEFAULT_DECODE_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    let settled = false
    const img = new Image()
    const limit = Number(timeoutMs)
    const cleanup = () => {
      img.onload = null
      img.onerror = null
    }
    const timer = Number.isFinite(limit) && limit > 0
      ? setTimeout(() => {
          if (settled) return
          settled = true
          cleanup()
          reject(Object.assign(new Error('image decode timed out'), { timedOut: true }))
        }, limit)
      : null
    img.onload = () => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      cleanup()
      resolve(img)
    }
    img.onerror = () => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      cleanup()
      reject(new Error('image decode failed'))
    }
    img.src = dataUrl
  })
}

export function outputSize(sourceWidth, sourceHeight, maxEdge) {
  const scale = Math.min(1, maxEdge / Math.max(sourceWidth, sourceHeight))
  return {
    width: Math.max(1, Math.round(sourceWidth * scale)),
    height: Math.max(1, Math.round(sourceHeight * scale)),
    scale,
  }
}

/**
 * 保留添加批注那一刻的画面；总览图只绘制与当前新增条目处于同一场景（同页/同屏/同弹窗）的批注，
 * 避免滚屏或切页后把旧坐标错画到新画面上。
 */
export async function captureAnnotation(frame, viewport, items, settings, options = {}) {
  const { detail, overview } = captureOptions(settings)
  const item = items[items.length - 1]
  const result = { shotDataUrl: '', overviewDataUrl: '' }
  if (!viewport || !item || (!detail && !overview)) return result

  let failureReason = ''
  const reportFailure = (reason) => {
    if (!failureReason && reason) {
      failureReason = reason
      if (typeof options.onCaptureFailure === 'function') {
        try {
          options.onCaptureFailure(reason)
        } catch {}
      }
    }
  }

  let captured = null
  if (options.prefetchedCapture) {
    try {
      const candidate = await options.prefetchedCapture
      if (candidate?.dataUrl) captured = candidate
    } catch {
      // 预抓图失效时透明回退为即时抓图
    }
  }
  if (!captured?.dataUrl) {
    captured = await captureWebviewViewport(frame, {
      viewport,
      timeoutMs: options.captureTimeoutMs,
      maxAttempts: options.maxAttempts,
      wakeAfterMs: options.wakeAfterMs,
      onFailure: (reason) => reportFailure(reason),
    })
  }
  if (!captured?.dataUrl) return result
  if (typeof options.onRawCaptured === 'function') {
    try {
      options.onRawCaptured(captured.dataUrl)
    } catch {}
  }

  // 整屏底图只解码一次，复用于局部裁剪和总览合成，减半解码开销
  let preloadedImage = null
  try {
    preloadedImage = await loadImage(captured.dataUrl, options.decodeTimeoutMs)
  } catch (error) {
    reportFailure(error?.timedOut ? 'decode_timeout' : 'decode_failed')
    return result
  }

  if (overview) {
    const activeSceneKey = item.sceneKey || ''
    const sameSceneItems = activeSceneKey
      ? items.filter((entry) => !entry.sceneKey || entry.sceneKey === activeSceneKey)
      : items
    result.overviewDataUrl = await renderAnnotatedOverview(captured.dataUrl, viewport, sameSceneItems, {
      ...overview,
      decodeTimeoutMs: options.decodeTimeoutMs,
      preloadedImage,
    })
  }
  const skipDetail = Boolean(
    detail &&
    result.overviewDataUrl &&
    shouldSkipRedundantDetail(viewport, item.rect),
  )
  if (skipDetail) {
    if (typeof options.onDetailSkipped === 'function') {
      try {
        options.onDetailSkipped('covered_by_overview')
      } catch {}
    }
  } else if (detail) {
    result.shotDataUrl = await cropTargetFromViewport(captured.dataUrl, viewport, item.rect, {
      ...detail,
      kind: item.kind,
      padding: item.kind === 'region' ? 22 : 36,
      decodeTimeoutMs: options.decodeTimeoutMs,
      preloadedImage,
    })
  }
  if ((detail && !skipDetail && !result.shotDataUrl) || (overview && !result.overviewDataUrl)) {
    reportFailure('render_failed')
  }
  return result
}

export async function captureWebviewViewport(frame, options = {}) {
  const onFailure = typeof options.onFailure === 'function' ? options.onFailure : null
  // webview 已脱离 DOM 时不再调用 capturePage，避免 Electron guest IPC 挂起。
  if (!frame || frame.isConnected === false) {
    onFailure?.('detached')
    return null
  }
  if (typeof frame.capturePage !== 'function') {
    onFailure?.('no_capture_api')
    return null
  }
  const timeoutMs = options.timeoutMs ?? DEFAULT_CAPTURE_TIMEOUT_MS
  const maxAttempts = Number.isInteger(options.maxAttempts) && options.maxAttempts >= 1 ? options.maxAttempts : 2
  const wakeAfterMs = options.wakeAfterMs ?? DEFAULT_WAKE_AFTER_MS
  const viewport = options.viewport || null
  let lastReason = 'capture_error'
  let lastError = null

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    if (frame.isConnected === false) {
      lastReason = 'detached'
      break
    }
    if (attempt > 1) {
      await wakeWebviewCompositor(frame)
      if (frame.isConnected === false) {
        lastReason = 'detached'
        break
      }
    }
    let wakeTimer = null
    if (typeof frame.executeJavaScript === 'function' && wakeAfterMs > 0 && wakeAfterMs < timeoutMs) {
      wakeTimer = setTimeout(() => {
        void wakeWebviewCompositor(frame)
      }, wakeAfterMs)
    }
    try {
      const explicitRect = attempt > 1 && lastReason === 'empty_frame' && viewport?.width > 0 && viewport?.height > 0
        ? { x: 0, y: 0, width: Math.max(1, Math.round(viewport.width)), height: Math.max(1, Math.round(viewport.height)) }
        : undefined
      const nativeImg = await withTimeout(
        Promise.resolve().then(() => (explicitRect ? frame.capturePage(explicitRect) : frame.capturePage())),
        timeoutMs,
        'capturePage',
      )
      if (!nativeImg || (typeof nativeImg.isEmpty === 'function' && nativeImg.isEmpty())) {
        lastReason = 'empty_frame'
        continue
      }
      const dataUrl = nativeImageToDataUrl(nativeImg)
      if (!dataUrl) {
        lastReason = 'encode_failed'
        continue
      }
      const size = typeof nativeImg.getSize === 'function' ? nativeImg.getSize() : null
      return {
        dataUrl,
        pixelWidth: size?.width || 0,
        pixelHeight: size?.height || 0,
      }
    } catch (error) {
      lastError = error
      lastReason = error?.timedOut ? 'timeout' : 'capture_error'
    } finally {
      if (wakeTimer) clearTimeout(wakeTimer)
    }
  }

  if (typeof console !== 'undefined' && typeof console.warn === 'function') {
    console.warn(`[dsh-browser-mark] webview capturePage failed (${lastReason}); degrading without screenshot`, lastError?.message || '')
  }
  onFailure?.(lastReason, lastError)
  return null
}

/**
 * 使用归一化比例从全屏视口截图中裁剪出目标局部图，彻底规避 macOS Retina / Windows 缩放导致的像素错位。
 */
export async function cropTargetFromViewport(viewportDataUrl, viewportSize, targetRect, options = {}) {
  if (!viewportDataUrl || !viewportSize || !targetRect) return ''
  const vw = Math.max(1, Number(viewportSize.width) || 1)
  const vh = Math.max(1, Number(viewportSize.height) || 1)
  const pad = Number.isFinite(Number(options.padding)) ? Number(options.padding) : 32
  const highlight = options.highlight !== false
  const isRegion = options.kind === 'region'

  try {
    const img = options.preloadedImage || await loadImage(viewportDataUrl, options.decodeTimeoutMs)
    const sx = img.naturalWidth / vw
    const sy = img.naturalHeight / vh

    const cropX = Math.max(0, targetRect.x - pad)
    const cropY = Math.max(0, targetRect.y - pad)
    const cropR = Math.min(vw, targetRect.x + targetRect.width + pad)
    const cropB = Math.min(vh, targetRect.y + targetRect.height + pad)
    const cropW = Math.max(8, cropR - cropX)
    const cropH = Math.max(8, cropB - cropY)

    const srcX = Math.max(0, Math.floor(cropX * sx))
    const srcY = Math.max(0, Math.floor(cropY * sy))
    const srcW = Math.max(1, Math.min(img.naturalWidth - srcX, Math.ceil(cropW * sx)))
    const srcH = Math.max(1, Math.min(img.naturalHeight - srcY, Math.ceil(cropH * sy)))

    const { width: outW, height: outH, scale: downscale } = outputSize(srcW, srcH, options.maxEdge || 1200)

    const canvas = document.createElement('canvas')
    canvas.width = outW
    canvas.height = outH
    const ctx = canvas.getContext('2d')
    if (!ctx) return ''

    ctx.drawImage(img, srcX, srcY, srcW, srcH, 0, 0, outW, outH)

    if (highlight) {
      const rx = ((targetRect.x - cropX) * sx) * downscale
      const ry = ((targetRect.y - cropY) * sy) * downscale
      const rw = (targetRect.width * sx) * downscale
      const rh = (targetRect.height * sy) * downscale
      const lineW = Math.max(2, Math.round(2 * Math.min(sx, sy) * downscale))

      ctx.save()
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.92)'
      ctx.lineWidth = lineW + 2
      ctx.strokeRect(rx, ry, rw, rh)

      ctx.strokeStyle = isRegion ? '#10b981' : '#2f6fed'
      ctx.lineWidth = lineW
      if (isRegion) ctx.setLineDash([lineW * 3, lineW * 2])
      ctx.strokeRect(rx, ry, rw, rh)
      ctx.restore()
    }

    return encodeCanvas(canvas, options.jpegQuality ?? 0.88)
  } catch {
    return ''
  }
}

/**
 * 将同一视口内的批注框与编号角标绘制到总览视口截图上，自动跳过已滚出当前可视区的条目。
 */
export async function renderAnnotatedOverview(viewportDataUrl, viewportSize, items, options = {}) {
  if (!viewportDataUrl || !viewportSize) return ''
  const vw = Math.max(1, Number(viewportSize.width) || 1)
  const vh = Math.max(1, Number(viewportSize.height) || 1)

  try {
    const img = options.preloadedImage || await loadImage(viewportDataUrl, options.decodeTimeoutMs)
    const { width: outW, height: outH } = outputSize(img.naturalWidth, img.naturalHeight, options.maxEdge || 1440)
    const sx = outW / vw
    const sy = outH / vh

    const canvas = document.createElement('canvas')
    canvas.width = outW
    canvas.height = outH
    const ctx = canvas.getContext('2d')
    if (!ctx) return ''

    ctx.drawImage(img, 0, 0, outW, outH)

    for (const item of items || []) {
      if (!item?.rect) continue
      // 跳过完全滚出当前可视区的框，避免编号角标被夹紧贴边造成误导
      if (
        item.rect.x + item.rect.width <= 0 ||
        item.rect.y + item.rect.height <= 0 ||
        item.rect.x >= vw ||
        item.rect.y >= vh
      ) {
        continue
      }
      const rx = item.rect.x * sx
      const ry = item.rect.y * sy
      const rw = Math.max(2, item.rect.width * sx)
      const rh = Math.max(2, item.rect.height * sy)
      const isRegion = item.kind === 'region'
      const accent = isRegion ? '#10b981' : '#2f6fed'
      const lineW = Math.max(2, Math.round(2 * Math.min(sx, sy)))

      ctx.save()
      ctx.fillStyle = isRegion ? 'rgba(16, 185, 129, 0.08)' : 'rgba(47, 111, 237, 0.08)'
      ctx.fillRect(rx, ry, rw, rh)

      ctx.strokeStyle = 'rgba(255, 255, 255, 0.9)'
      ctx.lineWidth = lineW + 2
      ctx.strokeRect(rx, ry, rw, rh)

      ctx.strokeStyle = accent
      ctx.lineWidth = lineW
      if (isRegion) ctx.setLineDash([lineW * 3, lineW * 2])
      ctx.strokeRect(rx, ry, rw, rh)
      ctx.restore()

      // 绘制编号角标
      const radius = Math.max(10, Math.round(11 * Math.min(sx, sy)))
      const cx = Math.max(radius + 2, Math.min(outW - radius - 2, rx + radius * 0.4))
      const cy = Math.max(radius + 2, Math.min(outH - radius - 2, ry - radius * 0.35))

      ctx.save()
      ctx.beginPath()
      ctx.arc(cx, cy, radius + 1.5, 0, Math.PI * 2)
      ctx.fillStyle = '#ffffff'
      ctx.fill()

      ctx.beginPath()
      ctx.arc(cx, cy, radius, 0, Math.PI * 2)
      ctx.fillStyle = accent
      ctx.fill()

      ctx.fillStyle = '#ffffff'
      ctx.font = `700 ${Math.round(radius * 1.15)}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.fillText(String(item.index || ''), cx, cy + 0.5)
      ctx.restore()
    }

    return encodeCanvas(canvas, options.jpegQuality ?? 0.86)
  } catch {
    return ''
  }
}
