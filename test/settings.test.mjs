import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import http from 'node:http'
import * as entryPoint from '../index.js'
import { createBrowserMarkHost } from '../src/host/plugin.js'
import { API_PREFIX } from '../src/shared/constants.js'
import { DEFAULT_SETTINGS, SETTINGS_KEYS } from '../src/shared/settings.js'

const image = 'data:image/jpeg;base64,/9j/2Q=='
const batch = { sessionId: 's', overviewDataUrl: image, items: [{id:'one', comment:'保留文字', shotDataUrl:image}] }

async function harness(t) {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'mark-settings-'))
  t.after(() => rm(dataDir, { force: true, recursive: true }))
  const entry = { id:'include:browser-mark' }
  let raw = { dataDir }
  const config = { dataDir }
  for (const key of SETTINGS_KEYS) config[key] = { get: () => raw[key] }
  const messages = []
  const agent = { id:'s', followup: msg => messages.push(msg) }
  let command, tool
  const services = {
    configEditor:{ async edit(row, change) { assert.equal(row, entry); raw = change(raw) } },
    agents:{ get: id => id === agent.id ? agent : undefined },
    tools:{ register: def => { tool = def } },
    commands:{ register: def => { command = def } },
    attachments:{ saveImage: async ({name}) => ({ attachmentId:`att-${name}`, name }) },
  }
  const host = createBrowserMarkHost({ fiber:{entry}, get: key => services[key] }, config)
  host.registerCommand()
  host.registerSettingsTool?.()
  const server = http.createServer((req,res) => void host.route.handler(req, res, { principal: {kind:req.headers['x-role'] || 'owner'} }))
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => server.close(resolve)))
  async function request(url, body, role = 'owner') {
    const res = await fetch(`http://127.0.0.1:${server.address().port}${API_PREFIX}${url}`, {
      method: body ? 'POST' : 'GET', headers:{'content-type':'application/json','x-role':role}, body:JSON.stringify(body),
    })
    return { status:res.status, ...await res.json() }
  }
  return { host, request, command, tool, messages, agent, services, raw:()=>raw, dataDir }
}

test('volatile config recovers saved choices and rejects unsupported values', () => {
  const cfg = entryPoint.Config
  assert.equal(typeof cfg, 'function')
  assert.equal(cfg({}).quality.get(), 'balanced')
  assert.equal(cfg({}).scope.get(), 'both')
  assert.equal(cfg({}).maxImages.get(), 5)
  assert.equal(cfg({}).highlightShot.get(), true)
  assert.equal(cfg({}).autoAttach.get(), true)
  assert.equal(cfg({}).contextDetail.get(), 'standard')
  assert.equal(cfg({}).chatCardExpand.get(), 'auto')
  assert.equal(cfg({}).showPinsAfterAdd.get(), false)
  assert.equal(cfg({}).dockDefault.get(), 'expanded')
  assert.equal(cfg({}).regionIncludeDom.get(), true)
  assert.equal(cfg({}).afterAdd.get(), 'stay')
  assert.equal(cfg({quality:'high',scope:'none'}).quality.get(), 'high')
  assert.equal(cfg({maxImages:12,autoAttach:false,afterAdd:'browse'}).maxImages.get(), 12)
  assert.equal(cfg({maxImages:12,autoAttach:false,afterAdd:'browse'}).autoAttach.get(), false)
  assert.throws(() => cfg({ scope:'unsafe' }))
  assert.throws(() => cfg({ maxImages: 99 }))
  assert.throws(() => cfg({ contextDetail: 'verbose' }))
})

test('settings save through the profile editor, preserve other keys and reject unauthorized or failed edits', async t => {
  const h = await harness(t)
  const next = { quality:'high', scope:'detail' }
  assert.deepEqual((await h.request('/settings')).settings, DEFAULT_SETTINGS)
  assert.equal((await h.request('/settings', next, 'guest')).status, 403)
  assert.equal((await h.request('/settings', { quality:'wrong', scope:'detail' })).status, 400)
  assert.equal((await h.request('/settings', { maxImages: 99 })).status, 400)
  assert.deepEqual((await h.request('/settings', next)).settings, { ...DEFAULT_SETTINGS, ...next })
  assert.deepEqual(
    (await h.request('/settings', { autoAttach: false, contextDetail: 'full', maxImages: 8, afterAdd: 'browse' })).settings,
    { ...DEFAULT_SETTINGS, ...next, autoAttach: false, contextDetail: 'full', maxImages: 8, afterAdd: 'browse' },
  )
  assert.equal(h.raw().dataDir, h.dataDir)
  assert.equal(entryPoint.Config(h.raw()).scope.get(), 'detail')
  assert.equal(entryPoint.Config(h.raw()).autoAttach.get(), false)
  assert.deepEqual(await h.tool.execute({action:'get'}), { quality: 'high', scope: 'detail' })
  assert.deepEqual(await h.tool.execute({action:'set_quality', quality:'compact'}), {...next, quality:'compact'})
  await assert.rejects(h.tool.execute({action:'set_quality', quality:'balanced', scope:'both'}))
  h.services.configEditor.edit = async () => { throw new Error('not saved') }
  assert.equal((await h.request('/settings', next)).ok, false)
  assert.equal((await h.request('/settings')).settings.quality, 'compact')
  assert.equal((await h.request('/settings')).settings.scope, 'detail')
})

