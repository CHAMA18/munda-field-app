import { useEffect, useRef } from 'react'
import { watchDeviceKind } from '../lib/device'

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

/**
 * The device's section drawers (field and district) close the same ways: the
 * close button, Escape, or the window growing back into a desk. Only the device
 * gives them a reason to exist, so a device that is no longer a device dismisses
 * an open one.
 *
 * `onClose` is held in a ref: both callers pass a fresh arrow each render, and
 * depending on it would re-run the effect (and steal focus back to the close
 * button) on every render while the drawer is open.
 *
 * Focus is trapped inside the drawer while it is open and handed back to
 * whatever opened it, so a keyboard at the district desk is never left on a
 * control behind the scrim.
 */
export function useDrawerDismissal(open: boolean, onClose: () => void) {
  const closeRef = useRef<HTMLButtonElement>(null)
  const dialogRef = useRef<HTMLElement>(null)
  const close = useRef(onClose)
  close.current = onClose

  useEffect(() => {
    if (!open) return
    const returnTo = document.activeElement
    closeRef.current?.focus()

    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        close.current()
        return
      }
      if (event.key !== 'Tab') return
      const dialog = dialogRef.current
      if (!dialog) return
      const stops = [...dialog.querySelectorAll<HTMLElement>(FOCUSABLE)]
      if (stops.length === 0) return
      const first = stops[0]
      const last = stops[stops.length - 1]
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }

    window.addEventListener('keydown', onKey)
    const stop = watchDeviceKind((kind) => {
      if (kind === 'web') close.current()
    })
    return () => {
      window.removeEventListener('keydown', onKey)
      stop()
      if (returnTo instanceof HTMLElement && returnTo.isConnected) returnTo.focus()
    }
  }, [open])

  return { closeRef, dialogRef }
}
