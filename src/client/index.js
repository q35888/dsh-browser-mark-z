import { NODE_KIND, PLUGIN_ID } from '#shared/constants.js'
import { BrowserMarkOverlay } from './components/BrowserMarkOverlay.jsx'
import { ChatAnnotationCard, createMarkChatNodeDefinition } from './components/ChatAnnotationCard.jsx'
import { ComposerDockPill } from './components/ComposerDockPill.jsx'
import { MarkSettingsIcon } from './components/MarkSettings.jsx'
import { SettingsSection, settingsStatusLocale } from './components/SettingsSection.jsx'
import { settingsLocale } from './core/settingsLocale.js'
import { receiptLocale } from './core/receipts.js'
import { uiLocale } from './core/uiLocale.js'
import cssText from './styles/mark.css'
import settingsCSS from './styles/settings.css'

export const inject = ['slots', 'locale']

const STYLE_ID = `${PLUGIN_ID}-styles`
const locale = 'browserMark'

function mountStyles() {
  if (typeof document === 'undefined') return () => {}
  let el = document.getElementById(STYLE_ID)
  if (!el) {
    el = document.createElement('style')
    el.id = STYLE_ID
    document.head.appendChild(el)
  }
  el.textContent = `${cssText}\n${settingsCSS}`
  return () => {
    const existing = document.getElementById(STYLE_ID)
    if (existing && existing.parentNode) existing.parentNode.removeChild(existing)
  }
}

export function apply(ctx) {
  ctx.effect(() => mountStyles())
  ctx.effect(() => ctx.locale.register(locale, {
    zh: { ...settingsLocale.zh, ...settingsStatusLocale.zh, ...receiptLocale.zh, ...uiLocale.zh },
    en: { ...settingsLocale.en, ...settingsStatusLocale.en, ...receiptLocale.en, ...uiLocale.en },
  }))
  const t = ctx.locale.bind(locale)
  ctx.slots.inject('settings.section', () => ctx.slots.register(
    { name: 'settings.section', id: PLUGIN_ID, label: () => t('title'), order: 70, locale },
    SettingsSection,
  ))
  ctx.slots.inject('settings.section.icon', () => ctx.slots.register(
    { name: 'settings.section.icon', id: PLUGIN_ID }, MarkSettingsIcon,
  ))

  // 侧栏浏览器宿主叠加层 + 输入框预览浮卡 + 大图预览
  ctx.slots.inject('shell.overlay', () =>
    ctx.slots.register(
      { name: 'shell.overlay', id: `${PLUGIN_ID}.overlay`, order: 24, locale },
      BrowserMarkOverlay,
    ),
  )

  // 对话输入框下方状态胶囊
  ctx.slots.inject('conversation.composer.dock', () =>
    ctx.slots.register(
      { name: 'conversation.composer.dock', id: `${PLUGIN_ID}.pill`, order: 18, locale },
      ComposerDockPill,
    ),
  )

  // 可选：在对话流中以紧凑卡片展示已发出的页面批注
  ctx.inject(['uiConversation'], (scope) => {
    const offEvent = scope.uiConversation?.events?.register?.(createMarkChatNodeDefinition())
    const offSlot = scope.slots.inject('conversation.chat.node', () =>
      scope.slots.register(
        { name: 'conversation.chat.node', key: NODE_KIND, locale },
        ChatAnnotationCard,
      ),
    )
    scope.effect(() => () => {
      try { offSlot?.() } catch {}
      try { offEvent?.() } catch {}
    })
  })
}
