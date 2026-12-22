import assert from 'node:assert/strict'
import test from 'node:test'
import { formatBatchForAgent } from '../src/host/formatter.js'

test('formatBatchForAgent renders element picks (with modal badge) and region boxes clearly', () => {
  const text = formatBatchForAgent({
    pageUrl: 'http://127.0.0.1:8080/settings',
    pageTitle: '系统设置',
    viewport: { width: 1000, height: 800 },
    overviewShot: { fullPath: '/tmp/overview.jpg' },
    items: [
      {
        index: 1,
        kind: 'element',
        comment: '弹窗里的取消按钮与主按钮距离太近',
        tag: 'button',
        selector: 'dialog[open] .modal-cancel',
        componentName: 'ConfirmDialog',
        text: '取消',
        inModal: true,
        modalLabel: '删除确认',
        rect: { x: 400, y: 400, width: 80, height: 32 },
        styles: { fontSize: '14px' },
        shot: { fullPath: '/tmp/el-1.jpg' },
      },
      {
        index: 2,
        kind: 'region',
        comment: '把这整块区域改成两列网格',
        inModal: false,
        rect: { x: 100, y: 200, width: 500, height: 240 },
        includedElements: [
          { tag: 'div', selector: '.metric-card:nth-of-type(1)', text: '今日新增', inModal: false },
        ],
        shot: { fullPath: '/tmp/region-2.jpg' },
      },
    ],
  })

  assert.match(text, /#1 \[元素选块\] \[位于弹窗内: 删除确认\]/)
  assert.match(text, /组件线索: ConfirmDialog/)
  assert.match(text, /#2 \[框选区域\]/)
  assert.match(text, /把这整块区域改成两列网格/)
  assert.match(text, /框内命中元素:/)
  assert.match(text, /\.metric-card:nth-of-type\(1\)/)
})

test('formatBatchForAgent respects minimal, standard, and full context detail levels', () => {
  const sample = {
    pageUrl: 'http://127.0.0.1:8080/settings',
    pageTitle: '系统设置',
    viewport: { width: 1000, height: 800 },
    items: [
      {
        index: 1,
        kind: 'element',
        comment: '按钮文字偏小',
        tag: 'button',
        selector: '.save-btn',
        componentName: 'SaveButton',
        text: '保存',
        styles: { fontSize: '12px' },
        domSnippet: '<button class="save-btn">保存</button>',
        rect: { x: 10, y: 20, width: 80, height: 32 },
      },
      {
        index: 2,
        kind: 'region',
        comment: '检查对齐',
        rect: { x: 0, y: 0, width: 300, height: 120 },
        includedElements: [
          { tag: 'span', selector: '.a', text: 'A', inModal: false },
          { tag: 'span', selector: '.b', text: 'B', inModal: false },
        ],
      },
    ],
  }
  const minimal = formatBatchForAgent(sample, { detail: 'minimal' })
  assert.match(minimal, /按钮文字偏小/)
  assert.match(minimal, /\.save-btn/)
  assert.doesNotMatch(minimal, /组件线索:/)
  assert.doesNotMatch(minimal, /关键样式:/)
  assert.doesNotMatch(minimal, /DOM 片段:/)
  assert.match(minimal, /框内命中元素: 2 个/)

  const standard = formatBatchForAgent(sample, { detail: 'standard' })
  assert.match(standard, /组件线索: SaveButton/)
  assert.match(standard, /关键样式: fontSize: 12px/)
  assert.doesNotMatch(standard, /DOM 片段:/)

  const full = formatBatchForAgent(sample, { detail: 'full' })
  assert.match(full, /DOM 片段: `<button class="save-btn">保存<\/button>`/)
})
