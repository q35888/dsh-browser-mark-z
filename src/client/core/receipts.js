import { NODE_KIND, SOURCE_KIND } from '#shared/constants.js'

// 只统计本会话的待处理输入，不能凭一次 HTTP 成功把消息当作已读。
export function countQueuedMarks(inbox) {
  let total = 0
  for (const key of ['next-turn', 'next-step']) {
    for (const message of inbox?.[key] || []) {
      if (message?.source?.kind === SOURCE_KIND) total += message.source.items?.length || 0
    }
  }
  return total
}

export function hasChatReceipt(chat, messageId) {
  if (!messageId) return false
  const key = `${NODE_KIND.length}:${NODE_KIND}${messageId}`
  return chat?.nodes?.get?.(key)?.visibility === 'visible'
}

export const receiptLocale = {
  zh: {
    receiptCount: '页面批注 · {count} 条', receiptImages: '{count} 张截图', receiptNoImages: '未附图',
    receiptAdded: '已加入对话', receiptQueued: '{count} 条批注排队中', receiptSubmitted: '已提交 {count} 条批注',
    receiptError: '批注未确认：{reason}', receiptDismiss: '关闭提示', receiptOverview: '批注总览',
    receiptDetail: '局部截图 #{index}', receiptPick: '选块', receiptRegion: '框选', receiptModal: '弹窗',
    receiptEmpty: '未填写批注', receiptReview: '查看待发送批注', receiptSending: '发送中', receiptSyncing: '同步中', receiptSend: '发送',
    receiptSendAll: '发送全部批注', receiptImageUnavailable: '截图暂不可用',
  },
  en: {
    receiptCount: 'Page marks · {count}', receiptImages: 'Screenshots: {count}', receiptNoImages: 'No images attached',
    receiptAdded: 'Added to chat', receiptQueued: 'Marks queued: {count}', receiptSubmitted: 'Marks submitted: {count}',
    receiptError: 'Delivery unconfirmed: {reason}', receiptDismiss: 'Dismiss', receiptOverview: 'Annotated overview',
    receiptDetail: 'Detail #{index}', receiptPick: 'Element', receiptRegion: 'Region', receiptModal: 'Dialog',
    receiptEmpty: 'No comment', receiptReview: 'Review pending marks', receiptSending: 'Sending', receiptSyncing: 'Syncing', receiptSend: 'Send',
    receiptSendAll: 'Send all marks', receiptImageUnavailable: 'Screenshot unavailable',
  },
}