test('a change of screenshot scope applies to existing pending batches on all three send paths', async t => {
  const h = await harness(t)
  for (const scope of ['none','overview','detail','both']) {
    for (const form of ['direct','snapshot','command']) {
      await h.request('/settings', { quality:'balanced', scope:'both' })
      const {pending} = await h.request('/pending', batch)
      assert.ok(pending.overviewShot && pending.items[0].shot)
      await h.request('/settings', { quality:'high', scope })
      let message
      if (form === 'direct') {
        const reply = await h.request('/send', {sessionId:'s', snapshotId:pending.snapshotId})
        message = h.messages.pop()
        assert.equal(reply.messageId, message.id)
      } else if (form === 'snapshot') {
        const decision = {kind:'enter',messages:[{source:{kind:'user'}}]}
        const result = await h.host.onPreStep({agent:h.agent,messages:decision.messages}, async()=>decision)
        message = result.messages.at(-1)
      } else {
        await h.command.handler({agent:h.agent, rawInput:'补充'})
        message = h.messages.pop()
      }
      const overview = ['both','overview'].includes(scope)
      const detail = ['both','detail'].includes(scope)
      assert.equal(message.source.form, form)
      assert.equal(Boolean(message.source.overviewShot), overview)
      assert.equal(Boolean(message.source.items[0].shot), detail)
      assert.match(message.content[0].text, /保留文字/)
      assert.equal(message.content[0].text.includes('总览标注截图:'), overview)
      assert.equal(message.content[0].text.includes('局部截图:'), detail)
      assert.equal(message.content.filter(b=>b.type === 'image').length, Number(overview) + Number(detail))
    }
  }
})

test('disabled images are not saved from stale clients; stale or repeated sends never consume another batch', async t => {
  const h = await harness(t)
  await h.request('/settings', {quality:'balanced',scope:'none'})
  const {pending} = await h.request('/pending', batch)
  assert.equal(pending.overviewShot, '')
  assert.equal(pending.items[0].shot, '')
  const fresh = await h.request('/pending', batch)
  assert.equal((await h.request('/send', {sessionId:'s',snapshotId:pending.snapshotId})).status, 409)
  assert.equal(h.messages.length, 0)
  const body = {sessionId:'s', snapshotId:fresh.pending.snapshotId}
  assert.equal((await h.request('/send', body)).status, 200)
  assert.equal((await h.request('/send', body)).status, 409)
  assert.equal(h.messages.length, 1)
})

test('expanded settings control autoAttach, maxImages, contextDetail, and safe storage cleanup', async t => {
  const h = await harness(t)
  const multiBatch = {
    sessionId: 's',
    overviewDataUrl: image,
    items: [
      { id: 'a', kind: 'element', comment: '第一条', tag: 'button', selector: '.a', domSnippet: '<button class="a"/>', shotDataUrl: image },
      { id: 'b', kind: 'element', comment: '第二条', tag: 'button', selector: '.b', domSnippet: '<button class="b"/>', shotDataUrl: image },
      { id: 'c', kind: 'element', comment: '第三条', tag: 'button', selector: '.c', domSnippet: '<button class="c"/>', shotDataUrl: image },
    ],
  }
  const { pending } = await h.request('/pending', multiBatch)
  // 关闭自动附带后，pre-step 不应吞掉待发批注
  await h.request('/settings', { autoAttach: false, maxImages: 2, contextDetail: 'full' })
  const decision = { kind: 'enter', messages: [{ source: { kind: 'user' } }] }
  const skipped = await h.host.onPreStep({ agent: h.agent, messages: decision.messages }, async () => decision)
  assert.equal(skipped.messages.length, 1)
  assert.ok(h.host.store.getPending('s'))

  // 手动直接发送仍然生效，且服从 maxImages=2 和 contextDetail=full
  const sent = await h.request('/send', { sessionId: 's', snapshotId: pending.snapshotId })
  assert.equal(sent.status, 200)
  assert.equal(sent.attachedImages, 2)
  const msg = h.messages.pop()
  assert.equal(msg.content.filter((b) => b.type === 'image').length, 2)
  assert.match(msg.content[0].text, /DOM 片段:/)

  // 存储统计：已写入附件库的 2 张图自动回收，剩余 2 张超上限未附带的图为闲置可清理；新建待发批次后再清理 orphan 不应删掉待发截图
  const nextPending = await h.request('/pending', batch)
  const statsBefore = (await h.request('/storage')).storage
  assert.equal(statsBefore.shotFiles, 4)
  assert.equal(statsBefore.orphanFiles, 2)
  assert.equal(statsBefore.pendingItems, 1)

  assert.equal((await h.request('/storage/clear', { mode: 'orphan' }, 'guest')).status, 403)
  assert.equal((await h.request('/storage/clear', { mode: 'invalid' })).status, 400)

  const cleanOrphan = await h.request('/storage/clear', { mode: 'orphan' })
  assert.equal(cleanOrphan.status, 200)
  assert.equal(cleanOrphan.removedFiles, 2)
  assert.equal(cleanOrphan.storage.shotFiles, 2)
  assert.equal(cleanOrphan.storage.orphanFiles, 0)
  assert.ok(await h.host.store.readShot(nextPending.pending.overviewShot))

  const cleanAll = await h.request('/storage/clear', { mode: 'all' })
  assert.equal(cleanAll.status, 200)
  assert.equal(cleanAll.removedFiles, 2)
  assert.equal(cleanAll.storage.shotFiles, 0)
  assert.equal(h.host.store.getPending('s').overviewShot, null)
})
