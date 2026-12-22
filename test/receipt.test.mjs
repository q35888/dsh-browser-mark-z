import assert from 'node:assert/strict'
import test from 'node:test'
import { build } from 'esbuild'
import { createMarkUserMessage, buildSourceMeta } from '../src/host/router.js'

// 只导出聊天事件定义。摇掉 JSX 与 React，直接跑插件真正注册的匹配、折叠和排序路径。
const { outputFiles } = await build({
  stdin: { contents: `export {createMarkChatNodeDefinition} from './src/client/components/ChatAnnotationCard.jsx'`, resolveDir: process.cwd() },
  bundle: true, write: false, format: 'esm', platform: 'node',
  plugins: [{ name: 'omit-view', setup(b) {
    b.onResolve({ filter: /^react$/ }, () => ({ path: 'react', external: true, sideEffects: false }))
  } }],
})
const { createMarkChatNodeDefinition } = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`)

function appended(data, seq) {
  return { type: 'user/message', surfaceOp: 'append', seq, data }
}

function mark(form = 'direct', count = 3) {
  const items = Array.from({ length: count }, (_, i) => ({ id: `r${i}`, index: i + 1, comment: `评价 ${i + 1}` }))
  const source = buildSourceMeta({ items, snapshotId: 's1', pageTitle: '弹窗测试' }, form)
  return createMarkUserMessage({ source, content: [{ type: 'text', text: '页面批注' }, ...Array.from({ length: count + 1 }, () => ({ type: 'image' }))] })
}

function materialize(definition, event, step = 1) {
  const match = definition.match(event)
  assert.ok(match, '应生成批注节点')
  const start = { ...match, event, location: { kind: 'step', turn: { turn: 2 }, step: { step } } }
  const context = { id: match.id, key: `browser-mark:${match.id}`, start, matches: [start] }
  return definition.buildViewNode({ ...context, state: definition.start(context, start) })
}

test('direct: receipt appears after the previous exchange at the current chat tail', () => {
  const def = createMarkChatNodeDefinition()
  def.match(appended({ id: 'earlier', source: { kind: 'user' } }, 10))
  const receipt = materialize(def, appended(mark(), 80))
  const timeline = [{ kind: 'user', anchorSeq: 10 }, { kind: 'reply', anchorSeq: 70 }, receipt]
  assert.equal(timeline.sort((a, b) => a.anchorSeq - b.anchorSeq).at(-1).kind, 'browser-mark', `批注被放在序号 ${receipt.anchorSeq}，当前消息为 80`)
  assert.equal(receipt.visibility, 'visible')
  assert.equal(receipt.data.items.length, 3)
})

test('one mark is anchored to its own event even when it is the only row loaded', () => {
  const receipt = materialize(createMarkChatNodeDefinition(), appended(mark('direct', 1), 80))
  assert.equal(receipt.anchorSeq, 80)
})

test('automatic and command marks use durable identity, real image count and visible input grouping', () => {
  const def = createMarkChatNodeDefinition()
  for (const form of ['snapshot', 'direct', 'command']) {
    const event = appended(mark(form), 24)
    const receipt = materialize(def, event)
    assert.equal(receipt.id, event.data.id)
    assert.equal(receipt.data.attachedImages, 4)
    assert.equal(receipt.anchorSeq, 24)
    assert.equal(receipt.groupTree, form === 'snapshot' ? 'input' : 'exchange')
    assert.equal(materialize(def, event, 2).groupTree, 'input')
    assert.equal(def.match({ ...event, surfaceOp: 'replace' }), null)
    assert.equal(def.match({ ...event, type: 'agent/inbox/spliced' }), null)
    assert.equal(def.match(event).exclusive, true)
    const textOnly = { ...event, data: { ...event.data, content: [{type:'text', text:'批注'}] } }
    assert.equal(materialize(def, textOnly).data.attachedImages, 0)
  }
})

test('a replay interleaved with other sessions cannot move an annotation', () => {
  const def = createMarkChatNodeDefinition()
  const event = appended(mark(), 42)
  const before = materialize(def, event)
  def.match(appended({ id: 'different-chat', source: { kind: 'user' } }, 2301))
  assert.deepEqual(materialize(def, event), before)
  assert.equal(def.match(appended({ id: 'human', source: {kind:'user'} }, 43)), null)
})

test('composer counts only pending annotations, not unrelated or already claimed messages', async () => {
  const { countQueuedMarks } = await import('../src/client/core/receipts.js')
  const unrelated = { source: {kind:'user'} }
  assert.equal(countQueuedMarks(undefined), 0)
  assert.equal(countQueuedMarks({ 'next-turn': [unrelated] }), 0)
  assert.equal(countQueuedMarks({ 'next-turn': [unrelated, mark('direct', 3)], 'next-step': [mark('command', 2)] }), 5)
  assert.equal(countQueuedMarks({ 'next-turn': [], 'next-step': [] }), 0)
})
