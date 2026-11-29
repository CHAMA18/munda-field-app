import { useEffect, useState } from 'react'
import { useApp } from '../store'
import { isNativeApp } from '../lib/native'
import { verifyPack } from '../lib/provenance'

export function useOfflineReadiness(): { ready: boolean; label: string } {
  const worker = useApp((state) => state.worker)
  const roundDownloadedAt = useApp((state) => state.scheduleSyncedAt)
  const protocol = useApp((state) => state.protocol)
  const [shellReady, setShellReady] = useState(
    () => isNativeApp() || Boolean(navigator.serviceWorker?.controller),
  )

  useEffect(() => {
    const serviceWorker = navigator.serviceWorker
    if (isNativeApp() || !serviceWorker) return
    const update = () => setShellReady(Boolean(serviceWorker.controller))
    serviceWorker.addEventListener('controllerchange', update)
    update()
    return () => serviceWorker.removeEventListener('controllerchange', update)
  }, [])

  if (!shellReady) return { ready: false, label: 'Offline app not installed yet' }
  if (!worker || !roundDownloadedAt) return { ready: false, label: 'Round download needed' }
  if (!verifyPack(protocol).verified) return { ready: false, label: 'Guide integrity check needed' }
  return { ready: true, label: 'Offline ready' }
}
