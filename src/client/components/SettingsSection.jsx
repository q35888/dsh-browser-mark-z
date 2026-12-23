import React, { useCallback, useEffect, useRef, useState } from 'react'
import { SETTINGS_KEYS } from '#shared/settings.js'
import { clearStorageShots, fetchMarkSettings, fetchStorageStats, saveMarkSettings } from '../core/api.js'
import { formatBytes } from '../core/settingsLocale.js'
import { applyLocalSettings } from '../core/store.js'
import { MarkSettings } from './MarkSettings.jsx'

export const settingsStatusLocale = {
  zh: { loadFailed: '未能读取设置', saveFailed: '保存失败，已保留原设置', notOwner: '请在主设备上修改设置' },
  en: { loadFailed: 'Could not load settings', saveFailed: 'Not saved. Your previous settings are unchanged.', notOwner: 'Change these settings on the host device.' },
}

export function SettingsSection({ t }) {
  const [value, setValue] = useState(null)
  const [busy, setBusy] = useState(true)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState('')
  const [storage, setStorage] = useState(null)
  const [storageBusy, setStorageBusy] = useState(false)
  const [storageError, setStorageError] = useState('')
  const [storageNotice, setStorageNotice] = useState('')
  const [storageNoticeTone, setStorageNoticeTone] = useState('info')
  const mountedRef = useRef(true)
  const storageSeq = useRef(0)
  const confirmedRef = useRef(null)
  const queuedPatchRef = useRef(null)
  const savingRef = useRef(false)
  const retryPatch = useRef(null)
  const savedTimer = useRef(null)

  const refreshStorage = useCallback(async () => {
    const id = ++storageSeq.current
    setStorageBusy(true)
    setStorageError('')
    try {
      const stats = await fetchStorageStats()
      if (mountedRef.current && id === storageSeq.current) setStorage(stats)
    } catch {
      if (mountedRef.current && id === storageSeq.current) setStorageError('settings.storage.loadFailed')
    } finally {
      if (mountedRef.current && id === storageSeq.current) setStorageBusy(false)
    }
  }, [])

  const loadInitial = useCallback(async () => {
    setBusy(true)
    setError('')
    try {
      const next = await fetchMarkSettings()
      if (!mountedRef.current) return
      confirmedRef.current = next
      retryPatch.current = null
      setValue(next)
      applyLocalSettings(next, { fromInit: true })
    } catch (reason) {
      if (!mountedRef.current) return
      retryPatch.current = null
      setError(reason.status === 403 ? 'notOwner' : 'loadFailed')
    } finally {
      if (mountedRef.current) setBusy(false)
    }
  }, [])

  // 顺序消费待保存的乐观改动，连续点击多个开关时合并下发、绝不吞掉点击
  const flushSaveQueue = useCallback(async () => {
    if (savingRef.current) return
    savingRef.current = true
    setBusy(true)
    try {
      while (queuedPatchRef.current && mountedRef.current) {
        const patch = queuedPatchRef.current
        queuedPatchRef.current = null
        setError('')
        setSaved(false)
        try {
          const next = await saveMarkSettings(patch)
          if (!mountedRef.current) return
          confirmedRef.current = next
          retryPatch.current = null
          // 若队列里还有新改动，保留乐观视图等下一轮落盘后再同步
          if (!queuedPatchRef.current) {
            setValue(next)
            applyLocalSettings(next, { fromInit: false })
            setSaved(true)
            clearTimeout(savedTimer.current)
            savedTimer.current = setTimeout(() => setSaved(false), 2400)
          }
        } catch (reason) {
          if (!mountedRef.current) return
          retryPatch.current = patch
          queuedPatchRef.current = null
          if (confirmedRef.current) {
            setValue(confirmedRef.current)
            applyLocalSettings(confirmedRef.current, { fromInit: false })
          }
          setError(reason.status === 403 ? 'notOwner' : 'saveFailed')
          break
        }
      }
    } finally {
      savingRef.current = false
      if (mountedRef.current) setBusy(false)
    }
  }, [])

  useEffect(() => {
    mountedRef.current = true
    void loadInitial()
    void refreshStorage()
    return () => {
      mountedRef.current = false
      storageSeq.current++
      clearTimeout(savedTimer.current)
    }
  }, [loadInitial, refreshStorage])

  function change(next) {
    if (!value) return
    const patch = {}
    for (const key of SETTINGS_KEYS) {
      if (key in next && next[key] !== value[key]) patch[key] = next[key]
    }
    if (Object.keys(patch).length === 0) return
    const optimistic = { ...value, ...patch }
    setValue(optimistic)
    applyLocalSettings(optimistic, { fromInit: false })
    queuedPatchRef.current = { ...(queuedPatchRef.current || {}), ...patch }
    void flushSaveQueue()
  }

  function handleRetry() {
    if (retryPatch.current) {
      const patch = retryPatch.current
      if (confirmedRef.current) {
        setValue({ ...confirmedRef.current, ...patch })
      }
      queuedPatchRef.current = { ...(queuedPatchRef.current || {}), ...patch }
      void flushSaveQueue()
    } else {
      void loadInitial()
    }
  }

  async function handleClearStorage(mode) {
    if (storageBusy) return
    const id = ++storageSeq.current
    setStorageBusy(true)
    setStorageNotice('')
    setStorageNoticeTone('info')
    try {
      const res = await clearStorageShots(mode)
      if (!mountedRef.current || id !== storageSeq.current) return
      setStorageError('')
      if (res.storage) setStorage(res.storage)
      if (res.removedFiles > 0) {
        setStorageNotice(t('settings.storage.cleared', { count: res.removedFiles, size: formatBytes(res.removedBytes) }))
      } else {
        setStorageNotice(t('settings.storage.nothingToClear'))
      }
    } catch (reason) {
      if (!mountedRef.current || id !== storageSeq.current) return
      setStorageNoticeTone('error')
      setStorageNotice(reason.status === 403 ? t('settings.storage.notOwner') : t('settings.storage.clearFailed'))
    } finally {
      if (mountedRef.current && id === storageSeq.current) setStorageBusy(false)
    }
  }

  return (
    <MarkSettings
      t={t}
      value={value}
      busy={busy}
      saved={saved}
      error={error ? t(error) : ''}
      canRetrySave={error === 'saveFailed'}
      storage={storage}
      storageBusy={storageBusy}
      storageError={storageError ? t(storageError) : ''}
      storageNotice={storageNotice}
      storageNoticeTone={storageNoticeTone}
      onChange={change}
      onRetry={handleRetry}
      onRefreshStorage={() => void refreshStorage()}
      onClearStorage={(mode) => void handleClearStorage(mode)}
    />
  )
}
