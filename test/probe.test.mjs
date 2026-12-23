import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildBatchRectsScript,
  buildProbeAtScript,
  buildProbeRegionScript,
  probeBatchElementRects,
  probeElementAt,
  probeElementsInRect,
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
    classList: classes,
    innerText: text,
    textContent: text,
    parentElement: parent,
    children,
    ownerDocument: null,
    getAttribute(name) {
      return Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : null
    },
    getBoundingClientRect() {
      return rect
    },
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

function runProbeInMockWindow(script, { elementsAtPoint, allElements = [], title = 'Modal Demo' }) {
  const doc = {
    title,
    elementsFromPoint(x, y) {
      return typeof elementsAtPoint === 'function' ? elementsAtPoint(x, y) : elementsAtPoint
    },
    querySelectorAll(sel) {
      return allElements.filter((el) => (sel.startsWith('#') && el.id === sel.slice(1)))
    },
    getElementById(id) {
      return allElements.find((el) => el.id === id) || null
    },
  }
  for (const el of allElements) el.ownerDocument = doc

  const win = {
    innerWidth: 1000,
    innerHeight: 800,
    location: { href: 'http://127.0.0.1:5173/modal-test' },
    getComputedStyle(el) {
      return el._style
    },
  }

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
      if (script.includes('window.__dshBrowserMarkProbeV2')) {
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
