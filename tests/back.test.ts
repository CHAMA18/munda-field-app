import { describe, expect, test } from 'bun:test'
import { pushBackHandler, runBackHandler } from '../src/lib/back'

/**
 * The installed app routes Android's hardware back through src/lib/back.ts:
 * the topmost handler on screen wins, a handler that declines passes the press
 * down, and a press nobody claims is the caller's cue to exit the app.
 */
describe('hardware back stack', () => {
  test('an empty stack does not claim the press', () => {
    expect(runBackHandler()).toBe(false)
  })

  test('the most recently opened layer answers first', () => {
    const calls: string[] = []
    const stopVisit = pushBackHandler(() => {
      calls.push('visit')
      return true
    })
    const stopReferral = pushBackHandler(() => {
      calls.push('referral')
      return true
    })

    expect(runBackHandler()).toBe(true)
    expect(calls).toEqual(['referral'])

    // Closing the referral leaves the visit as the thing back should close.
    stopReferral()
    expect(runBackHandler()).toBe(true)
    expect(calls).toEqual(['referral', 'visit'])

    stopVisit()
    expect(runBackHandler()).toBe(false)
  })

  test('a handler can decline so the press falls through', () => {
    const calls: string[] = []
    const stopTab = pushBackHandler(() => {
      calls.push('tab')
      return true
    })
    const stopLockedSheet = pushBackHandler(() => {
      calls.push('sheet')
      return false
    })

    expect(runBackHandler()).toBe(true)
    expect(calls).toEqual(['sheet', 'tab'])

    stopLockedSheet()
    stopTab()
  })

  test('removing a handler twice is harmless and does not disturb the stack', () => {
    const stopTab = pushBackHandler(() => true)
    const stopSheet = pushBackHandler(() => true)

    stopSheet()
    stopSheet()
    expect(runBackHandler()).toBe(true)

    stopTab()
    expect(runBackHandler()).toBe(false)
  })
})
