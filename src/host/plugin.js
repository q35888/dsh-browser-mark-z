import { API_PREFIX, PLUGIN_ID } from '#shared/constants.js'
import { buildGuidanceText } from './formatter.js'
import {
  buildBatchMessageContent,
  buildSourceMeta,
  createMarkUserMessage,
  createRouter,
} from './router.js'
import { createMarkStore } from './store.js'
import { createSettings } from './settings.js'

/**
 * 宿主侧主装配：HTTP 路由 + 系统提示词 + agent/pre-step 自动附带 + /mark-send 指令。
 */
export function createBrowserMarkHost(ctx, config = {}) {
  const settings = createSettings(ctx, config)
  const store = createMarkStore({ dataDir: config.dataDir, getScope: () => settings.get().scope })
  const handler = createRouter({ ctx, apiPrefix: API_PREFIX, store, settings })

  const route = {
    kind: 'prefix',
    path: API_PREFIX,
    auth: 'required',
    handler,
  }

  async function onPreStep({ agent, messages, signal }, next) {
    const decision = await next()
    if (!decision || decision.kind !== 'enter') return decision
    if (!Array.isArray(messages) || !messages.some((m) => m?.source?.kind === 'user')) {
      return decision
    }
    const currentSettings = settings.get()
    if (!currentSettings.autoAttach) return decision
    signal?.throwIfAborted?.()
    const sessionId = String(agent?.id || '')
    const batch = store.getPending(sessionId)
    if (!batch) return decision

    const { content } = await buildBatchMessageContent(ctx, store, batch, '', agent, {
      maxImages: currentSettings.maxImages,
      contextDetail: currentSettings.contextDetail,
    })
    signal?.throwIfAborted?.()
    const annotationMsg = createMarkUserMessage({
      source: buildSourceMeta(batch, 'snapshot'),
      content,
    })
    // 附件落盘期间可能已直接发送、改过批注或收紧截图范围。
    if (!store.isCurrent(sessionId, batch) || !store.commitPending(sessionId, batch.snapshotId)) return decision
    return {
      ...decision,
      messages: [...decision.messages, annotationMsg],
    }
  }

  function registerSystemPrompt() {
    const sp = ctx.get('systemPrompt')
    if (!sp || typeof sp.section !== 'function') return null
    return sp.section({
      name: `plugin:${PLUGIN_ID}`,
      order: -96,
      text: buildGuidanceText(),
    })
  }

  function registerCommand() {
    const commands = ctx.get('commands')
    if (!commands || typeof commands.register !== 'function') return null
    return commands.register({
      name: 'mark-send',
      description: '发送当前侧栏浏览器中待处理的页面批注（含截图与上下文）',
      input: { hint: '[补充说明]' },
      handler: async ({ agent, rawInput }) => {
        const sessionId = String(agent?.id || '')
        const batch = store.getPending(sessionId)
        if (!batch) {
          return { kind: 'error', text: '页面批注：当前没有待发送的批注。' }
        }
        const currentSettings = settings.get()
        const { content, attachedImages } = await buildBatchMessageContent(ctx, store, batch, rawInput, agent, {
          maxImages: currentSettings.maxImages,
          contextDetail: currentSettings.contextDetail,
        })
        if (!store.isCurrent(sessionId, batch)) {
          return { kind: 'error', text: '批注已发送或有变动，请核对待发送列表。' }
        }
        agent.followup(
          createMarkUserMessage({
            source: buildSourceMeta(batch, 'command'),
            content,
          }),
        )
        store.commitPending(sessionId, batch.snapshotId)
        return {
          kind: 'success',
          text: `已提交 ${batch.items.length} 条页面批注，附图 ${attachedImages} 张。`,
        }
      },
    })
  }

  return {
    route,
    store,
    onPreStep,
    registerSystemPrompt,
    registerCommand,
    registerSettingsTool: settings.registerTool,
  }
}
