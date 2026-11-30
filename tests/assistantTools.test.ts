import { describe, expect, test } from 'bun:test'
import {
  appendNote,
  followUpLine,
  householdReference,
  planToolCall,
  readToolCall,
  readToolIds,
  resolveReference,
  roundContext,
  visitFor,
  type AssistDraft,
} from '../src/lib/assistantTools'
import type { Household, ScheduledVisit, VisitRecord } from '../src/types'

const household = (id: string, village: string): Household => ({
  id,
  label: `House ${id}`,
  head: `Head ${id}`,
  village,
  houseNo: '1',
  distanceKm: 2,
  lat: 0,
  lng: 0,
  phoneTail: '1234',
  summary: '',
  landmark: '',
})

function visit(id: string, householdId: string, updatedAt: string, completedAt?: string): VisitRecord {
  return {
    id,
    householdId,
    reason: 'anc',
    answers: {},
    startedAt: updatedAt,
    updatedAt,
    completedAt,
    guidance: [],
  }
}

const households = [household('h1', 'Mwenda'), household('h2', 'Kalulu')]
const schedule: ScheduledVisit[] = [
  { id: 's1', householdId: 'h1', reason: 'anc', time: '09:00', priority: 'routine' },
  { id: 's2', householdId: 'h2', reason: 'newborn', time: '10:00', priority: 'newborn' },
]

describe('tool ids', () => {
  test('keeps both slug ids and uuids, drops junk, removes duplicates', () => {
    const slug = 'draft_visit_note'
    const uuid = 'a000faae-3e25-444d-99b8-77b61cc01450'
    expect(readToolIds(`${slug}, nope!, ${slug}, ${uuid}`)).toEqual([slug, uuid])
  })

  test('an unset or empty value means no tools', () => {
    expect(readToolIds(undefined)).toEqual([])
    expect(readToolIds('')).toEqual([])
  })
})

describe('tool calls', () => {
  test('reads a called event and ignores other events', () => {
    const call = readToolCall({
      event: 'function_implicitly_called',
      data: { call_id: 'call_1', name: 'list_today_visits', arguments: {} },
    })
    expect(call).toEqual({ callId: 'call_1', name: 'list_today_visits', arguments: {} })
    expect(readToolCall({ event: 'message_received', data: {} })).toBeNull()
    expect(readToolCall(null)).toBeNull()
  })

  test('a missing call_id or name is not a call', () => {
    expect(readToolCall({ event: 'function_implicitly_called', data: { name: 'x' } })).toBeNull()
    expect(readToolCall({ event: 'function_implicitly_called', data: { call_id: 'c' } })).toBeNull()
  })

  test('non-object arguments become an empty object', () => {
    const call = readToolCall({
      event: 'function_implicitly_called',
      data: { call_id: 'c', name: 'draft_visit_note', arguments: ['nope'] },
    })
    expect(call?.arguments).toEqual({})
  })
})

describe('references', () => {
  test('a household is known by its position on today\'s round', () => {
    expect(householdReference('h1', schedule)).toBe('v1')
    expect(householdReference('h2', schedule)).toBe('v2')
    expect(householdReference('h9', schedule)).toBeNull()
  })

  test('a reference resolves to the round slot it names', () => {
    expect(resolveReference('v2', schedule)?.householdId).toBe('h2')
    expect(resolveReference('v3', schedule)).toBeNull()
    expect(resolveReference('2', schedule)).toBeNull()
    expect(resolveReference('v2; drop table', schedule)).toBeNull()
  })
})

describe('round context', () => {
  test('carries village and reason but never a patient name', () => {
    const rows = roundContext(households, schedule, [visit('x', 'h2', '2026-11-30T10:00:00Z', '2026-11-30T10:30:00Z')])
    expect(rows).toEqual([
      { reference: 'v1', village: 'Mwenda', reason: 'anc', done: false },
      { reference: 'v2', village: 'Kalulu', reason: 'newborn', done: true },
    ])
    expect(JSON.stringify(rows)).not.toContain('Head h1')
  })

  test('a scheduled household missing from the round is skipped', () => {
    const rows = roundContext([household('h2', 'Kalulu')], schedule, [])
    expect(rows.map((row) => row.reference)).toEqual(['v2'])
  })
})

