import { describe, expect, test } from 'bun:test'
import {
  attemptAccepted,
  attemptFailed,
  attemptStarted,
  escalationPending,
  initialRetry,
  mergeRound,
  referralPending,
  takeBatch,
  visitPending,
} from '../src/lib/sync'
import type { Escalation, Referral, VisitRecord } from '../src/types'

const visit = (patch: Partial<VisitRecord>): VisitRecord =>
  ({
    id: 'v-1',
    householdId: 'H-1',
    reason: 'anc',
    answers: {},
    startedAt: '2026-11-26T08:00:00.000Z',
    updatedAt: '2026-11-26T08:00:00.000Z',
    guidance: [],
    ...patch,
  }) as VisitRecord

const referral = (patch: Partial<Referral>): Referral =>
  ({
    id: 'ref-1',
    visitId: 'v-1',
    householdId: 'H-1',
    householdLabel: 'Household',
    village: 'Chikwanda',
    distanceKm: 1,
    location: 'somewhere',
    dangerSign: 'Bleeding',
    urgency: 'same-day',
    note: '',
    createdAt: '2026-11-26T08:00:00.000Z',
    status: 'queued',
    syncId: 'sync-1',
    ...patch,
  }) as Referral

const escalation = (patch: Partial<Escalation>): Escalation =>
  ({
    id: 'esc-1',
    visitId: 'v-1',
    householdId: 'H-1',
    summary: 'summary',
    flags: [],
    createdAt: '2026-11-26T08:00:00.000Z',
    status: 'queued',
    syncId: 'sync-1',
    ...patch,
  }) as Escalation

describe('batch planning', () => {
  test('takes the oldest items first and never more than the batch size', () => {
    const items = Array.from({ length: 8 }, (_, index) => index)
    expect(takeBatch(items, 3)).toEqual([0, 1, 2])
    expect(takeBatch(items.slice(3), 3)).toEqual([3, 4, 5])
    expect(takeBatch([7], 3)).toEqual([7])
    expect(takeBatch([], 3)).toEqual([])
  })

  test('a batch size below one still sends one item', () => {
    expect(takeBatch([1, 2], 0)).toEqual([1])
  })
})

describe('per-item retry state', () => {
  test('each attempt is counted and attributed to its batch', () => {
    const first = attemptStarted(undefined, 'batch-a')
    expect(first.attempts).toBe(1)
    expect(first.lastBatchId).toBe('batch-a')
    expect(first.lastError).toBeNull()

    const second = attemptStarted(first, 'batch-b')
    expect(second.attempts).toBe(2)
    expect(second.lastBatchId).toBe('batch-b')
  })

  test('a failure records its reason without losing the attempt count', () => {
    const state = attemptFailed(attemptStarted(initialRetry(), 'batch-a'), 'Signal dropped')
    expect(state.attempts).toBe(1)
    expect(state.lastError).toBe('Signal dropped')
  })

  test('a delivery clears the error but keeps the history', () => {
    const failed = attemptFailed(attemptStarted(undefined, 'batch-a'), 'Signal dropped')
    const accepted = attemptAccepted(failed)
    expect(accepted.lastError).toBeNull()
    expect(accepted.attempts).toBe(1)
    expect(accepted.lastBatchId).toBe('batch-a')
  })
})

describe('what is still pending', () => {
  test('a completed visit is pending until it is synced or refused', () => {
    expect(visitPending(visit({ completedAt: '2026-11-26T09:00:00.000Z' }))).toBe(true)
    expect(visitPending(visit({}))).toBe(false)
    expect(
      visitPending(visit({ completedAt: '2026-11-26T09:00:00.000Z', syncedAt: '2026-11-26T10:00:00.000Z' })),
    ).toBe(false)
    expect(
      visitPending(
        visit({ completedAt: '2026-11-26T09:00:00.000Z', syncRejectedAt: '2026-11-26T10:00:00.000Z' }),
      ),
    ).toBe(false)
  })

  test('referrals and escalations retry while queued or failed, not once received', () => {
    expect(referralPending(referral({ status: 'queued' }))).toBe(true)
    expect(referralPending(referral({ status: 'failed' }))).toBe(true)
    expect(referralPending(referral({ status: 'sending' }))).toBe(false)
    expect(referralPending(referral({ status: 'received' }))).toBe(false)
    expect(referralPending(referral({ status: 'rejected' }))).toBe(false)

    expect(escalationPending(escalation({ status: 'queued' }))).toBe(true)
    expect(escalationPending(escalation({ status: 'answered' }))).toBe(false)
    expect(escalationPending(escalation({ status: 'rejected' }))).toBe(false)
  })
})

