import z from '@deepseek-ai/schemastery'
import { createBrowserMarkHost } from '#host/plugin.js'
import {
  AFTER_ADD_MODES,
  CHAT_CARD_EXPANDS,
  CONTEXT_DETAILS,
  DEFAULT_SETTINGS,
  DOCK_DEFAULTS,
  MAX_IMAGE_COUNTS,
  QUALITIES,
  SCOPES,
} from '#shared/settings.js'

export const inject = ['webServer', 'configEditor']
export const Config = z.object({
  quality: z.union(QUALITIES).default(DEFAULT_SETTINGS.quality).volatile(),
  scope: z.union(SCOPES).default(DEFAULT_SETTINGS.scope).volatile(),
  maxImages: z.union(MAX_IMAGE_COUNTS).default(DEFAULT_SETTINGS.maxImages).volatile(),
  highlightShot: z.boolean().default(DEFAULT_SETTINGS.highlightShot).volatile(),
  autoAttach: z.boolean().default(DEFAULT_SETTINGS.autoAttach).volatile(),
  contextDetail: z.union(CONTEXT_DETAILS).default(DEFAULT_SETTINGS.contextDetail).volatile(),
  chatCardExpand: z.union(CHAT_CARD_EXPANDS).default(DEFAULT_SETTINGS.chatCardExpand).volatile(),
  showPinsAfterAdd: z.boolean().default(DEFAULT_SETTINGS.showPinsAfterAdd).volatile(),
  dockDefault: z.union(DOCK_DEFAULTS).default(DEFAULT_SETTINGS.dockDefault).volatile(),
  regionIncludeDom: z.boolean().default(DEFAULT_SETTINGS.regionIncludeDom).volatile(),
  afterAdd: z.union(AFTER_ADD_MODES).default(DEFAULT_SETTINGS.afterAdd).volatile(),
  dataDir: z.string(),
})

/**
 * dsh-browser-mark 宿主入口：挂载本地鉴权 API、提示词引导、消息自动附带与 /mark-send 指令。
 */
export function apply(ctx, config) {
  const host = createBrowserMarkHost(ctx, config || {})

  ctx.effect(() => {
    const disposers = []
    disposers.push(ctx.webServer.register(host.route))
    const offSettings = host.registerSettingsTool()
    if (offSettings) disposers.push(offSettings)

    try {
      const offPrompt = host.registerSystemPrompt()
      if (offPrompt) disposers.push(offPrompt)
    } catch (error) {
      console.warn('[dsh-browser-mark] systemPrompt registration skipped:', error?.message)
    }

    try {
      const offPreStep = ctx.on('agent/pre-step', (payload, next) => host.onPreStep(payload, next))
      if (offPreStep) disposers.push(offPreStep)
    } catch (error) {
      console.warn('[dsh-browser-mark] agent/pre-step hook skipped:', error?.message)
    }

    try {
      const offCmd = host.registerCommand()
      if (offCmd) disposers.push(offCmd)
    } catch (error) {
      console.warn('[dsh-browser-mark] command registration skipped:', error?.message)
    }

    return () => {
      for (const dispose of disposers) {
        try {
          dispose()
        } catch {
          // 忽略卸载阶段的二次释放异常
        }
      }
    }
  })
}
