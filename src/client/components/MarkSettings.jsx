import React, { useEffect, useId, useRef, useState } from 'react'
import { formatBytes, settingsDefaults, settingsOptions } from '../core/settingsLocale.js'

/**
 * 原生单选组负责方向键、焦点与读屏语义，滑块只呈现受控的选中位置（支持单行与多行网格）。
 * 不保存本地副本，父级更新 value 或保存失败时界面立即回到同一份状态。
 */
function SegmentedField({ name, label, value, fields, onChange, disabled, options, columns, describedBy }) {
  const groupId = useId()
  const radioName = `bm-settings-${groupId}-${name}`
  const activeIndex = Math.max(0, options.findIndex((option) => option.id === value))
  const rows = Math.max(1, Math.ceil(options.length / columns))
  const col = activeIndex % columns
  const row = Math.floor(activeIndex / columns)

  return (
    <fieldset className="bm-settings__group" disabled={disabled || undefined}>
      <legend className="bm-settings__label">{label}</legend>
      <div
        className="bm-settings__segments"
        data-columns={columns}
        data-rows={rows}
        style={{ '--bm-segment-cols': columns, '--bm-segment-rows': rows }}
      >
        <span
          className="bm-settings__thumb"
          aria-hidden="true"
          style={{ '--bm-segment-col': col, '--bm-segment-row': row }}
        />
        {options.map((option) => {
          const selected = option.id === value
          const inputId = `${groupId}-${String(option.id)}`
          return (
            <React.Fragment key={String(option.id)}>
              <input
                id={inputId}
                className="bm-settings__input"
                type="radio"
                name={radioName}
                value={String(option.id)}
                checked={selected}
                disabled={disabled || undefined}
                aria-describedby={describedBy}
                onChange={() => onChange({ ...fields, [name]: option.id })}
              />
              <label htmlFor={inputId} className="bm-settings__option">
                <span className="bm-settings__optionText">
                  <span className="bm-settings__optionTitle">{option.label}</span>
                  {option.meta ? <span className="bm-settings__optionMeta">{option.meta}</span> : null}
                </span>
              </label>
            </React.Fragment>
          )
        })}
      </div>
    </fieldset>
  )
}

function SwitchRow({ label, description, checked, disabled, onToggle }) {
  const labelId = useId()
  const descId = useId()
  return (
    <div className="bm-settings__switchRow" data-disabled={disabled ? 'true' : undefined}>
      <div className="bm-settings__switchInfo">
        <div id={labelId} className="bm-settings__switchTitle">{label}</div>
        {description ? <p id={descId} className="bm-settings__hint">{description}</p> : null}
      </div>
      <button
        type="button"
        role="switch"
        className="bm-settings__switch"
        aria-checked={checked ? 'true' : 'false'}
        aria-labelledby={labelId}
        aria-describedby={description ? descId : undefined}
        disabled={disabled || undefined}
        onClick={() => onToggle(!checked)}
      />
    </div>
  )
}

function SectionCard({ title, badge, children }) {
  return (
    <div className="bm-settings__section">
      <div className="bm-settings__sectionHead">
        <h2 className="bm-settings__sectionTitle">{title}</h2>
        {badge ? (
          <span className="bm-settings__badge">
            <span className="bm-settings__badgeDot" aria-hidden="true" />
            <span className="bm-settings__badgeText">{badge}</span>
          </span>
        ) : null}
      </div>
      <div className="bm-settings__card">{children}</div>
    </div>
  )
}

export function MarkSettingsIcon({ size = 16, active = false }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      focusable="false"
      stroke="currentColor"
      strokeWidth={active ? 1.9 : 1.65}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M4 8V6a2 2 0 0 1 2-2h2M16 4h2a2 2 0 0 1 2 2v2M20 16v2a2 2 0 0 1-2 2h-2M8 20H6a2 2 0 0 1-2-2v-2" />
      <path d="M8 8h8v8H8z" strokeDasharray="2 2.2" opacity={active ? 0.9 : 0.68} />
      <circle cx="16" cy="16" r="2.6" fill={active ? 'currentColor' : 'none'} />
    </svg>
  )
}

