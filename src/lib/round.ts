import type { Household, ScheduledVisit } from '../types'

export type RoundValidation =
  | { ok: true; households: Household[]; schedule: ScheduledVisit[] }
  | { ok: false; error: string }

const REASONS = new Set(['anc', 'newborn', 'growth', 'illness'])
const PRIORITIES = new Set(['routine', 'follow-up', 'newborn'])
const text = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0
const numeric = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value)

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
    if (!entry || typeof entry !== 'object') return { ok: false, error: 'Household rows must be objects' }
    const row = entry as Record<string, unknown>
    if (!text(row.id) || !text(row.label) || !text(row.head) || !text(row.village)) {
      return { ok: false, error: 'Each household needs an id, label, head and village' }
    }
    if (ids.has(row.id)) return { ok: false, error: `Duplicate household id ${row.id}` }
    if (!numeric(row.distanceKm) || !numeric(row.lat) || !numeric(row.lng)) {
      return { ok: false, error: `Household ${row.id} needs numeric distanceKm, lat and lng` }
    }
    ids.add(row.id)
    households.push({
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
    })
  }

  const schedule: ScheduledVisit[] = []
  const visitIds = new Set<string>()
  for (const entry of body.schedule) {
    if (!entry || typeof entry !== 'object') return { ok: false, error: 'Visit rows must be objects' }
    const row = entry as Record<string, unknown>
    if (!text(row.id) || !text(row.householdId) || !text(row.time)) {
      return { ok: false, error: 'Each visit needs an id, householdId and time' }
    }
    if (visitIds.has(row.id)) return { ok: false, error: `Duplicate visit id ${row.id}` }
    if (!ids.has(row.householdId)) {
      return { ok: false, error: `Visit ${row.id} points at a household not in this round` }
    }
    if (!text(row.reason) || !REASONS.has(row.reason)) {
      return { ok: false, error: `Visit ${row.id} has an unknown reason` }
    }
    if (!text(row.priority) || !PRIORITIES.has(row.priority)) {
      return { ok: false, error: `Visit ${row.id} has an unknown priority` }
    }
    visitIds.add(row.id)
    schedule.push({
      id: row.id,
      householdId: row.householdId,
      reason: row.reason as ScheduledVisit['reason'],
      time: row.time,
      priority: row.priority as ScheduledVisit['priority'],
    })
  }

  return { ok: true, households, schedule }
}

