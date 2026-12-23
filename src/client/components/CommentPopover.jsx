import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createFallbackTranslator, getSubmitShortcutLabel } from '../core/uiLocale.js'
import { IconChevronDown, IconChevronUp, IconClose } from './Icons.jsx'

const POPOVER_MAX_W = 312
const DEFAULT_H = 196
const MARGIN = 12
const HANDLE_GAP = 16
const fallbackT = createFallbackTranslator('zh')

/**
 * 实测浮窗尺寸后按「下 -> 上 -> 右 -> 左 -> 底部避让」顺序停靠，确保绝不遮挡选框边角手柄。
 */
function computePopoverPos(anchorRect, viewport, measuredH, reserveBottomPx = 0) {
  const vw = Math.max(240, viewport?.width || 400)
  const vh = Math.max(220, viewport?.height || 400)
  const w = Math.min(POPOVER_MAX_W, vw - MARGIN * 2)
  const h = Math.max(140, Math.min(measuredH || DEFAULT_H, vh - MARGIN * 2))
  const usableBottom = vh - MARGIN - reserveBottomPx

  const centeredLeft = Math.max(MARGIN, Math.min(vw - w - MARGIN, anchorRect.x + anchorRect.width / 2 - w / 2))

  // 1. 选框下方（含手柄安全距离）
  const belowTop = anchorRect.y + anchorRect.height + HANDLE_GAP
  if (belowTop + h <= usableBottom) {
    return { left: Math.round(centeredLeft), top: Math.round(belowTop), width: Math.round(w) }
  }

  // 2. 选框上方
  const aboveTop = anchorRect.y - h - HANDLE_GAP
  if (aboveTop >= MARGIN) {
    return { left: Math.round(centeredLeft), top: Math.round(aboveTop), width: Math.round(w) }
  }

  // 3. 选框右侧
  const rightLeft = anchorRect.x + anchorRect.width + HANDLE_GAP
  if (rightLeft + w <= vw - MARGIN) {
    const sideTop = Math.max(MARGIN, Math.min(usableBottom - h, anchorRect.y))
    return { left: Math.round(rightLeft), top: Math.round(sideTop), width: Math.round(w) }
  }

  // 4. 选框左侧
  const leftPos = anchorRect.x - w - HANDLE_GAP
  if (leftPos >= MARGIN) {
    const sideTop = Math.max(MARGIN, Math.min(usableBottom - h, anchorRect.y))
    return { left: Math.round(leftPos), top: Math.round(sideTop), width: Math.round(w) }
  }

  // 5. 四面均放不下（如整屏大框）：贴底安全区停靠（拖拽手柄时自动半透明穿透）
  const fallbackTop = Math.max(MARGIN, usableBottom - h)
  return { left: Math.round(centeredLeft), top: Math.round(fallbackTop), width: Math.round(w) }
}

/**
 * 选块评论与框选区域评论共用的轻量浮窗（位于 DSH 宿主层，支持受控草稿、快捷键提示与实测尺寸防遮挡）。
 */
