import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const COMPONENT = path.join(ROOT, 'src/client/components/MarkSettings.jsx')
const STYLES = path.join(ROOT, 'src/client/styles/settings.css')
const LOCALE = path.join(ROOT, 'src/client/core/settingsLocale.js')

const { settingsDefaults, settingsLocale, settingsOptions } = await import(LOCALE)

test('settings dictionaries are bilingual, complete, and settings-scoped', () => {
  assert.deepEqual(Object.keys(settingsLocale), ['zh', 'en'])
  assert.equal(settingsLocale.zh.title, '页面批注')
  assert.equal(settingsLocale.en.title, 'Page annotations')

  const zhKeys = Object.keys(settingsLocale.zh).sort()
  assert.deepEqual(Object.keys(settingsLocale.en).sort(), zhKeys)
  assert.deepEqual(zhKeys.filter((key) => !key.startsWith('settings.')), ['title'])
  for (const language of ['zh', 'en']) {
    for (const [key, copy] of Object.entries(settingsLocale[language])) {
      assert.equal(typeof copy, 'string', `${language}.${key} must be a string`)
      assert.ok(copy.trim().length > 0, `${language}.${key} must not be empty`)
    }
  }
})

test('Chinese labels and pixel limits match the settings contract', () => {
  const zh = settingsLocale.zh
  assert.deepEqual(settingsOptions.quality.map(({ id }) => id), ['compact', 'balanced', 'high'])
  assert.deepEqual(settingsOptions.quality.map(({ limits }) => limits), [
    { detail: 800, overview: 960, jpeg: 74 },
    { detail: 1200, overview: 1440, jpeg: 88 },
    { detail: 1920, overview: 2160, jpeg: 95 },
  ])
  assert.deepEqual(settingsOptions.quality.map(({ labelKey }) => zh[labelKey]), ['省流', '均衡', '高清'])
  assert.deepEqual(
    settingsOptions.quality.map(({ limitsKey, limits }) =>
      zh[limitsKey].replace('{detail}', String(limits.detail)).replace('{overview}', String(limits.overview)),
    ),
    [
      '局部长边上限 800 像素，总览 960 像素。仅影响新截图。',
      '局部长边上限 1200 像素，总览 1440 像素。仅影响新截图。',
      '局部长边上限 1920 像素，总览 2160 像素。仅影响新截图。',
    ],
  )
  assert.ok(settingsOptions.quality.every(({ limitsKey }) => zh[limitsKey] ===
    '局部长边上限 {detail} 像素，总览 {overview} 像素。仅影响新截图。'))
  assert.equal(zh['settings.quality.pixels'], '{detail} / {overview} px')
  assert.match(zh['settings.quality.unused'], /画质/)
  assert.match(zh['settings.scope.hint'], /已存图片.*不会补拍/)
  assert.match(settingsLocale.en['settings.scope.hint'], /saved images.*recaptured/)

  assert.deepEqual(settingsOptions.scope.map(({ id }) => id), ['both', 'detail', 'overview', 'none'])
  assert.deepEqual(settingsOptions.scope.map(({ labelKey }) => zh[labelKey]), ['总览与局部', '仅局部', '仅总览', '不附图'])
  assert.deepEqual(settingsOptions.maxImages.map(({ id }) => id), [2, 5, 8, 12])
  assert.deepEqual(settingsOptions.contextDetail.map(({ id }) => id), ['minimal', 'standard', 'full'])
  assert.deepEqual(settingsOptions.chatCardExpand.map(({ id }) => id), ['auto', 'always', 'collapsed'])
  assert.deepEqual(settingsOptions.afterAdd.map(({ id }) => id), ['stay', 'browse'])
  assert.deepEqual(settingsOptions.dockDefault.map(({ id }) => id), ['expanded', 'collapsed'])
  assert.equal(settingsDefaults.quality, 'balanced')
  assert.equal(settingsDefaults.scope, 'both')
  assert.equal(settingsDefaults.maxImages, 5)
  assert.equal(settingsDefaults.autoAttach, true)
  assert.equal(settingsDefaults.highlightShot, true)
  assert.equal(settingsDefaults.contextDetail, 'standard')
  assert.equal(settingsDefaults.chatCardExpand, 'auto')
  assert.equal(settingsDefaults.showPinsAfterAdd, false)
  assert.equal(settingsDefaults.dockDefault, 'expanded')
  assert.equal(settingsDefaults.regionIncludeDom, true)
  assert.equal(settingsDefaults.afterAdd, 'stay')
  assert.deepEqual(Object.keys(settingsOptions), [
    'quality', 'scope', 'maxImages', 'contextDetail', 'chatCardExpand', 'afterAdd', 'dockDefault',
  ])

  const allOptions = Object.values(settingsOptions).flat()
  for (const option of allOptions) {
    for (const language of ['zh', 'en']) {
      assert.ok(Object.hasOwn(settingsLocale[language], option.labelKey), `${language}.${option.labelKey}`)
      if (option.limitsKey) assert.ok(Object.hasOwn(settingsLocale[language], option.limitsKey))
      if (option.descKey) assert.ok(Object.hasOwn(settingsLocale[language], option.descKey))
    }
  }
})

