import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildBatchRectsScript,
  buildProbeAtScript,
  buildProbeRegionScript,
  buildTrackPinsScript,
  isSamePageDocument,
  normalizePageDocKey,
  probeBatchElementRects,
  probeElementAt,
  probeElementsInRect,
  trackPinLayouts,
} from '../src/client/core/webviewProbe.js'

function createMockElement({
  tag = 'div',
  id = '',
  classes = [],
  attrs = {},
  text = '',
  rect = { left: 0, top: 0, width: 100, height: 40 },
  style = {},
  parent = null,
  children = [],
  matchesFn = null,
}) {
  const el = {
    nodeType: 1,
    tagName: tag.toUpperCase(),
    id,
    isConnected: true,
    hidden: false,
    classList: classes,
    innerText: text,
    textContent: text,
    parentElement: parent,
    children,
    ownerDocument: null,
    scrollLeft: 0,
    scrollTop: 0,
    scrollWidth: rect.width,
    scrollHeight: rect.height,
    clientWidth: rect.width,
    clientHeight: rect.height,
    _attrs: { ...attrs },
    hasAttribute(name) {
      return Object.prototype.hasOwnProperty.call(this._attrs, name)
    },
    getAttribute(name) {
      return Object.prototype.hasOwnProperty.call(this._attrs, name) ? this._attrs[name] : null
    },
    getBoundingClientRect() {
      return this._rect
    },
    _rect: { ...rect, right: rect.left + rect.width, bottom: rect.top + rect.height },
    getRootNode() {
      return this.ownerDocument
    },
    matches(selector) {
      if (matchesFn) return matchesFn(selector)
      return false
    },
    querySelector() {
      return null
    },
    cloneNode() {
      return { outerHTML: `<${tag}${id ? ` id="${id}"` : ''}></${tag}>` }
    },
    _style: {
      display: 'block',
      visibility: 'visible',
      opacity: '1',
      position: 'static',
      overflowX: 'visible',
      overflowY: 'visible',
      transform: 'none',
      filter: 'none',
      perspective: 'none',
      contain: 'none',
      fontSize: '14px',
      fontWeight: '400',
      color: 'rgb(0, 0, 0)',
      backgroundColor: 'transparent',
      borderRadius: '0px',
      padding: '0px',
      zIndex: 'auto',
      ...style,
    },
  }
  return el
}

function runProbeInMockWindow(script, { elementsAtPoint, allElements = [], title = 'Modal Demo', scrollX = 0, scrollY = 0, innerWidth = 1000, innerHeight = 800 }) {
  const doc = {
    title,
    defaultView: null,
    elementsFromPoint(x, y) {
      return typeof elementsAtPoint === 'function' ? elementsAtPoint(x, y) : elementsAtPoint
    },
    querySelectorAll(sel) {
      if (sel.startsWith('#')) return allElements.filter((el) => el.id === sel.slice(1))
      if (sel.includes('dialog[open]')) return allElements.filter((el) => el.matches(sel))
      return []
    },
    querySelector(sel) {
      return this.querySelectorAll(sel)[0] || null
    },
    getElementById(id) {
      return allElements.find((el) => el.id === id) || null
    },
  }
  for (const el of allElements) el.ownerDocument = doc

  const win = {
    innerWidth,
    innerHeight,
    scrollX,
    scrollY,
    location: { href: 'http://127.0.0.1:5173/modal-test' },
    getComputedStyle(el) {
      return el._style
    },
  }
  doc.defaultView = win

  const fn = new Function('window', 'document', 'CSS', `return ${script}`)
  return fn(win, doc, { escape: (s) => s })
}

test('probe scripts are valid JavaScript expressions', () => {
  const s1 = buildProbeAtScript(120, 240, 1)
  const s2 = buildProbeRegionScript({ x: 40, y: 50, width: 200, height: 150 })
  const s3 = buildBatchRectsScript([{ id: 'p1', kind: 'element', selector: '.btn' }])

  assert.doesNotThrow(() => new Function(`return ${s1}`))
  assert.doesNotThrow(() => new Function(`return ${s2}`))
  assert.doesNotThrow(() => new Function(`return ${s3}`))
})