test('an unassigned visit survives a new round until the district has it', () => {
  const at = '2026-11-26T09:00:00.000Z'
  const draft = visit({ id: 'walk-in-draft', householdId: 'walk-in-home', walkIn: true })
  const recorded = visit({
    id: 'walk-in-done', householdId: 'walk-in-home', walkIn: true, completedAt: at, answers: { ageDays: 2 },
  })
  const delivered = visit({
    id: 'walk-in-sent', householdId: 'walk-in-home', walkIn: true, completedAt: at, syncedAt: at,
  })
  const yesterday = visit({
    id: 'walk-in-yesterday', householdId: 'walk-in-home', walkIn: true,
    completedAt: '2026-11-25T09:00:00.000Z', syncedAt: '2026-11-25T09:30:00.000Z',
  })
  const next = { households: [], schedule: [] } satisfies Parameters<typeof mergeRound>[1]

  const merged = mergeRound(
    { visits: [draft, recorded, delivered, yesterday], households: [] }, next, new Set(), at,
  )
  // The round has no slot for any of them, so retention is the only reason
  // they are still on the phone. A walk-in delivered today stays for the rest
  // of the day; yesterday's retires with the round it arrived under.
  expect(merged.visits).toContain(draft)
  expect(merged.visits).toContain(recorded)
  expect(merged.visits).toContain(delivered)
  expect(merged.visits).not.toContain(yesterday)
})

test('replacing a round keeps drafts, refused visits and linked cases without reassigning their records', () => {
  const at = '2026-11-26T09:00:00.000Z'
  const draft = visit({ id: 'old-draft', answers: { ageDays: 2 } })
  const refused = visit({ id: 'reused', completedAt: at, syncRejectedAt: at })
  const linked = visit({ id: 'old-case', syncedAt: at, completedAt: at })
  const unchanged = visit({ id: 'keep', answers: { ageDays: 3 } })
  const next = {
    households: [],
    schedule: [
      { id: 'reused', householdId: 'new-home', reason: 'anc', time: '08:00', priority: 'routine' },
      { id: 'keep', householdId: 'H-1', reason: 'anc', time: '09:00', priority: 'routine' },
    ],
  } satisfies Parameters<typeof mergeRound>[1]
  const links = new Set(['old-case'])
  const merged = mergeRound({ visits: [draft, refused, linked, unchanged, visit({ id: 'empty' })], households: [] }, next, links, at)
  expect(merged.visits).toHaveLength(5)
  expect(merged.visits).toContain(draft)
  expect(merged.visits).toContain(refused)
  expect(merged.visits).toContain(linked)
  expect(merged.schedule[0].id).not.toBe(refused.id)
  expect(merged.visits[0].householdId).toBe('new-home')
  expect(mergeRound(merged, next, links, at).schedule).toEqual(merged.schedule)
})

test('a replacement round that removes a household keeps an unsynced visit to it', () => {
  const at = '2026-11-26T09:00:00.000Z'
  // The district replaced the round while this visit was only on the phone: the
  // household is gone from the new schedule, but the work was already done.
  const done = visit({
    id: 'done-today', householdId: 'H-removed', completedAt: at, answers: { ageDays: 2 },
  })
  const sent = visit({
    id: 'sent-today', householdId: 'H-removed', completedAt: at, syncedAt: at,
  })
  const next = {
    households: [{ id: 'H-kept', label: 'Kept', head: 'Head', village: 'V', houseNo: '', distanceKm: 1, lat: 1, lng: 1, phoneTail: '', summary: '', landmark: '' }],
    schedule: [{ id: 'v-new', householdId: 'H-kept', reason: 'anc' as const, time: '08:00', priority: 'routine' as const }],
  } satisfies Parameters<typeof mergeRound>[1]

  const merged = mergeRound(
    {
      visits: [done, sent],
      households: [{ id: 'H-removed', label: 'Removed', head: 'Head', village: 'V', houseNo: '', distanceKm: 1, lat: 1, lng: 1, phoneTail: '', summary: '', landmark: '' }],
    },
    next,
    new Set(),
    at,
  )

  // The completed visit stays so its outbox entry can still be uploaded, and the
  // household it names is kept beside it because the visit needs a name to show.
  expect(merged.visits.map((row) => row.id)).toContain('done-today')
  expect(merged.visits.map((row) => row.id)).not.toContain('sent-today')
  expect(merged.households.map((row) => row.id)).toContain('H-removed')
  expect(merged.households.map((row) => row.id)).toContain('H-kept')
})
