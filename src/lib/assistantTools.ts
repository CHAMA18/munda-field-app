import type { Household, ScheduledVisit, VisitRecord, VisitReason } from '../types'

/**
 * The tools the field assistant may call during a chat.
 *
 * Identity never crosses to Napster. A tool addresses a household by the
 * reference this module hands out (`v1`, `v2` — position on today's round,
 * plus village and visit reason), never by name. The draft is composed on the
 * device and saved there, so the only copy of a patient's name stays inside the
 * local vault, exactly as it does for the rest of the app.
 */
export const ASSISTANT_TOOL_NAMES = ['list_today_visits', 'draft_visit_note', 'create_follow_up'] as const

export type AssistantToolName = (typeof ASSISTANT_TOOL_NAMES)[number]

/** The tools that only compose a draft: answered and saved on this device. */
export const DRAFT_TOOL_NAMES: readonly AssistantToolName[] = ['draft_visit_note', 'create_follow_up']

export function isDraftTool(name: string): boolean {
  return (DRAFT_TOOL_NAMES as readonly string[]).includes(name)
}

export interface AssistantToolCall {
  callId: string
  name: string
  arguments: Record<string, unknown>
}

/** One row of the de-identified round the agent is allowed to see. */
export interface RoundContextRow {
  reference: string
  village: string
  reason: VisitReason
  done: boolean
}

/** What a draft will write, once the worker approves it. */
export interface AssistDraft {
  callId: string
  kind: 'note' | 'follow-up'
  reference: string
  householdId: string
  visitId: string | null
  text: string
}