test('probeElementAt skips fullscreen blurred backdrop and identifies dialog modal button', () => {
  const backdrop = createMockElement({
    tag: 'div',
    classes: ['modal-backdrop'],
    text: '',
    rect: { left: 0, top: 0, width: 1000, height: 800 },
    style: { position: 'fixed', zIndex: '1000' },
  })
  const dialog = createMockElement({
    tag: 'dialog',
    id: 'confirm-dialog',
    attrs: { open: '', 'aria-label': '删除确认弹窗' },
    rect: { left: 300, top: 220, width: 400, height: 240 },
    matchesFn: (sel) => sel.includes('dialog[open]'),
  })
  const okBtn = createMockElement({
    tag: 'button',
    id: 'confirm-ok',
    text: '确认删除',
    rect: { left: 560, top: 400, width: 100, height: 36 },
    parent: dialog,
  })
  dialog.children = [okBtn]

  // 即使全屏虚化遮罩层排在 elementsFromPoint 最前面，探针也应跳过它并命中弹窗按钮
  const result = runProbeInMockWindow(buildProbeAtScript(600, 415, 0), {
    elementsAtPoint: [backdrop, okBtn, dialog],
    allElements: [backdrop, dialog, okBtn],
  })

  assert.ok(result)
  assert.equal(result.tag, 'button')
  assert.equal(result.selector, '#confirm-ok')
  assert.equal(result.text, '确认删除')
  assert.equal(result.inModal, true)
  assert.equal(result.modalLabel, '删除确认弹窗')
  assert.equal(result.maxAncestorDepth, 1)
})

test('probeElementsInRect prioritizes modal elements inside region box', () => {
  const bgCard = createMockElement({
    tag: 'section',
    id: 'bg-card',
    text: '背景卡片',
    rect: { left: 100, top: 100, width: 300, height: 200 },
  })
  const dialog = createMockElement({
    tag: 'div',
    attrs: { role: 'dialog', 'aria-modal': 'true', 'aria-label': '编辑表单' },
    rect: { left: 260, top: 180, width: 420, height: 300 },
    matchesFn: (sel) => sel.includes('[aria-modal="true"]'),
  })
  const modalInput = createMockElement({
    tag: 'input',
    id: 'title-input',
    text: '',
    rect: { left: 300, top: 260, width: 240, height: 36 },
    parent: dialog,
  })

  const result = runProbeInMockWindow(
    buildProbeRegionScript({ x: 200, y: 150, width: 400, height: 240 }),
    {
      elementsAtPoint: (x) => (x < 280 ? [bgCard] : [modalInput, dialog]),
      allElements: [bgCard, dialog, modalInput],
    },
  )

  assert.ok(result)
  assert.equal(result.inModal, true)
  assert.equal(result.modalLabel, '编辑表单')
  assert.equal(result.includedElements[0].selector, '#title-input')
  assert.equal(result.includedElements[0].inModal, true)
})

test('hung webview executeJavaScript times out cleanly across all probe helpers', async () => {
  const hungFrame = {
    isConnected: true,
    executeJavaScript: () => new Promise(() => {}),
  }
  const results = await Promise.race([
    Promise.all([
      probeElementAt(hungFrame, 20, 30, 0, { timeoutMs: 40 }),
      probeElementsInRect(hungFrame, { x: 0, y: 0, width: 100, height: 100 }, { timeoutMs: 40 }),
      probeBatchElementRects(hungFrame, [{ id: 'p1', kind: 'element', selector: '.btn' }], { timeoutMs: 40 }),
    ]),
    new Promise((_, reject) => setTimeout(() => reject(new Error('probe hung')), 500)),
  ])
  assert.deepEqual(results, [null, null, null])
})

test('probeElementAt converts host and guest coordinates accurately when webview is zoomed', async () => {
  let receivedGuestPoint = null
  const mockFrame = {
    isConnected: true,
    getZoomFactor: () => 0.8,
    getBoundingClientRect: () => ({ width: 800, height: 600 }),
    executeJavaScript: async (script) => {
      if (script.includes('window.__dshBrowserMarkProbeV4')) {
        const m = /probeAt\((\d+),\s*(\d+),\s*(\d+)\)/.exec(script)
        if (m) {
          receivedGuestPoint = { x: Number(m[1]), y: Number(m[2]), depth: Number(m[3]) }
          return {
            ok: true,
            value: {
              tag: 'button',
              selector: '#zoom-btn',
              rect: { x: 100, y: 200, width: 100, height: 50 },
              viewport: { width: 1000, height: 750 },
              scrollX: 0,
              scrollY: 120,
            },
          }
        }
      }
      return { ok: false }
    },
  }

  const res = await probeElementAt(mockFrame, 80, 160, 1)
  assert.deepEqual(receivedGuestPoint, { x: 100, y: 200, depth: 1 })
  assert.deepEqual(res.rect, { x: 80, y: 160, width: 80, height: 40 })
  assert.equal(res.zoomFactor, 0.8)
})

