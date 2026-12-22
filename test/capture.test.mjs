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
