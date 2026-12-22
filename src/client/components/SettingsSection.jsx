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
  const sequence = useRef(0)
  const storageSeq = useRef(0)
  const retryPatch = useRef(null)
  const savedTimer = useRef(null)

  const refreshStorage = useCallback(async () => {
    const id = ++storageSeq.current
    setStorageBusy(true)
    setStorageError('')
    try {
      const stats = await fetchStorageStats()
      if (id === storageSeq.current) setStorage(stats)
    } catch {
      if (id === storageSeq.current) setStorageError('settings.storage.loadFailed')
    } finally {
      if (id === storageSeq.current) setStorageBusy(false)
    }
  }, [])

  const run = useCallback(async (patch) => {
    const id = ++sequence.current
    setBusy(true)
    setError('')
    if (patch) setSaved(false)
    try {
      const next = patch ? await saveMarkSettings(patch) : await fetchMarkSettings()
      if (id !== sequence.current) return
      retryPatch.current = null
      setValue(next)
      applyLocalSettings(next, { fromInit: !patch })
      if (patch) {
        setSaved(true)
        clearTimeout(savedTimer.current)
        savedTimer.current = setTimeout(() => setSaved(false), 2400)
      }
    } catch (reason) {
      if (id !== sequence.current) return
      retryPatch.current = patch
      setError(reason.status === 403 ? 'notOwner' : patch ? 'saveFailed' : 'loadFailed')
    } finally {
      if (id === sequence.current) setBusy(false)
    }
  }, [])

  useEffect(() => {
    void run(null)
    void refreshStorage()
    return () => {
      sequence.current++
      storageSeq.current++
      clearTimeout(savedTimer.current)
    }
  }, [run, refreshStorage])

  function change(next) {
    if (busy || !value) return
    const patch = {}
    for (const key of SETTINGS_KEYS) {
      if (key in next && next[key] !== value[key]) patch[key] = next[key]
    }
    if (Object.keys(patch).length) void run(patch)
  }

  async function handleClearStorage(mode) {
    if (storageBusy) return
    const id = ++storageSeq.current
    setStorageBusy(true)
    setStorageNotice('')
    setStorageNoticeTone('info')
    try {
      const res = await clearStorageShots(mode)
      if (id !== storageSeq.current) return
      setStorageError('')
      if (res.storage) setStorage(res.storage)
      if (res.removedFiles > 0) {
        setStorageNotice(t('settings.storage.cleared', { count: res.removedFiles, size: formatBytes(res.removedBytes) }))
      } else {
        setStorageNotice(t('settings.storage.nothingToClear'))
      }
    } catch (reason) {
      if (id !== storageSeq.current) return
      setStorageNoticeTone('error')
      setStorageNotice(reason.status === 403 ? t('settings.storage.notOwner') : t('settings.storage.clearFailed'))
    } finally {
      if (id === storageSeq.current) setStorageBusy(false)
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
      onRetry={() => void run(retryPatch.current)}
      onRefreshStorage={() => void refreshStorage()}
      onClearStorage={(mode) => void handleClearStorage(mode)}
    />
  )
}
