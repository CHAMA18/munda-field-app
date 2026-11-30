import type { Household, ScheduledVisit } from '../types'

export type RoundValidation =
  | { ok: true; households: Household[]; schedule: ScheduledVisit[] }
  | { ok: false; error: string }

export type RowResult<T> = { ok: true; value: T } | { ok: false; error: string }

const REASONS = new Set(['anc', 'newborn', 'growth', 'illness'])
const PRIORITIES = new Set(['routine', 'follow-up', 'newborn'])
const text = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0
const numeric = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value)

/**
 * One household, checked field by field. The round editor, the CSV/JSON import
 * and the whole-round validator all read households through here, so a rule
 * cannot drift between the three.
 */
export function readHousehold(value: unknown): RowResult<Household> {
  if (!value || typeof value !== 'object') return { ok: false, error: 'Household rows must be objects' }
  const row = value as Record<string, unknown>
  if (!text(row.id) || !text(row.label) || !text(row.head) || !text(row.village)) {
    return { ok: false, error: 'Each household needs an id, label, head and village' }
  }
  if (!numeric(row.distanceKm) || !numeric(row.lat) || !numeric(row.lng)) {
    return { ok: false, error: `Household ${row.id} needs numeric distanceKm, lat and lng` }
  }
  return {
    ok: true,
    value: {
      id: row.id,
      label: row.label,
      head: row.head,
      village: row.village,
      houseNo: text(row.houseNo) ? row.houseNo : '',
      distanceKm: row.distanceKm,
      lat: row.lat,
      lng: row.lng,
      phoneTail: text(row.phoneTail) ? row.phoneTail : '',
      summary: text(row.summary) ? row.summary : '',
      child: text(row.child) ? row.child : undefined,
      childAge: text(row.childAge) ? row.childAge : undefined,
      landmark: text(row.landmark) ? row.landmark : '',
    },
  }
}

/** One scheduled visit's fields. Whether its household exists is checked by the caller. */
export function readScheduledVisit(value: unknown): RowResult<ScheduledVisit> {
  if (!value || typeof value !== 'object') return { ok: false, error: 'Visit rows must be objects' }
  const row = value as Record<string, unknown>
  if (!text(row.id) || !text(row.householdId) || !text(row.time)) {
    return { ok: false, error: 'Each visit needs an id, householdId and time' }
  }
  if (!text(row.reason) || !REASONS.has(row.reason)) {
    return { ok: false, error: `Visit ${row.id} has an unknown reason` }
  }
  if (!text(row.priority) || !PRIORITIES.has(row.priority)) {
    return { ok: false, error: `Visit ${row.id} has an unknown priority` }
  }
  return {
    ok: true,
    value: {
      id: row.id,
      householdId: row.householdId,
      reason: row.reason as ScheduledVisit['reason'],
      time: row.time,
      priority: row.priority as ScheduledVisit['priority'],
    },
  }
}

/** Validates the whole round; a schedule row never points at a missing home. */
export function validateRound(value: unknown): RoundValidation {
  if (!value || typeof value !== 'object') return { ok: false, error: 'Expected a round object' }
  const body = value as { households?: unknown; schedule?: unknown }
  if (!Array.isArray(body.households) || !Array.isArray(body.schedule)) {
    return { ok: false, error: 'A round needs a households array and a schedule array' }
  }
  if (body.households.length > 300 || body.schedule.length > 500) {
    return { ok: false, error: 'A round is limited to 300 households and 500 visits' }
  }

  const households: Household[] = []
  const ids = new Set<string>()
  for (const entry of body.households) {
    const parsed = readHousehold(entry)
    if (!parsed.ok) return { ok: false, error: parsed.error }
    if (ids.has(parsed.value.id)) {
      return { ok: false, error: `Duplicate household id ${parsed.value.id}` }
    }
    ids.add(parsed.value.id)
    households.push(parsed.value)
  }

  const schedule: ScheduledVisit[] = []
  const visitIds = new Set<string>()
  for (const entry of body.schedule) {
    const parsed = readScheduledVisit(entry)
    if (!parsed.ok) return { ok: false, error: parsed.error }
    if (visitIds.has(parsed.value.id)) {
      return { ok: false, error: `Duplicate visit id ${parsed.value.id}` }
    }
    if (!ids.has(parsed.value.householdId)) {
      return {
        ok: false,
        error: `Visit ${parsed.value.id} points at a household not in this round`,
      }
    }
    visitIds.add(parsed.value.id)
    schedule.push(parsed.value)
  }

  return { ok: true, households, schedule }
}
