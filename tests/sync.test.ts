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