test('probeElementsInRect scans full grid even when top rows have >10 small elements', () => {
  const topIcons = Array.from({ length: 12 }, (_, idx) =>
    createMockElement({
      tag: 'span',
      id: `icon-${idx}`,
      text: '',
      rect: { left: idx * 30, top: 10, width: 16, height: 16 },
    }),
  )
  const bottomDialog = createMockElement({
    tag: 'dialog',
    id: 'lower-dialog',
    attrs: { open: '', 'aria-label': '下半区弹窗' },
    rect: { left: 40, top: 200, width: 320, height: 160 },
    matchesFn: (sel) => sel.includes('dialog[open]'),
  })
  const bottomBtn = createMockElement({
    tag: 'button',
    id: 'lower-submit',
    text: '立即提交',
    rect: { left: 100, top: 280, width: 120, height: 36 },
    parent: bottomDialog,
  })
  bottomDialog.children = [bottomBtn]

  let iconIdx = 0
  const result = runProbeInMockWindow(
    buildProbeRegionScript({ x: 0, y: 0, width: 400, height: 360 }),
    {
      elementsAtPoint: (_x, y) => {
        if (y < 180) {
          const el = topIcons[iconIdx % topIcons.length]
          iconIdx += 1
          return [el]
        }
        return [bottomBtn, bottomDialog]
      },
      allElements: [...topIcons, bottomDialog, bottomBtn],
    },
  )

  assert.ok(result)
  assert.equal(result.inModal, true)
  assert.equal(result.includedElements[0].selector, '#lower-submit')
})

test('trackPins keeps region boxes glued to content on scroll, hides off-screen pins, and respects modal close & internal scroll clip', () => {
  // 1) 普通页面内容元素 + 框选区域锚点
  const para = createMockElement({
    tag: 'p',
    id: 'release-p1',
    text: '多屏总览更新说明',
    rect: { left: 40, top: 120, width: 420, height: 80 },
  })
  // 2) 原生弹窗 + 弹窗内部可滚动列表
  const dialog = createMockElement({
    tag: 'dialog',
    id: 'edit-modal',
    attrs: { open: '', 'aria-label': '设置弹窗' },
    rect: { left: 200, top: 100, width: 400, height: 300 },
    style: { position: 'fixed' },
    matchesFn: (sel) => sel.includes('dialog[open]'),
  })
  const modalBody = createMockElement({
    tag: 'div',
    id: 'modal-body',
    rect: { left: 210, top: 150, width: 380, height: 200 },
    style: { overflowY: 'auto' },
    parent: dialog,
  })
  const modalRow = createMockElement({
    tag: 'div',
    id: 'modal-row-3',
    text: '弹窗内第 3 项',
    rect: { left: 220, top: 200, width: 320, height: 50 },
    parent: modalBody,
  })
  dialog.children = [modalBody]
  modalBody.children = [modalRow]

  const allElements = [para, dialog, modalBody, modalRow]

  // 框选普通页面段落：生成锚点
  const pageRegionProbe = runProbeInMockWindow(
    buildProbeRegionScript({ x: 30, y: 110, width: 440, height: 100 }),
    { elementsAtPoint: [para], allElements, scrollY: 0 },
  )
  assert.equal(pageRegionProbe.anchor.selector, '#release-p1')
  assert.equal(pageRegionProbe.anchor.offsetX, -10)
  assert.equal(pageRegionProbe.anchor.offsetY, -10)

  // 框选弹窗内条目：生成弹窗内锚点
  const modalRegionProbe = runProbeInMockWindow(
    buildProbeRegionScript({ x: 215, y: 195, width: 330, height: 60 }),
    { elementsAtPoint: [modalRow, modalBody, dialog], allElements, scrollY: 0 },
  )
  assert.equal(modalRegionProbe.anchor.inModal, true)
  assert.equal(modalRegionProbe.anchor.modalSelector, '#edit-modal')
  assert.equal(modalRegionProbe.anchor.selector, '#modal-row-3')

  const specs = [
    { id: 'r-page', kind: 'region', rect: { x: 30, y: 110, width: 440, height: 100 }, scrollX: 0, scrollY: 0, inModal: false, anchor: pageRegionProbe.anchor },
    { id: 'r-modal', kind: 'region', rect: { x: 215, y: 195, width: 330, height: 60 }, scrollX: 0, scrollY: 0, inModal: true, anchor: modalRegionProbe.anchor },
    { id: 'r-fallback', kind: 'region', rect: { x: 20, y: 60, width: 200, height: 80 }, scrollX: 0, scrollY: 0, inModal: false, anchor: null },
  ]

  // 场景 A：底层页面向下滚动 300px（段落移至 top=-180，已滚出屏幕顶部；fixed 弹窗不动）
  para._rect = { left: 40, top: -180, width: 420, height: 80, right: 460, bottom: -100 }
  const afterPageScroll = runProbeInMockWindow(buildTrackPinsScript(specs), { allElements, scrollY: 300 })
  assert.equal(afterPageScroll['r-page'].visible, false)
  assert.equal(afterPageScroll['r-page'].offscreenDir, 'top')
  assert.equal(afterPageScroll['r-fallback'].visible, false)
  assert.equal(afterPageScroll['r-fallback'].offscreenDir, 'top')
  // 弹窗里的框选纹丝不动，且裁剪区严格等于 modalBody 可视范围
  assert.equal(afterPageScroll['r-modal'].visible, true)
  assert.equal(afterPageScroll['r-modal'].offscreenDir, null)
  assert.deepEqual(afterPageScroll['r-modal'].rect, { x: 215, y: 195, width: 330, height: 60 })
  assert.deepEqual(afterPageScroll['r-modal'].clip, { x: 210, y: 150, width: 380, height: 200 })

  // 场景 B：弹窗内部滚动，把 modalRow 向上滚出 modalBody 上边界（top=80，在 modalBody.top=150 上方）
  modalRow._rect = { left: 220, top: 80, width: 320, height: 50, right: 540, bottom: 130 }
  const afterModalInnerScroll = runProbeInMockWindow(buildTrackPinsScript(specs), { allElements, scrollY: 300 })
  assert.equal(afterModalInnerScroll['r-modal'].visible, false)
  assert.equal(afterModalInnerScroll['r-modal'].offscreenDir, 'top')

  // 场景 C：弹窗内滚回中间，然后关闭弹窗（去掉 open 属性）→ 立刻隐藏
  modalRow._rect = { left: 220, top: 200, width: 320, height: 50, right: 540, bottom: 250 }
  delete dialog._attrs.open
  const afterModalClose = runProbeInMockWindow(buildTrackPinsScript(specs), { allElements, scrollY: 300 })
  assert.equal(afterModalClose['r-modal'].visible, false)
  assert.equal(afterModalClose['r-modal'].offscreenDir, null)
})

