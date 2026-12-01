import { describe, expect, test } from 'bun:test'
import { waitingLabel, waitingMinutes } from '../src/lib/time'

/**
 * The desk's overdue flag is only honest if the age math is. These pin the
 * waiting time against the desk's own clock, including a device clock that
 * runs ahead of it.
 */

describe('waiting time at the desk', () => {
  const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60000).toISOString()

  test('measures from receipt, falling back to queue time', () => {
    expect(waitingMinutes({ receivedAt: minutesAgo(47), createdAt: minutesAgo(90) })).toBe(47)
    expect(waitingMinutes({ receivedAt: null, createdAt: minutesAgo(12) })).toBe(12)
  })

  test('no readable timestamp means no age', () => {
    expect(waitingMinutes({ receivedAt: null, createdAt: null })).toBeNull()
    expect(waitingMinutes({ receivedAt: 'not-a-date', createdAt: null })).toBeNull()
  })

  test('a device clock ahead of the desk reads as zero, never negative', () => {
    const future = new Date(Date.now() + 5 * 60000).toISOString()
    expect(waitingMinutes({ receivedAt: future, createdAt: null })).toBe(0)
  })

  test('labels short and long waits readably', () => {
    expect(waitingLabel(0)).toBe('0 min')
    expect(waitingLabel(25)).toBe('25 min')
    expect(waitingLabel(60)).toBe('1h')
    expect(waitingLabel(75)).toBe('1h 15m')
    expect(waitingLabel(150)).toBe('2h 30m')
  })
})
