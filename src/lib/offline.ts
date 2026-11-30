/**
 * One offline shell for all three surfaces.
 *
 * The production worker caches the three pages and their build assets at
 * install, before it takes control. The clinic shell opens offline, and
 * loading its queue still needs signal.
 *
 * Registration is delayed until `load` so it never competes with first paint.
 * In development it is opt-in (`VITE_E2E`), because the offline end-to-end test
 * runs against the dev server.
 */

import { isNativeApp } from './native'

export function registerOfflineShell(): void {
  // The installed app's bundle is already on the device (see src/lib/native.ts).
  // A service worker there could only serve a shell older than the binary.
  if (isNativeApp()) return
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return
  if (!(import.meta.env.PROD || import.meta.env.VITE_E2E)) return

  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('/sw.js')
      .then((registration) => {
        // A device that was offline at launch updates its shell at the first
        // sign of signal, without needing a reload.
        window.addEventListener('online', () => {
          void registration.update().catch(() => {})
        })
      })
      .catch(() => {
        // Offline shell is a progressive enhancement; the app still stores
        // records in the encrypted vault without it.
      })
  })
}
