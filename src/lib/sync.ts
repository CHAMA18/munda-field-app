import type { Escalation, Household, Referral, RetryState, ScheduledVisit, VisitRecord } from '../types'
import { newItemId } from './ids'

/**
 * Batch planning for the upload queue.
 *
 * A day's work does not go up in one request. It goes in small batches, each
 * with its own ids and receipts, so a signal that dies after the second batch
 * leaves the first two acknowledged on the device and the rest queued — not the
 * whole day re-sent or lost.
 */

export const SYNC_BATCH_SIZE = 3

/** After this many failed attempts the outbox still retries, but says so loudly. */
export const RETRY_WARN_AFTER = 2

export const initialRetry = (): RetryState => ({
  attempts: 0,
  lastAttemptAt: null,
  lastError: null,
  lastBatchId: null,
})

/** The next slice of the queue. Order is preserved so the oldest work goes first. */
export function takeBatch<T>(items: T[], size = SYNC_BATCH_SIZE): T[] {
  return items.slice(0, Math.max(1, size))
}

export function attemptStarted(retry: RetryState | undefined, batchId: string): RetryState {
  const base = retry ?? initialRetry()
  return {
    ...base,
    attempts: base.attempts + 1,
    lastAttemptAt: new Date().toISOString(),
    lastBatchId: batchId,
  }
}

export function attemptFailed(retry: RetryState | undefined, error: string): RetryState {
  const base = retry ?? initialRetry()
  return { ...base, lastError: error }
}

export function attemptAccepted(retry: RetryState | undefined): RetryState {
  const base = retry ?? initialRetry()
  return { ...base, lastError: null }
}

export const visitPending = (visit: VisitRecord): boolean =>
  Boolean(visit.completedAt) && !visit.syncedAt && !visit.syncRejectedAt

export const referralPending = (referral: Referral): boolean =>
  referral.status === 'queued' || referral.status === 'failed'

export const escalationPending = (escalation: Escalation): boolean =>
  escalation.status === 'queued' || escalation.status === 'failed'

export const visitInProgress = (visit: VisitRecord): boolean =>
  !visit.completedAt && Object.keys(visit.answers).length > 0

/** A refreshed schedule can retire a visit, but cannot discard work on it. */
export function mergeRound(
  previous: { households: Household[]; visits: VisitRecord[] },
  next: { households: Household[]; schedule: ScheduledVisit[] },
  linkedVisits: Set<string>,
  at: string,
) {
  const previousIds = new Set(previous.visits.map((visit) => visit.id))
  const visits = next.schedule.map((entry): VisitRecord => {
    const existing = previous.visits.find((visit) => (visit.assignmentId ?? visit.id) === entry.id &&
      visit.householdId === entry.householdId && visit.reason === entry.reason)
    if (existing) return existing

    const id = previousIds.has(entry.id) ? newItemId('visit') : entry.id
    return { id, assignmentId: id === entry.id ? undefined : entry.id, householdId: entry.householdId,
      reason: entry.reason, answers: {}, startedAt: at, updatedAt: at, guidance: [] }
  })
  const assigned = new Set(visits.map((visit) => visit.id))
  // An unassigned visit has no slot in any schedule, so the retention rule is
  // the only thing keeping it. It stays until the district has it, and for the
  // rest of the day it was recorded, so a morning sync does not erase the
  // walk-in the worker just finished. After that it retires with the round.
  const today = at.slice(0, 10)
  const retained = previous.visits.filter((visit) => !assigned.has(visit.id) &&
    ((visit.walkIn && (!visit.syncedAt || visit.syncedAt.slice(0, 10) === today)) ||
      visitInProgress(visit) || (visit.completedAt && !visit.syncedAt) ||
      linkedVisits.has(visit.id)))
  const retainedHomes = new Set(retained.map((visit) => visit.householdId))
  const assignedHomes = new Set(next.households.map((home) => home.id))
  return {
    visits: [...visits, ...retained],
    schedule: next.schedule.map((entry, index) => ({ ...entry, id: visits[index].id })),
    households: [...next.households, ...previous.households.filter((home) =>
      retainedHomes.has(home.id) && !assignedHomes.has(home.id))],
  }
}

export type SendState = 'queued' | 'sending' | 'sent' | 'rejected'

/** One line the outbox can show for an item that has been tried before. */
export function retryNote(retry: RetryState | undefined): string | null {
  if (!retry || retry.attempts === 0) return null
  const attempts = `${retry.attempts} attempt${retry.attempts === 1 ? '' : 's'}`
  if (retry.lastError) return `${attempts} · last try failed: ${retry.lastError}`
  return `${attempts} · delivered`
}

export function stateLabel(state: SendState): string {
  switch (state) {
    case 'sending':
      return 'Sending'
    case 'sent':
      return 'Delivered'
    case 'rejected':
      return 'Not accepted'
    default:
      return 'Queued'
  }
}
