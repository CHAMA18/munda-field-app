import { useEffect } from 'react'

/**
 * A shared desk is left unattended. The clinic and district workspaces hold
 * named household records, so they lock themselves after a stretch with no
 * pointer, key or touch input; the lock ends the Firebase session and the lock
 * screen asks for the password again.
 *
 * Ten minutes is long enough to read a referral and answer the phone, short
 * enough that a nurse walking away at the end of a shift does not leave the
 * queue open for the next person.
 */
export const DESK_LOCK_AFTER_MS = 10 * 60_000

const ACTIVITY = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart', 'focusin'] as const

export function useIdleLock(active: boolean, lock: () => void, timeoutMs = DESK_LOCK_AFTER_MS) {
  useEffect(() => {
    if (!active) return
    let timer = window.setTimeout(lock, timeoutMs)
    const reset = () => {
      window.clearTimeout(timer)
      timer = window.setTimeout(lock, timeoutMs)
    }
    for (const event of ACTIVITY) window.addEventListener(event, reset, { passive: true })
    return () => {
      window.clearTimeout(timer)
      for (const event of ACTIVITY) window.removeEventListener(event, reset)
    }
  }, [active, lock, timeoutMs])
}