describe('notes', () => {
  test('a new line is appended, never duplicated', () => {
    expect(appendNote('Fever, 38.9.', 'Given ORS.')).toBe('Fever, 38.9.\nGiven ORS.')
    expect(appendNote('Fever.', 'Fever.')).toBe('Fever.')
    expect(appendNote('', 'Given ORS.')).toBe('Given ORS.')
  })

  test('the note stays inside the field limit', () => {
    expect(appendNote('a'.repeat(590), 'b'.repeat(100)).length).toBe(600)
  })

  test('a follow-up line names the date and the reason', () => {
    expect(followUpLine('in 14 days', 'growth check')).toBe('Follow-up: in 14 days — growth check')
    expect(followUpLine(' 1 Dec ', '')).toBe('Follow-up: 1 Dec')
  })
})

describe('planning a call', () => {
  const ctx = { households, schedule, visits: [visit('visit-1', 'h2', '2026-11-30T10:00:00Z')] }
  const call = (name: string, args: Record<string, unknown>) => ({ callId: 'call_9', name, arguments: args })

  test('list_today_visits returns the de-identified round', () => {
    const result = planToolCall(call('list_today_visits', {}), ctx.households, ctx.schedule, ctx.visits)
    expect(result.kind).toBe('context')
  })

  test('a note on a real reference becomes a draft bound to the visit', () => {
    const result = planToolCall(call('draft_visit_note', { reference: 'v2', note: 'Fever, given ORS.' }), ctx.households, ctx.schedule, ctx.visits)
    expect(result.kind).toBe('draft')
    if (result.kind !== 'draft') return
    expect(result.draft).toMatchObject({ kind: 'note', householdId: 'h2', visitId: 'visit-1', text: 'Fever, given ORS.' })
    expect((result.draft as AssistDraft).text).not.toContain('Head')
  })

  test('an unknown reference or empty note is refused with words the agent can use', () => {
    const unknown = planToolCall(call('draft_visit_note', { reference: 'v9', note: 'x' }), ctx.households, ctx.schedule, ctx.visits)
    expect(unknown).toEqual({ kind: 'error', message: expect.stringContaining('not on today') })
    const empty = planToolCall(call('draft_visit_note', { reference: 'v1', note: '   ' }), ctx.households, ctx.schedule, ctx.visits)
    expect(empty).toEqual({ kind: 'error', message: expect.stringContaining('empty') })
  })

  test('a follow-up needs a date, and lands in the same note', () => {
    const ok = planToolCall(call('create_follow_up', { reference: 'v1', when: 'in 14 days', reason: 'growth check' }), ctx.households, ctx.schedule, ctx.visits)
    expect(ok.kind).toBe('draft')
    if (ok.kind === 'draft') expect(ok.draft.text).toBe('Follow-up: in 14 days — growth check')
    const missing = planToolCall(call('create_follow_up', { reference: 'v1' }), ctx.households, ctx.schedule, ctx.visits)
    expect(missing.kind).toBe('error')
  })

  test('an unlisted tool is refused, not ignored', () => {
    const result = planToolCall(call('delete_everything', {}), ctx.households, ctx.schedule, ctx.visits)
    expect(result).toEqual({ kind: 'error', message: expect.stringContaining('no tool') })
  })

  test('the newest visit for a household wins', () => {
    const visits = [visit('old', 'h1', '2026-11-01T00:00:00Z'), visit('new', 'h1', '2026-11-20T00:00:00Z')]
    expect(visitFor(visits, 'h1')?.id).toBe('new')
    expect(visitFor(visits, 'h9')).toBeNull()
  })
})
