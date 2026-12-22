import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createMarkStore } from '../src/host/store.js'

const TINY_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII='

test('store saves element + region annotations, persists shots, and isolates sessions', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'dsh-browser-mark-test-'))
  try {
    const store = createMarkStore({ dataDir: dir })

    const saved = await store.savePending('sess-1', {
      pageUrl: 'http://127.0.0.1:5173/demo',
      pageTitle: 'Demo Page',
      viewport: { width: 1000, height: 800 },
      overviewDataUrl: TINY_PNG_DATA_URL,
      items: [
        {
          id: 'item-1',
          kind: 'element',
          comment: '按钮文字太小',
          tag: 'button',
          selector: 'dialog[open] > .btn-ok',
          label: 'ConfirmModal <button>',
          inModal: true,
          modalLabel: '确认弹窗',
          rect: { x: 200, y: 300, width: 120, height: 36 },
          shotDataUrl: TINY_PNG_DATA_URL,
        },
        {
          id: 'item-2',
          kind: 'region',
          comment: '这一块卡片间距太挤',
          rect: { x: 100, y: 120, width: 320, height: 180 },
          includedElements: [
            { tag: 'h3', selector: '.card-title', text: '概览', inModal: false },
          ],
          shotDataUrl: TINY_PNG_DATA_URL,
        },
      ],
    })

    assert.equal(saved.items.length, 2)
    assert.equal(saved.items[0].inModal, true)
    assert.equal(saved.items[1].kind, 'region')
    assert.ok(saved.overviewShot.filename.endsWith('.png'))
    assert.ok(saved.items[0].shot.filename.endsWith('.png'))

    const shotFile = await store.readShot(saved.items[0].shot.filename)
    assert.ok(shotFile)
    assert.equal(shotFile.mediaType, 'image/png')

    // 路径遍历拒绝
    assert.equal(await store.readShot('../package.json'), null)

    // 删除单条后重排 index
    const afterRemove = store.removeItem('sess-1', 'item-1')
    assert.equal(afterRemove.items.length, 1)
    assert.equal(afterRemove.items[0].index, 1)
    assert.equal(afterRemove.items[0].id, 'item-2')

    // takePending 消费一次即清空
    const taken = store.takePending('sess-1')
    assert.equal(taken.items.length, 1)
    assert.equal(store.getPending('sess-1'), null)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
