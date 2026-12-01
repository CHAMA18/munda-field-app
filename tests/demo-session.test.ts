import { describe, expect, test } from 'bun:test'
import {
  clearSignOutMark,
  countsAsSignIn,
  markSignedOut,
  signedOutOnPurpose,
} from '../src/lib/demoSession'

/**
 * The demo signs itself in, so Sign out only works if the tab's choice is
 * recorded and respected. It regressed once: after signing out, Firebase kept
 * reporting the previous user, that report was counted as a sign-in, the mark
 * was deleted, and the next load signed the worker straight back in.
 */

const KEY = 'munda:signed-out'

function memoryStorage(): Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> {
  const map = new Map<string, string>()
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => void map.set(key, value),
    removeItem: (key) => void map.delete(key),
  }
}

describe('signing out of the demo device', () => {
  test('a fresh tab has not signed out, so the demo opens it', () => {
    const storage = memoryStorage()
    expect(signedOutOnPurpose(storage, KEY)).toBe(false)
  })

  test('the mark survives the reload that used to undo the sign-out', () => {
    const storage = memoryStorage()
    markSignedOut(storage, KEY)
    // A reload reads the same sessionStorage: the choice has to still be there.
    expect(signedOutOnPurpose(storage, KEY)).toBe(true)
  })

  test('a real sign-in clears the mark, so the demo opens next time', () => {
    const storage = memoryStorage()
    markSignedOut(storage, KEY)
    clearSignOutMark(storage, KEY)
    expect(signedOutOnPurpose(storage, KEY)).toBe(false)
  })

  test('storage that throws is treated as "not signed out", never as a crash', () => {
    const blocked: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> = {
      getItem: () => {
        throw new Error('blocked')
      },
      setItem: () => {
        throw new Error('blocked')
      },
      removeItem: () => {
        throw new Error('blocked')
      },
    }
    expect(signedOutOnPurpose(blocked, KEY)).toBe(false)
    expect(() => markSignedOut(blocked, KEY)).not.toThrow()
    expect(() => clearSignOutMark(blocked, KEY)).not.toThrow()
  })
})

describe('a user report on the sign-in screen', () => {
  test('the session the page opened with is not a sign-in', () => {
    // The bug: this report must not clear the mark.
    expect(countsAsSignIn(true, true)).toBe(false)
  })

  test('a user who arrives after the screen settled is a sign-in', () => {
    expect(countsAsSignIn(false, true)).toBe(true)
  })

  test('no user is never a sign-in', () => {
    expect(countsAsSignIn(true, false)).toBe(false)
    expect(countsAsSignIn(false, false)).toBe(false)
  })
})