test('normalizePageDocKey and isSamePageDocument keep Discourse/SPA scroll URL changes on the same document', () => {
  assert.equal(
    normalizePageDocKey('https://linux.do/t/topic/3408989/3?u=abc#post_5'),
    'https://linux.do/t/topic/3408989',
  )
  assert.equal(
    normalizePageDocKey('https://linux.do/t/topic/3408989/4'),
    'https://linux.do/t/topic/3408989',
  )
  assert.equal(
    normalizePageDocKey('https://linux.do/t/topic/3408989'),
    'https://linux.do/t/topic/3408989',
  )

  const itemB = { id: 'b', docId: 'doc-1', pageUrl: 'https://linux.do/t/topic/3408989/3' }
  // 滚到 4 楼时仍属于同一文档，绝不屏蔽块 B
  assert.equal(isSamePageDocument(itemB, 'doc-1', 'https://linux.do/t/topic/3408989/4'), true)
  // 重启恢复无 docId 时靠规范化键兜底匹配
  assert.equal(isSamePageDocument({ id: 'b', pageUrl: 'https://linux.do/t/topic/3408989/3' }, '', 'https://linux.do/t/topic/3408989'), true)
  // SPA 切到另一篇完全不同的帖子时正确隐藏
  assert.equal(isSamePageDocument(itemB, 'doc-1', 'https://linux.do/t/topic/9999999/1'), false)
})

test('trackPins reports virtual scroll direction when offscreen DOM is unmounted by virtual list', () => {
  const res = runProbeInMockWindow(
    buildTrackPinsScript([
      { id: 'v1', kind: 'element', selector: '#post_5', scrollX: 0, scrollY: 200, inModal: false },
      { id: 'v2', kind: 'element', selector: '#post_99', scrollX: 0, scrollY: 3200, inModal: false },
    ]),
    { allElements: [], scrollY: 1200 },
  )
  assert.equal(res.v1.visible, false)
  assert.equal(res.v1.offscreenDir, 'top')
  assert.equal(res.v2.visible, false)
  assert.equal(res.v2.offscreenDir, 'bottom')
})

test('trackPinLayouts scales tracked rect and clip accurately when webview zoom changes', async () => {
  const mockFrame = {
    isConnected: true,
    getZoomFactor: () => 0.8,
    getBoundingClientRect: () => ({ width: 800, height: 600 }),
    executeJavaScript: async (script) => {
      if (script.includes('trackPinsIfChanged')) {
        return {
          ok: true,
          value: {
            changed: true,
            rev: 5,
            viewport: { width: 1000, height: 750 },
            pins: {
              p1: {
                visible: true,
                rect: { x: 100, y: 200, width: 300, height: 100 },
                clip: { x: 0, y: 0, width: 1000, height: 750 },
              },
            },
          },
        }
      }
      return { ok: false }
    },
  }
  const tracked = await trackPinLayouts(mockFrame, [{ id: 'p1', kind: 'region', rect: { x: 100, y: 200, width: 300, height: 100 } }], { force: true })
  assert.equal(tracked.changed, true)
  assert.deepEqual(tracked.pins.p1.rect, { x: 80, y: 160, width: 240, height: 80 })
  assert.deepEqual(tracked.pins.p1.clip, { x: 0, y: 0, width: 800, height: 600 })
})
