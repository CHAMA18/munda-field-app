import { describe, expect, test } from 'bun:test'
import { diffRound } from '../src/lib/roundDiff'
import { parseCsv } from '../src/lib/roundImport'
import type { Household, ScheduledVisit } from '../src/types'

const home = (id: string, patch: Partial<Household> = {}): Household => ({
  id,
  label: `Household ${id}`,
  head: 'Head',
  village: 'Chikwanda',
  houseNo: '',
  distanceKm: 1.8,
  lat: -15.4,
  lng: 35.3,
  phoneTail: '',
  summary: '',
  landmark: '',
  ...patch,
})

const visit = (id: string, householdId: string, patch: Partial<ScheduledVisit> = {}): ScheduledVisit => ({
  id,
  householdId,
  time: '08:30',
  reason: 'anc',
  priority: 'routine',
  ...patch,
})

describe('the round diff', () => {
  test('names what a replacement removes', () => {
    const current = { households: [home('a'), home('b')], schedule: [visit('v1', 'a'), visit('v2', 'b')] }
    const next = { households: [home('a')], schedule: [visit('v1', 'a')] }
    const diff = diffRound(current, next)
    expect(diff.households.removed.map((row) => row.id)).toEqual(['b'])
    expect(diff.visits.removed.map((row) => row.id)).toEqual(['v2'])
    expect(diff.removals).toBe(2)
    expect(diff.empty).toBe(false)
  })

  test('a changed row lists only the fields that differ', () => {
    const current = { households: [home('a'), home('b')], schedule: [visit('v1', 'a')] }
    const next = {
      households: [home('a', { label: 'Renamed' }), home('b')],
      schedule: [visit('v1', 'a', { time: '09:15' })],
    }
    const diff = diffRound(current, next)
    expect(diff.households.changed[0]).toEqual({ id: 'a', label: 'Renamed', fields: ['label'] })
    expect(diff.visits.changed[0].fields).toEqual(['time'])
    expect(diff.households.added).toHaveLength(0)
  })

  test('an identical round is empty', () => {
    const round = { households: [home('a')], schedule: [visit('v1', 'a')] }
    expect(diffRound(round, round).empty).toBe(true)
  })
})

describe('exporting a round as CSV', () => {
  test('round trips through the importer', async () => {
    const { importRoundFile, roundToCsv } = await import('../src/lib/roundImport')
    const round = {
      households: [home('a', { label: 'Chirwa, household', landmark: 'Blue gate\nby the school' }), home('b')],
      schedule: [visit('v1', 'a'), visit('v2', 'b', { reason: 'newborn', priority: 'newborn' })],
    }
    const csv = roundToCsv(round)
    const parsed = parseCsv(csv)
    expect(parsed.ok).toBe(true)

    const result = importRoundFile('round.csv', csv)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.preview.households).toEqual(round.households)
    expect(result.preview.schedule).toEqual(round.schedule)
  })
})
