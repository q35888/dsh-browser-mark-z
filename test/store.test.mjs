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

test('store preserves multi-scene overviews, per-item URLs, auto-cleans replaced shots, and persists pending across restart', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'dsh-browser-mark-persist-'))
  try {
    const store1 = createMarkStore({ dataDir: dir })

    // 场景 1（页面 A，scrollY=0）
    const first = await store1.savePending('sess-p', {
      pageUrl: 'http://127.0.0.1:5173/page-a',
      pageTitle: '页面 A',
      viewport: { width: 800, height: 600 },
      overviewDataUrl: TINY_PNG_DATA_URL,
      overviewSceneKey: 'page-a#0',
      items: [
        {
          id: 'i1',
          kind: 'element',
          comment: '页面 A 顶部标题',
          pageUrl: 'http://127.0.0.1:5173/page-a',
          pageTitle: '页面 A',
          scrollY: 0,
          sceneKey: 'page-a#0',
          rect: { x: 10, y: 10, width: 100, height: 30 },
          shotDataUrl: TINY_PNG_DATA_URL,
        },
      ],
    })
    assert.equal(first.overviewShots.length, 1)

    // 场景 2（页面 B，scrollY=500）——应同时保留两个场景的总览图与各自页面 URL
    const second = await store1.savePending('sess-p', {
      pageUrl: 'http://127.0.0.1:5173/page-b',
      pageTitle: '页面 B',
      viewport: { width: 800, height: 600 },
      overviewDataUrl: TINY_PNG_DATA_URL,
      overviewSceneKey: 'page-b#500',
      items: [
        first.items[0],
        {
          id: 'i2',
          kind: 'element',
          comment: '页面 B 底部按钮',
          pageUrl: 'http://127.0.0.1:5173/page-b',
          pageTitle: '页面 B',
          scrollY: 500,
          sceneKey: 'page-b#500',
          rect: { x: 20, y: 400, width: 120, height: 40 },
          shotDataUrl: TINY_PNG_DATA_URL,
        },
      ],
    })
    assert.equal(second.overviewShots.length, 2)
    assert.equal(second.items[0].pageUrl, 'http://127.0.0.1:5173/page-a')
    assert.equal(second.items[1].pageUrl, 'http://127.0.0.1:5173/page-b')

    await store1.flushPersist()

    // 模拟宿主重启：新建 store 实例，应自动恢复待发草稿与两张场景总览
    const store2 = createMarkStore({ dataDir: dir })
    const restored = store2.getPending('sess-p')
    assert.ok(restored)
    assert.equal(restored.items.length, 2)
    assert.equal(restored.overviewShots.length, 2)
    assert.equal(restored.items[0].pageUrl, 'http://127.0.0.1:5173/page-a')
    assert.equal(restored.items[1].pageUrl, 'http://127.0.0.1:5173/page-b')

    // 删除场景 2 的条目，场景 1 的总览应保持有效，且已删条目的临时截图自动清理
    const afterRemove = store2.removeItem('sess-p', 'i2')
    assert.equal(afterRemove.items.length, 1)
    assert.equal(afterRemove.overviewShots.length, 1)
    assert.equal(afterRemove.overviewShots[0].sceneKey, 'page-a#0')
    const stats = await store2.getStorageStats()
    assert.equal(stats.orphanFiles, 0)
    assert.equal(stats.shotFiles, 2)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