const NOTE_LIMIT = 600
const REASON_LIMIT = 200
const WHEN_LIMIT = 60
const TOOL_LIMIT = 12
/** Napster names a tool by its slug; older accounts may hold a uuid instead. */
const TOOL_ID = /^(?:[a-z][a-z0-9_]{1,63}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i
const REFERENCE = /^v\d{1,3}$/

const text = (value: unknown, limit: number): string =>
  typeof value === 'string' ? value.trim().slice(0, limit) : ''

/**
 * A tool id list from the worker's environment. Anything that is not a Napster
 * id is dropped, so a typo cannot put junk on the connection body.
 */
export function readToolIds(value: string | undefined): string[] {
  const seen = new Set<string>()
  for (const entry of (value ?? '').split(',')) {
    const id = entry.trim()
    if (TOOL_ID.test(id)) seen.add(id)
  }
  return [...seen].slice(0, TOOL_LIMIT)
}

/** A `function_implicitly_called` event, or null when the shape is not a call. */
export function readToolCall(value: unknown): AssistantToolCall | null {
  if (!value || typeof value !== 'object') return null
  const event = value as { event?: unknown; data?: unknown }
  if (event.event !== 'function_implicitly_called') return null
  const data = event.data as { call_id?: unknown; name?: unknown; arguments?: unknown } | null
  const callId = typeof data?.call_id === 'string' ? data.call_id.trim() : ''
  const name = typeof data?.name === 'string' ? data.name.trim() : ''
  if (!callId || !name) return null
  const args = data?.arguments && typeof data.arguments === 'object' && !Array.isArray(data.arguments)
    ? data.arguments as Record<string, unknown>
    : {}
  return { callId, name, arguments: args }
}

/** The reference a household is known by inside a session, in round order. */
export function householdReference(householdId: string, schedule: readonly ScheduledVisit[]): string | null {
  const index = schedule.findIndex((visit) => visit.householdId === householdId)
  return index >= 0 ? `v${index + 1}` : null
}

/** The household a reference names, or null when it is not on today's round. */
export function resolveReference(
  reference: unknown,
  schedule: readonly ScheduledVisit[],
): ScheduledVisit | null {
  if (typeof reference !== 'string' || !REFERENCE.test(reference.trim())) return null
  const id = reference.trim()
  return schedule.find((_, index) => `v${index + 1}` === id) ?? null
}

/** Today's round as the agent sees it: no names, no phone tails, no addresses. */
export function roundContext(
  households: readonly Household[],
  schedule: readonly ScheduledVisit[],
  visits: readonly VisitRecord[],
): RoundContextRow[] {
  const byId = new Map(households.map((household) => [household.id, household]))
  return schedule.flatMap((slot, index) => {
    const household = byId.get(slot.householdId)
    if (!household) return []
    return [{
      reference: `v${index + 1}`,
      village: household.village.slice(0, 80),
      reason: slot.reason,
      done: visits.some((visit) => visit.householdId === household.id && !!visit.completedAt),
    }]
  })
}

/** The visit a draft should land in: the most recently touched one, or none. */
export function visitFor(visits: readonly VisitRecord[], householdId: string): VisitRecord | null {
  let found: VisitRecord | null = null
  for (const visit of visits) {
    if (visit.householdId !== householdId) continue
    if (!found || visit.updatedAt > found.updatedAt) found = visit
  }
  return found
}

/** An existing note with one more line, never over the field's limit. */
export function appendNote(existing: string, addition: string): string {
  const line = addition.trim().slice(0, NOTE_LIMIT)
  if (!line) return existing.trim().slice(0, NOTE_LIMIT)
  const prior = existing.trim()
  if (!prior) return line
  if (prior.includes(line)) return prior.slice(0, NOTE_LIMIT)
  return `${prior}\n${line}`.slice(0, NOTE_LIMIT)
}

/** The line a follow-up adds to the visit note. */
export function followUpLine(when: string, reason: string): string {
  const date = when.trim().slice(0, WHEN_LIMIT)
  const why = reason.trim().slice(0, REASON_LIMIT)
  return why ? `Follow-up: ${date} — ${why}` : `Follow-up: ${date}`
}

/**
 * Reads a tool call into a draft, or into the refusal the agent should hear.
 * Arguments are validated here rather than upstream: a model can invent fields.
 */
export function planToolCall(
  call: AssistantToolCall,
  households: readonly Household[],
  schedule: readonly ScheduledVisit[],
  visits: readonly VisitRecord[],
): { kind: 'context'; rows: RoundContextRow[] } | { kind: 'draft'; draft: AssistDraft } | { kind: 'error'; message: string } {
  if (call.name === 'list_today_visits') {
    return { kind: 'context', rows: roundContext(households, schedule, visits) }
  }

  if (call.name === 'draft_visit_note') {
    const slot = resolveReference(call.arguments.reference, schedule)
    const note = text(call.arguments.note, NOTE_LIMIT)
    if (!slot) return { kind: 'error', message: 'That reference is not on today\'s round. Call list_today_visits first.' }
    if (!note) return { kind: 'error', message: 'The note was empty. Ask the worker what to record.' }
    const visit = visitFor(visits, slot.householdId)
    return {
      kind: 'draft',
      draft: {
        callId: call.callId,
        kind: 'note',
        reference: String(call.arguments.reference).trim(),
        householdId: slot.householdId,
        visitId: visit?.id ?? null,
        text: note,
      },
    }
  }

  if (call.name === 'create_follow_up') {
    const slot = resolveReference(call.arguments.reference, schedule)
    const when = text(call.arguments.when, WHEN_LIMIT)
    if (!slot) return { kind: 'error', message: 'That reference is not on today\'s round. Call list_today_visits first.' }
    if (!when) return { kind: 'error', message: 'The follow-up needs a date or period, such as "in 14 days".' }
    const visit = visitFor(visits, slot.householdId)
    return {
      kind: 'draft',
      draft: {
        callId: call.callId,
        kind: 'follow-up',
        reference: String(call.arguments.reference).trim(),
        householdId: slot.householdId,
        visitId: visit?.id ?? null,
        text: followUpLine(when, text(call.arguments.reason, REASON_LIMIT)),
      },
    }
  }

  return { kind: 'error', message: `There is no tool called ${call.name}.` }
}
