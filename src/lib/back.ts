import { useEffect, useRef } from 'react'

/**
 * The Android hardware back button, as a stack of handlers.
 *
 * The installed app has no browser history to pop: a visit sheet, a referral
 * sheet and the selected tab are all React state. So back is routed to whatever
 * is on screen, most recent first:
 *
 *   referral / second-opinion sheet  →  visit sheet  →  previous tab  →  exit
 *
 * Each layer registers a handler while it is on screen and returns `true` when
 * it consumed the press. The first handler from the top of the stack that does
 * wins; when nobody does, the native side (src/lib/native.ts) exits the app,
 * which is the normal Android behaviour at the dashboard.
 */
type BackHandler = () => boolean

const stack: BackHandler[] = []

/** Register a handler; the returned function removes it again. */
export function pushBackHandler(handler: BackHandler): () => void {
  stack.push(handler)
  let removed = false
  return () => {
    if (removed) return
    removed = true
    const index = stack.lastIndexOf(handler)
    if (index >= 0) stack.splice(index, 1)
  }
}

/** Offer the press to the most recently registered handler that wants it. */
export function runBackHandler(): boolean {
  for (let index = stack.length - 1; index >= 0; index -= 1) {
    if (stack[index]()) return true
  }
  return false
}

/**
 * Register a handler for as long as `enabled` is true. The latest closure is
 * used, so a handler can read current state without re-registering (and without
 * changing where it sits in the stack).
 */
export function useBackHandler(handler: BackHandler, enabled = true): void {
  const latest = useRef(handler)
  latest.current = handler

  useEffect(() => {
    if (!enabled) return
    return pushBackHandler(() => latest.current())
  }, [enabled])
}
