import type { Household, ScheduledVisit } from '../types'

/**
 * What replacing a round actually changes.
 *
 * An import preview answers "what will be created", but the dangerous half of a
 * replacement is what disappears: a house dropped by a mistyped id, or a whole
 * afternoon of visits that the new file never mentioned. The diff names those
 * rows so the desk can insist on them being read before saving.
 */

export type RoundShape = { households: Household[]; schedule: ScheduledVisit[] }

export interface ChangedRow {
  id: string
  label: string
  /** Field names that differ, in a stable order. */
  fields: string[]
}

export interface RoundDiff {
  households: { added: Household[]; removed: Household[]; changed: ChangedRow[] }
  visits: { added: ScheduledVisit[]; removed: ScheduledVisit[]; changed: ChangedRow[] }
  /** Households and visits that the next round would no longer contain. */
  removals: number
  /** True when the two rounds are identical. */
  empty: boolean
}

const HOUSEHOLD_KEYS = [
  'label', 'head', 'village', 'houseNo', 'distanceKm', 'lat', 'lng',
  'phoneTail', 'summary', 'child', 'childAge', 'landmark',
] as const

const VISIT_KEYS = ['householdId', 'time', 'reason', 'priority'] as const

const valueAt = (row: object, key: string): unknown =>
  (row as Record<string, unknown>)[key] ?? ''

const differs = (keys: readonly string[], a: object, b: object): string[] =>
  keys.filter((key) => valueAt(a, key) !== valueAt(b, key))

export function diffRound(current: RoundShape, next: RoundShape): RoundDiff {
  const beforeHomes = new Map(current.households.map((home) => [home.id, home]))
  const beforeVisits = new Map(current.schedule.map((visit) => [visit.id, visit]))
  const nextHomes = new Set(next.households.map((home) => home.id))
  const nextVisits = new Set(next.schedule.map((visit) => visit.id))

  const households: RoundDiff['households'] = { added: [], removed: [], changed: [] }
  for (const home of next.households) {
    const before = beforeHomes.get(home.id)
    if (!before) households.added.push(home)
    else {
      const fields = differs(HOUSEHOLD_KEYS, before, home)
      if (fields.length) households.changed.push({ id: home.id, label: home.label, fields })
    }
  }
  for (const home of current.households) {
    if (!nextHomes.has(home.id)) households.removed.push(home)
  }

  const visits: RoundDiff['visits'] = { added: [], removed: [], changed: [] }
  for (const visit of next.schedule) {
    const before = beforeVisits.get(visit.id)
    if (!before) visits.added.push(visit)
    else {
      const fields = differs(VISIT_KEYS, before, visit)
      if (fields.length) {
        visits.changed.push({ id: visit.id, label: `${visit.time} · ${visit.reason}`, fields })
      }
    }
  }
  for (const visit of current.schedule) {
    if (!nextVisits.has(visit.id)) visits.removed.push(visit)
  }

  return {
    households,
    visits,
    removals: households.removed.length + visits.removed.length,
    empty:
      households.added.length + households.removed.length + households.changed.length +
      visits.added.length + visits.removed.length + visits.changed.length === 0,
  }
}