/**
 * 设置页只负责呈现和转发意图；加载、保存、重试、存储清理与持久化均由宿主负责。
 * value 为 null 表示尚未拿到配置：无错误时显示加载态，有错误时显示提示与重试。
 */
export function MarkSettings({
  t,
  value,
  busy = false,
  saved = false,
  error = '',
  canRetrySave = false,
  storage = null,
  storageBusy = false,
  storageError = '',
  storageNotice = '',
  storageNoticeTone = 'info',
  onChange,
  onRetry,
  onRefreshStorage,
  onClearStorage,
}) {
  const qualityHintId = useId()
  const scopeHintId = useId()
  const maxImagesHintId = useId()
  const contextDetailHintId = useId()
  const chatCardHintId = useId()
  const afterAddHintId = useId()
  const dockHintId = useId()
  const confirmTextId = useId()
  const [confirmClearAll, setConfirmClearAll] = useState(false)
  const clearAllBtnRef = useRef(null)
  const cancelClearRef = useRef(null)
  const restoreClearFocusRef = useRef(false)

  useEffect(() => {
    if (confirmClearAll && (!storage || storage.shotFiles === 0)) {
      setConfirmClearAll(false)
    }
  }, [confirmClearAll, storage])

  useEffect(() => {
    if (confirmClearAll) {
      cancelClearRef.current?.focus()
    } else if (restoreClearFocusRef.current) {
      restoreClearFocusRef.current = false
      clearAllBtnRef.current?.focus()
    }
  }, [confirmClearAll])

  const loading = value === null
  const current = value ? { ...settingsDefaults, ...value } : settingsDefaults
  const quality = settingsOptions.quality.find(({ id }) => id === current.quality) ?? settingsOptions.quality[1]
  const scope = settingsOptions.scope.find(({ id }) => id === current.scope) ?? settingsOptions.scope[0]
  const contextDetail = settingsOptions.contextDetail.find(({ id }) => id === current.contextDetail) ?? settingsOptions.contextDetail[1]

  const options = {
    quality: settingsOptions.quality.map((option) => ({
      ...option,
      label: t(option.labelKey),
      meta: t('settings.quality.pixels', option.limits),
    })),
    scope: settingsOptions.scope.map((option) => ({ ...option, label: t(option.labelKey) })),
    maxImages: settingsOptions.maxImages.map((option) => ({ ...option, label: t(option.labelKey, option.params) })),
    contextDetail: settingsOptions.contextDetail.map((option) => ({ ...option, label: t(option.labelKey) })),
    chatCardExpand: settingsOptions.chatCardExpand.map((option) => ({ ...option, label: t(option.labelKey) })),
    afterAdd: settingsOptions.afterAdd.map((option) => ({ ...option, label: t(option.labelKey) })),
    dockDefault: settingsOptions.dockDefault.map((option) => ({ ...option, label: t(option.labelKey) })),
  }

  const imagesOff = current.scope === 'none'
  const detailOff = current.scope === 'none' || current.scope === 'overview'
  const qualityDisabled = loading || busy || imagesOff
  const maxImagesDisabled = loading || busy || imagesOff
  const highlightDisabled = loading || busy || detailOff
  const isDefault = Object.keys(settingsDefaults).every((key) => current[key] === settingsDefaults[key])
  const errorMessage = typeof error === 'string' ? error.trim() : ''
  const storageErrorMessage = typeof storageError === 'string' ? storageError.trim() : ''
  const canRetry = typeof onRetry === 'function'
  const canChange = typeof onChange === 'function'

  const closeClearConfirm = (restoreFocus = true) => {
    restoreClearFocusRef.current = restoreFocus
    setConfirmClearAll(false)
  }

  const captureSummary = imagesOff
    ? t('settings.summary.noImages', { scope: t(scope.labelKey) })
    : t('settings.summary.withImages', {
        quality: t(quality.labelKey),
        scope: t(scope.labelKey),
        maxImages: current.maxImages,
      })

  const deliveryBadge = t(current.autoAttach ? 'settings.badge.autoAttachOn' : 'settings.badge.autoAttachOff')

  return (
    <section className="bm-settings" aria-labelledby="bm-settings-title" aria-busy={busy || undefined}>
      <header className="bm-settings__header">
        <h1 id="bm-settings-title" className="bm-settings__title">{t('title')}</h1>
        <p className="bm-settings__intro">{t('settings.intro')}</p>
      </header>

      {loading ? (
        <div className="bm-settings__notice" role={errorMessage ? 'alert' : 'status'}>
          <p className={errorMessage ? 'bm-settings__message' : 'bm-settings__hint'}>
            {errorMessage || t('settings.loading')}
          </p>
          {errorMessage ? (
            <button
              type="button"
              className="bm-settings__link"
              disabled={busy || !canRetry || undefined}
              onClick={() => onRetry?.()}
            >
              {t('settings.retry')}
            </button>
          ) : null}
        </div>
      ) : (
        <div className="bm-settings__sections">
          {/* 1. 截图与画质 */}
          <SectionCard title={t('settings.section.capture')} badge={captureSummary}>
            <div className="bm-settings__row">
              <div className="bm-settings__field">
                <SegmentedField
                  name="scope"
                  label={t('settings.scope.label')}
                  value={current.scope}
                  fields={current}
                  options={options.scope}
                  columns={2}
                  disabled={busy || !canChange}
                  describedBy={scopeHintId}
                  onChange={onChange}
                />
                <p id={scopeHintId} className="bm-settings__hint">{t('settings.scope.hint')}</p>
              </div>
            </div>

            <div className="bm-settings__row">
              <div className="bm-settings__field">
                <SegmentedField
                  name="quality"
                  label={t('settings.quality.label')}
                  value={current.quality}
                  fields={current}
                  options={options.quality}
                  columns={3}
                  disabled={qualityDisabled || !canChange}
                  describedBy={qualityHintId}
                  onChange={onChange}
                />
                <p id={qualityHintId} className="bm-settings__hint">
                  {imagesOff ? t('settings.quality.unused') : t(quality.limitsKey, quality.limits)}
                </p>
              </div>
            </div>

            <div className="bm-settings__row">
              <div className="bm-settings__field">
                <SegmentedField
                  name="maxImages"
                  label={t('settings.maxImages.label')}
                  value={current.maxImages}
                  fields={current}
                  options={options.maxImages}
                  columns={4}
                  disabled={maxImagesDisabled || !canChange}
                  describedBy={maxImagesHintId}
                  onChange={onChange}
                />
                <p id={maxImagesHintId} className="bm-settings__hint">
                  {imagesOff ? t('settings.maxImages.unused') : t('settings.maxImages.hint')}
                </p>
              </div>
            </div>

            <div className="bm-settings__row">
              <SwitchRow
                label={t('settings.highlightShot.label')}
                description={t('settings.highlightShot.desc')}
                checked={current.highlightShot}
                disabled={highlightDisabled || !canChange}
                onToggle={(nextVal) => onChange({ ...current, highlightShot: nextVal })}
              />
            </div>
          </SectionCard>

          {/* 2. 发送与上下文 */}
          <SectionCard title={t('settings.section.delivery')} badge={deliveryBadge}>
            <div className="bm-settings__row">
              <SwitchRow
                label={t('settings.autoAttach.label')}
                description={t('settings.autoAttach.desc')}
                checked={current.autoAttach}
                disabled={busy || !canChange}
                onToggle={(nextVal) => onChange({ ...current, autoAttach: nextVal })}
              />
            </div>

            <div className="bm-settings__row">
              <div className="bm-settings__field">
                <SegmentedField
                  name="contextDetail"
                  label={t('settings.contextDetail.label')}
                  value={current.contextDetail}
                  fields={current}
                  options={options.contextDetail}
                  columns={3}
                  disabled={busy || !canChange}
                  describedBy={contextDetailHintId}
                  onChange={onChange}
                />
                <p id={contextDetailHintId} className="bm-settings__hint">{t(contextDetail.descKey)}</p>
              </div>
            </div>

            <div className="bm-settings__row">
              <div className="bm-settings__field">
                <SegmentedField
                  name="chatCardExpand"
                  label={t('settings.chatCardExpand.label')}
                  value={current.chatCardExpand}
                  fields={current}
                  options={options.chatCardExpand}
                  columns={3}
                  disabled={busy || !canChange}
                  describedBy={chatCardHintId}
                  onChange={onChange}
                />
                <p id={chatCardHintId} className="bm-settings__hint">{t('settings.chatCardExpand.hint')}</p>
              </div>
            </div>
          </SectionCard>

          {/* 3. 标注交互 */}
          <SectionCard title={t('settings.section.interaction')}>
            <div className="bm-settings__row">
              <div className="bm-settings__field">
                <SegmentedField
                  name="afterAdd"
                  label={t('settings.afterAdd.label')}
                  value={current.afterAdd}
                  fields={current}
                  options={options.afterAdd}
                  columns={2}
                  disabled={busy || !canChange}
                  describedBy={afterAddHintId}
                  onChange={onChange}
                />
                <p id={afterAddHintId} className="bm-settings__hint">{t('settings.afterAdd.hint')}</p>
              </div>
            </div>

            <div className="bm-settings__row">
              <SwitchRow
                label={t('settings.showPinsAfterAdd.label')}
                description={t('settings.showPinsAfterAdd.desc')}
                checked={current.showPinsAfterAdd}
                disabled={busy || !canChange}
                onToggle={(nextVal) => onChange({ ...current, showPinsAfterAdd: nextVal })}
              />
            </div>

            <div className="bm-settings__row">
              <SwitchRow
                label={t('settings.regionIncludeDom.label')}
                description={t('settings.regionIncludeDom.desc')}
                checked={current.regionIncludeDom}
                disabled={busy || !canChange}
                onToggle={(nextVal) => onChange({ ...current, regionIncludeDom: nextVal })}
              />
            </div>

            <div className="bm-settings__row">
              <div className="bm-settings__field">
                <SegmentedField
                  name="dockDefault"
                  label={t('settings.dockDefault.label')}
                  value={current.dockDefault}
                  fields={current}
                  options={options.dockDefault}
                  columns={2}
                  disabled={busy || !canChange}
                  describedBy={dockHintId}
                  onChange={onChange}
                />
                <p id={dockHintId} className="bm-settings__hint">{t('settings.dockDefault.hint')}</p>
              </div>
            </div>
          </SectionCard>

          {/* 4. 本地缓存与存储 */}
          {storage || storageErrorMessage || typeof onClearStorage === 'function' ? (
            <SectionCard title={t('settings.section.storage')}>
              <div className="bm-settings__row">
                {storage ? (
                  <>
                    <div className="bm-settings__stats">
                      <div className="bm-settings__stat">
                        <span className="bm-settings__statLabel">{t('settings.storage.shots')}</span>
                        <strong className="bm-settings__statValue">
                          {t('settings.storage.filesUnit', { count: storage.shotFiles })}
                        </strong>
                        <span className="bm-settings__statSub">{formatBytes(storage.shotBytes)}</span>
                      </div>
                      <div className="bm-settings__stat">
                        <span className="bm-settings__statLabel">{t('settings.storage.reclaimable')}</span>
                        <strong className="bm-settings__statValue">
                          {t('settings.storage.filesUnit', { count: storage.orphanFiles })}
                        </strong>
                        <span className="bm-settings__statSub">{formatBytes(storage.orphanBytes)}</span>
                      </div>
                      <div className="bm-settings__stat">
                        <span className="bm-settings__statLabel">{t('settings.storage.pending')}</span>
                        <strong className="bm-settings__statValue">
                          {t('settings.storage.itemsUnit', { count: storage.pendingItems })}
                        </strong>
                        <span className="bm-settings__statSub">
                          {t('settings.storage.sessionsUnit', { count: storage.pendingSessions })}
                        </span>
                      </div>
                    </div>
                    {storage.shotsDir ? (
                      <div className="bm-settings__pathRow">
                        <span className="bm-settings__pathLabel">{t('settings.storage.pathLabel')}</span>
                        <code className="bm-settings__pathValue" title={storage.shotsDir}>{storage.shotsDir}</code>
                      </div>
                    ) : null}
                  </>
                ) : storageErrorMessage ? (
                  <div className="bm-settings__inlineError" role="alert">
                    <p className="bm-settings__message">{storageErrorMessage}</p>
                    {typeof onRefreshStorage === 'function' ? (
                      <button
                        type="button"
                        className="bm-settings__link"
                        disabled={storageBusy || undefined}
                        onClick={() => onRefreshStorage()}
                      >
                        {t('settings.retry')}
                      </button>
                    ) : null}
                  </div>
                ) : (
                  <p className="bm-settings__hint">{t('settings.storage.loading')}</p>
                )}

                <div className="bm-settings__storageActions">
                  <button
                    type="button"
                    className="bm-settings__link"
                    disabled={storageBusy || !storage || storage.orphanFiles === 0 || typeof onClearStorage !== 'function' || undefined}
                    onClick={() => {
                      closeClearConfirm(false)
                      onClearStorage?.('orphan')
                    }}
                  >
                    {t('settings.storage.cleanOrphan')}
                  </button>
                  {!confirmClearAll ? (
                    <button
                      ref={clearAllBtnRef}
                      type="button"
                      className="bm-settings__link bm-settings__link--danger"
                      disabled={storageBusy || !storage || storage.shotFiles === 0 || typeof onClearStorage !== 'function' || undefined}
                      onClick={() => setConfirmClearAll(true)}
                    >
                      {t('settings.storage.cleanAll')}
                    </button>
                  ) : null}
                  {typeof onRefreshStorage === 'function' ? (
                    <button
                      type="button"
                      className="bm-settings__link bm-settings__link--ghost"
                      disabled={storageBusy || undefined}
                      onClick={() => onRefreshStorage()}
                    >
                      {t('settings.storage.refresh')}
                    </button>
                  ) : null}
                </div>

                {confirmClearAll && storage && storage.shotFiles > 0 ? (
                  <div
                    className="bm-settings__confirm"
                    role="group"
                    aria-labelledby={confirmTextId}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') {
                        e.preventDefault()
                        e.stopPropagation()
                        closeClearConfirm(true)
                      }
                    }}
                  >
                    <p id={confirmTextId} className="bm-settings__confirmText">
                      {t('settings.storage.confirmAll', { count: storage.shotFiles })}
                    </p>
                    <div className="bm-settings__confirmActions">
                      <button
                        ref={cancelClearRef}
                        type="button"
                        className="bm-settings__link"
                        disabled={storageBusy || undefined}
                        onClick={() => closeClearConfirm(true)}
                      >
                        {t('settings.storage.cancel')}
                      </button>
                      <button
                        type="button"
                        className="bm-settings__link bm-settings__link--danger"
                        disabled={storageBusy || undefined}
                        onClick={() => {
                          closeClearConfirm(true)
                          onClearStorage?.('all')
                        }}
                      >
                        {t('settings.storage.confirmAction')}
                      </button>
                    </div>
                  </div>
                ) : null}

                {storageNotice ? (
                  <p
                    className={storageNoticeTone === 'error' ? 'bm-settings__message bm-settings__storageNotice' : 'bm-settings__storageNotice'}
                    role={storageNoticeTone === 'error' ? 'alert' : 'status'}
                  >
                    {storageNotice}
                  </p>
                ) : null}
                <p className="bm-settings__hint">{t('settings.storage.hint')}</p>
              </div>
            </SectionCard>
          ) : null}

          <footer className="bm-settings__footer">
            <button
              type="button"
              className="bm-settings__reset"
              disabled={busy || isDefault || !canChange || undefined}
              onClick={() => onChange({ ...settingsDefaults })}
            >
              {t('settings.reset')}
            </button>
            <div
              className="bm-settings__status"
              role={errorMessage ? 'alert' : 'status'}
              aria-live={errorMessage ? 'assertive' : 'polite'}
              aria-atomic="true"
            >
              {errorMessage ? (
                <div className="bm-settings__statusError">
                  <p className="bm-settings__message">{errorMessage}</p>
                  {canRetrySave && canRetry ? (
                    <button
                      type="button"
                      className="bm-settings__link bm-settings__link--inline"
                      disabled={busy || undefined}
                      onClick={() => onRetry?.()}
                    >
                      {t('settings.retry')}
                    </button>
                  ) : null}
                </div>
              ) : null}
              {busy && !errorMessage ? <p className="bm-settings__hint">{t('settings.saving')}</p> : null}
              {!busy && !errorMessage && saved ? <p className="bm-settings__hint">{t('settings.saved')}</p> : null}
            </div>
          </footer>
        </div>
      )}
    </section>
  )
}