export function CommentPopover({
  t = fallbackT,
  kind = 'element',
  anchorRect,
  viewport,
  title,
  tooltip = '',
  inModal = false,
  modalLabel = '',
  ancestorDepth = 0,
  maxAncestorDepth = 0,
  onStepAncestor,
  includedElementsCount = 0,
  includeDomElements = true,
  onToggleIncludeDom,
  value,
  onChangeValue,
  onDirtyChange,
  initialComment = '',
  submitLabel,
  reserveBottomPx = 0,
  onRedraw,
  onCancel,
  onSubmit,
  dimmed = false,
}) {
  const isControlled = typeof value === 'string' && typeof onChangeValue === 'function'
  const [innerComment, setInnerComment] = useState(initialComment)
  const [busy, setBusy] = useState(false)
  const [measuredH, setMeasuredH] = useState(DEFAULT_H)
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  const popoverRef = useRef(null)
  const textareaRef = useRef(null)
  const shortcutLabel = useMemo(() => getSubmitShortcutLabel(), [])

  const comment = isControlled ? value : innerComment
  const dirty = comment.trim() !== '' && comment.trim() !== initialComment.trim()

  useEffect(() => {
    onDirtyChange?.(dirty)
    return () => onDirtyChange?.(false)
  }, [dirty, onDirtyChange])

  const updateComment = (next) => {
    setConfirmDiscard(false)
    if (isControlled) onChangeValue(next)
    else setInnerComment(next)
  }

  useEffect(() => {
    if (!isControlled) setInnerComment(initialComment)
  }, [initialComment, isControlled])

  useEffect(() => {
    const id = requestAnimationFrame(() => {
      if (textareaRef.current) {
        textareaRef.current.focus()
        const len = textareaRef.current.value.length
        textareaRef.current.setSelectionRange(len, len)
      }
    })
    return () => cancelAnimationFrame(id)
  }, [])

  useLayoutEffect(() => {
    const el = popoverRef.current
    if (!el) return undefined
    const measure = () => {
      const h = Math.ceil(el.getBoundingClientRect().height)
      if (h > 60) setMeasuredH((prev) => (Math.abs(prev - h) > 2 ? h : prev))
    }
    measure()
    if (typeof ResizeObserver !== 'function') return undefined
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const pos = useMemo(
    () => computePopoverPos(anchorRect, viewport, measuredH, reserveBottomPx),
    [anchorRect, viewport, measuredH, reserveBottomPx],
  )

  const handleConfirm = async () => {
    if (busy) return
    setBusy(true)
    try {
      await onSubmit(comment.trim())
    } catch {
      // 由上层统一提示错误，确保按钮状态能从“保存中…”可靠恢复。
    } finally {
      setBusy(false)
    }
  }

  const requestCancel = () => {
    if (busy) {
      setConfirmDiscard(false)
      onCancel()
      return
    }
    if (dirty && !confirmDiscard) {
      setConfirmDiscard(true)
      return
    }
    setConfirmDiscard(false)
    onCancel()
  }

  const handleKeyDown = (e) => {
    e.stopPropagation()
    if (e.key === 'Escape') {
      e.preventDefault()
      requestCancel()
    } else if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault()
      void handleConfirm()
    }
  }

  const resolvedSubmitLabel = submitLabel || t('ui.addMark')

  return (
    <div
      ref={popoverRef}
      className={`bm-popover${dimmed ? ' is-dimmed' : ''}`}
      style={{ left: `${pos.left}px`, top: `${pos.top}px`, width: `${pos.width}px` }}
      onMouseDown={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="bm-popover-head">
        <div className="bm-popover-meta">
          <span className={`bm-kind-tag is-${kind}`}>{t(kind === 'region' ? 'ui.region' : 'ui.pick')}</span>
          {inModal ? (
            <span className="bm-modal-tag" title={modalLabel || t('ui.inModal')}>
              {t('ui.modalBadge')}
            </span>
          ) : null}
          <span className="bm-popover-title" title={tooltip || title}>
            {title}
          </span>
        </div>
        <div className="bm-popover-tools">
          {kind === 'element' && typeof onStepAncestor === 'function' ? (
            <div className="bm-step-group" role="group" aria-label={t('ui.stepGroupAria')}>
              <button
                type="button"
                className="bm-icon-btn sm"
                title={t('ui.stepUp')}
                disabled={ancestorDepth >= maxAncestorDepth}
                onClick={() => onStepAncestor(1)}
              >
                <IconChevronUp />
              </button>
              <button
                type="button"
                className="bm-icon-btn sm"
                title={t('ui.stepDown')}
                disabled={ancestorDepth <= 0}
                onClick={() => onStepAncestor(-1)}
              >
                <IconChevronDown />
              </button>
            </div>
          ) : null}
          <button type="button" className="bm-icon-btn sm" title={t('ui.closeEsc')} onClick={requestCancel}>
            <IconClose />
          </button>
        </div>
      </div>

      <textarea
        ref={textareaRef}
        className="bm-textarea"
        rows={3}
        placeholder={t('ui.commentPlaceholder', { shortcut: shortcutLabel })}
        value={comment}
        onChange={(e) => updateComment(e.target.value)}
        onKeyDown={handleKeyDown}
      />

      {kind === 'region' ? (
        <label className="bm-check-row">
          <input
            type="checkbox"
            checked={includeDomElements}
            onChange={(e) => onToggleIncludeDom?.(e.target.checked)}
          />
          <span>
            {t('ui.includeDom')}
            {includedElementsCount > 0 ? t('ui.includeDomCount', { count: includedElementsCount }) : ''}
          </span>
        </label>
      ) : null}

      <div className="bm-popover-foot">
        <div className="bm-popover-foot-left">
          {onRedraw ? (
            <button type="button" className="bm-btn ghost sm" onClick={onRedraw} disabled={busy}>
              {t('ui.redraw')}
            </button>
          ) : null}
          {confirmDiscard ? <span className="bm-discard-tip">{t('ui.discardTip')}</span> : null}
        </div>
        <div className="bm-popover-foot-right">
          <button type="button" className="bm-btn ghost sm" onClick={requestCancel}>
            {confirmDiscard ? t('ui.confirmDiscard') : t('ui.cancel')}
          </button>
          <button type="button" className="bm-btn primary sm" onClick={() => void handleConfirm()} disabled={busy}>
            <span>{busy ? t('ui.saving') : resolvedSubmitLabel}</span>
            {!busy ? <kbd className="bm-kbd">{shortcutLabel}</kbd> : null}
          </button>
        </div>
      </div>
    </div>
  )
}
