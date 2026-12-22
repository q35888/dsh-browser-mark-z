import { DEFAULT_SETTINGS, QUALITIES, SCOPES, SETTINGS_KEYS, validateSettingsPatch } from '#shared/settings.js'

export function createSettings(ctx, config) {
  const get = () => {
    const current = {}
    for (const key of SETTINGS_KEYS) {
      const entry = config?.[key]
      const value = typeof entry?.get === 'function' ? entry.get() : entry
      current[key] = value !== undefined ? value : DEFAULT_SETTINGS[key]
    }
    return current
  }

  async function edit(patch) {
    if (!validateSettingsPatch(patch)) {
      throw Object.assign(new Error('无效的截图设置'), { status: 400 })
    }
    // 只合并本次操作涉及的字段，避免另一窗口的偏好调整覆盖新选设置。
    await ctx.get('configEditor').edit(ctx.fiber.entry, current => ({ ...current, ...patch }))
    return get()
  }

  function registerTool() {
    return ctx.get('tools')?.register({
      name: 'browser_mark_settings',
      description: '读取侧栏页面批注的截图设置，或按用户要求修改清晰度。截图范围只能由用户在设置页选择。',
      parameters: {
        type: 'object', required: ['action'], additionalProperties: false,
        properties: {
          action: { type: 'string', enum: ['get', 'set_quality'] },
          quality: { type: 'string', enum: QUALITIES },
        },
      },
      output: {
        schema: {
          type: 'object', required: ['quality', 'scope'], additionalProperties: false,
          properties: { quality: { type: 'string', enum: QUALITIES }, scope: { type: 'string', enum: SCOPES } },
        },
        render: (_args, result) => [{ type: 'text', text: JSON.stringify(result) }],
      },
      async execute(args) {
        if ('scope' in args) throw new Error('请在设置 → 页面批注中选择截图范围')
        if (args.action === 'get') {
          const { quality, scope } = get()
          return { quality, scope }
        }
        if (args.action === 'set_quality') {
          const { quality, scope } = await edit({ quality: args.quality })
          return { quality, scope }
        }
        throw new Error('无效的设置操作')
      },
    }, {})
  }

  return { get, edit, registerTool }
}