test('component and styles resolve without the client build, API, or runtime mocks', async () => {
  const source = await readFile(COMPONENT, 'utf8')
  assert.match(source, /export function MarkSettings\(/)
  assert.match(source, /export function MarkSettingsIcon\(/)
  assert.doesNotMatch(source, /from\s+['"][^'"]+\.css['"]/)
  assert.doesNotMatch(source, /from\s+['"](?:#client\/|\.\.\/core\/api|.*\/api(?:\.js)?['"])/)

  const options = await esbuild.build({
    entryPoints: ['src/client/core/settingsLocale.js'],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node',
    logLevel: 'silent',
  })
  const builtOptions = await import(`data:text/javascript;base64,${Buffer.from(options.outputFiles[0].text).toString('base64')}`)
  assert.deepEqual(builtOptions.settingsOptions, settingsOptions)
  assert.deepEqual(builtOptions.settingsDefaults, settingsDefaults)
  assert.deepEqual(builtOptions.settingsLocale, settingsLocale)

  const result = await esbuild.build({
    absWorkingDir: ROOT,
    entryPoints: ['src/client/components/MarkSettings.jsx'],
    bundle: true,
    write: false,
    metafile: true,
    format: 'esm',
    platform: 'browser',
    target: ['es2020'],
    jsx: 'transform',
    external: ['react'],
    logLevel: 'silent',
  })
  assert.equal(result.errors.length, 0)
  assert.deepEqual(Object.keys(result.metafile.inputs).sort(), [
    'src/client/components/MarkSettings.jsx',
    'src/client/core/settingsLocale.js',
  ])
  assert.equal(result.outputFiles.length, 1)
  assert.match(result.outputFiles[0].text, /MarkSettingsIcon/)

  const css = await readFile(STYLES, 'utf8')
  const transformed = await esbuild.transform(css, { loader: 'css', logLevel: 'silent' })
  assert.equal(transformed.warnings.length, 0)
  assert.ok(transformed.code.length > 0)
})

test('styles stay theme-driven, focusable, responsive, and reduced-motion aware', async () => {
  const css = await readFile(STYLES, 'utf8')
  const component = await readFile(COMPONENT, 'utf8')

  for (const token of [
    '--dsw-alias-label-primary',
    '--dsw-alias-label-secondary',
    '--dsw-alias-state-error-primary',
    '--dsw-alias-bg-layer-1',
    '--dsw-alias-border-l2',
  ]) {
    assert.ok(css.includes(`var(${token}`), `missing theme token ${token}`)
  }
  assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b/i)
  assert.doesNotMatch(css, /\brgba?\(|\bhsla?\(/i)
  assert.match(css, /\.bm-settings__input:focus-visible \+ \.bm-settings__option\s*\{[^}]*outline:/s)
  assert.match(css, /@container\b[^{]*max-width/)
  assert.match(css, /@media\s*\(prefers-reduced-motion:\s*reduce\)/)
  assert.match(css, /transition:\s*none/)
  assert.match(css, /:disabled/)
  assert.match(css, /\.bm-settings__footer\s*\{[^}]*display:/s)
  assert.match(component, /checked=\{selected\}/)
  assert.match(component, /type="radio"/)
  assert.match(component, /onChange=\{\(\) => onChange\(\{ \.\.\.fields, \[name\]: option\.id \}\)\}/)
  assert.match(component, /onClick=\{\(\) => onChange\(\{ \.\.\.settingsDefaults \}\)\}/)
  assert.match(component, /disabled=\{busy \|\| isDefault \|\| !canChange \|\| undefined\}/)
  assert.match(component, /onRetry\?\.\(\)/)
  assert.equal(component.match(/role=\{errorMessage \? 'alert' : 'status'\}/g)?.length, 2)
  assert.match(component, /aria-live=\{errorMessage \? 'assertive' : 'polite'\}/)
  assert.match(component, /\{errorMessage \|\| t\('settings\.loading'\)\}/)
  assert.match(component, /\{errorMessage \? \([\s\S]*?className="bm-settings__link"[\s\S]*?onClick=\{\(\) => onRetry\?\.\(\)\}/)
  assert.match(component, /disabled=\{busy \|\| !canRetry \|\| undefined\}/)
  assert.match(component, /aria-busy=\{busy \|\| undefined\}/)
  assert.match(component, /t\('settings\.quality\.unused'\)/)
  assert.match(component, /t\(quality\.limitsKey, quality\.limits\)/)
  assert.match(component, /t\('settings\.quality\.pixels', option\.limits\)/)
  assert.match(component, /aria-hidden="true"/)
  assert.match(component, /bm-settings__optionText/)
  assert.match(component, /--bm-segment-col/)
  assert.match(component, /--bm-segment-row/)
  assert.match(component, /role="switch"/)
  assert.match(component, /aria-checked=/)
  assert.match(css, /grid-auto-rows:\s*1fr/)
  assert.match(css, /\.bm-settings__switch:focus-visible/)
  assert.doesNotMatch(component, /localStorage|sessionStorage|fetch\(|XMLHttpRequest|require\(/)
})

test('uiLocale dictionary is bilingual and complete across zh and en', async () => {
  const { uiLocale } = await import(path.join(ROOT, 'src/client/core/uiLocale.js'))
  assert.deepEqual(Object.keys(uiLocale), ['zh', 'en'])
  const zhKeys = Object.keys(uiLocale.zh).sort()
  assert.deepEqual(Object.keys(uiLocale.en).sort(), zhKeys)
  for (const lang of ['zh', 'en']) {
    for (const [k, v] of Object.entries(uiLocale[lang])) {
      assert.equal(typeof v, 'string', `${lang}.${k}`)
      assert.ok(v.trim().length > 0, `${lang}.${k} must not be empty`)
    }
  }
})
