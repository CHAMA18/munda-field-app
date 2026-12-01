/**
 * The local demo device signs itself in so it opens on a round instead of a
 * sign-in page. That convenience must never fight a person who signed out.
 *
 * The rule: signing out marks the tab, the demo respects the mark, and only a
 * real sign-in clears it. The subtle part is that after signing out, Firebase
 * keeps reporting the previous user for a moment — that report is the session
 * the page opened with, not a sign-in. Counting it as one deleted the mark and
 * the demo signed the worker back in, so Sign out looked broken.
 */

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

export function signedOutOnPurpose(storage: StorageLike, key: string): boolean {
  try {
    return Boolean(storage.getItem(key))
  } catch {
    return false
  }
}

export function markSignedOut(storage: StorageLike, key: string): void {
  try {
    storage.setItem(key, '1')
  } catch {
    // Storage blocked: the demo still opens, the screen just cannot stay put.
  }
}

export function clearSignOutMark(storage: StorageLike, key: string): void {
  try {
    storage.removeItem(key)
  } catch {
    // Storage blocked: nothing to clear.
  }
}

/**
 * Whether a user report on the sign-in screen is a genuine sign-in (and so may
 * clear the mark) rather than the session the page opened with.
 */
export function countsAsSignIn(firstReport: boolean, hasUser: boolean): boolean {
  return hasUser && !firstReport
}
