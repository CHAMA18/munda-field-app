import { isNativeApp } from './native'

/**
 * Device or web: one answer for the whole app.
 *
 * Every portal used to decide with its own raw width (`max-width: 899px` for
 * the field app, `800px` for the district, `780px` for the clinic), which only
 * asks how wide the window is. That misreads two real devices:
 *
 * - the installed app is a device at any window size, and
 * - a touch-only screen is held in one hand at any window size, in either
 *   orientation.
 *
 * So a device is the installed app, a window narrower than the page's own
 * breakpoint, or a touch-only screen at any width. Touch-only means a coarse
 * pointer *and* no fine one: a touch-screen laptop reports its trackpad or
 * mouse as well, and that is a desk, not a device. A desktop browser keeps the
 * desk chrome. The kind is published as `data-device` on `<html>`, and the
 * stylesheets key their device layouts off that attribute rather than their own
 * breakpoints.
 */

export type DeviceKind = 'phone' | 'web'

/** Below this width any browser window is laid out as a device. */
const PHONE_MAX_WIDTH = 899

/**
 * The desks are wider than the field app: their rail and topbar still fit in a
 * window narrower than 900px, so the district keeps its desk chrome until 800
 * and the clinic until 780. Only the field app gives up at `PHONE_MAX_WIDTH`.
 */
export const ADMIN_PHONE_MAX_WIDTH = 800
export const CLINIC_PHONE_MAX_WIDTH = 780

/**
 * `?device=device|web` answers the layout question for QA and support, and the
 * answer survives the next page in the same tab. `?device=auto` clears it.
 * The HTML shells read this same key before the first paint; the contract test
 * in tests/deviceContract.test.ts keeps the two in step.
 */
export const DEVICE_OVERRIDE_KEY = 'munda-device'

/** Set once by `initDeviceKind` to the page's own window breakpoint. */
let windowDeviceMaxWidth = PHONE_MAX_WIDTH

function deviceOverride(): DeviceKind | null {
  try {
    const asked = new URLSearchParams(window.location.search).get('device')
    if (asked === 'phone' || asked === 'web') {
      window.sessionStorage.setItem(DEVICE_OVERRIDE_KEY, asked)
      return asked
    }
    if (asked === 'auto') {
      window.sessionStorage.removeItem(DEVICE_OVERRIDE_KEY)
      return null
    }
    const saved = window.sessionStorage.getItem(DEVICE_OVERRIDE_KEY)
    return saved === 'phone' || saved === 'web' ? saved : null
  } catch {
    // Storage and location can be denied; the layout falls back to the device.
    return null
  }
}

/** A touch screen with nothing to point with: a device or a tablet. */
function touchOnly(): boolean {
  return (
    window.matchMedia('(pointer: coarse)').matches &&
    !window.matchMedia('(any-pointer: fine)').matches
  )
}

export function deviceKind(maxWidth = windowDeviceMaxWidth): DeviceKind {
  if (typeof window === 'undefined') return 'web'
  const forced = deviceOverride()
  if (forced) return forced
  if (isNativeApp()) return 'phone'
  if (window.innerWidth <= maxWidth) return 'phone'
  return touchOnly() ? 'phone' : 'web'
}

/**
 * Calls back when the kind actually changes: on resize and rotation, and when
 * the pointer itself changes — unplugging a keyboard or pairing a mouse turns a
 * tablet back into a desk without either of those events.
 */
export function watchDeviceKind(onChange: (kind: DeviceKind) => void): () => void {
  let current = deviceKind()
  const check = () => {
    const next = deviceKind()
    if (next === current) return
    current = next
    onChange(next)
  }
  const pointers = [
    window.matchMedia('(pointer: coarse)'),
    window.matchMedia('(any-pointer: fine)'),
  ]
  for (const pointer of pointers) pointer.addEventListener('change', check)
  window.addEventListener('resize', check, { passive: true })
  window.addEventListener('orientationchange', check)
  return () => {
    for (const pointer of pointers) pointer.removeEventListener('change', check)
    window.removeEventListener('resize', check)
    window.removeEventListener('orientationchange', check)
  }
}

/** Publish the kind for the stylesheets. Safe to call once per page; call it
 *  before the first render, with the page's own window breakpoint. */
export function initDeviceKind(deviceMaxWidth = PHONE_MAX_WIDTH): void {
  windowDeviceMaxWidth = deviceMaxWidth
  const apply = () => {
    document.documentElement.dataset.device = deviceKind()
  }
  apply()
  watchDeviceKind(apply)
}
