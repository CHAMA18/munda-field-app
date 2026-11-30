import { describe, expect, test } from 'bun:test'
import { importRoundFile, type RoundShape } from '../src/lib/roundImport'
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

const HEADER =
  'type,id,label,head,village,householdId,time,reason,priority,distanceKm,lat,lng,summary,landmark'

const COLUMNS = HEADER.split(',')

const row = (cells: Record<string, string>) => COLUMNS.map((column) => cells[column] ?? '').join(',')

const csv = (...rows: string[]) => [HEADER, ...rows].join('\n')

const householdRow = (id: string, label: string, village: string) =>
  row({ type: 'household', id, label, head: `Head ${id}`, village, distanceKm: '1.8', lat: '-15.4', lng: '35.3' })

const visitRow = (id: string, householdId: string, time = '08:30', reason = 'anc') =>
  row({ type: 'visit', id, householdId, time, reason, priority: 'routine' })

const current: RoundShape = {
  households: [home('h-1', { label: 'Chirwa household', head: 'Head h-1' })],
  schedule: [visit('v-1', 'h-1')],
}

describe('adding a file to the round already stored', () => {
  test('keeps what is stored and adds the new rows', () => {
    const result = importRoundFile(
      'extra.csv',
      csv(householdRow('h-2', 'Phiri household', 'Ntaja'), visitRow('v-2', 'h-2', '10:00')),
      { mode: 'append', current },
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.preview.mode).toBe('append')
    expect(result.preview.households.map((row) => row.id)).toEqual(['h-1', 'h-2'])
    expect(result.preview.schedule.map((row) => row.id)).toEqual(['v-1', 'v-2'])
    expect(result.preview.skipped).toBe(0)
  })

  test('a row that already matches is skipped, not duplicated', () => {
    const result = importRoundFile(
      'extra.csv',
      csv(householdRow('h-1', 'Chirwa household', 'Chikwanda'), visitRow('v-1', 'h-1'), householdRow('h-2', 'Phiri household', 'Ntaja')),
      { mode: 'append', current },
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.preview.skipped).toBe(2)
    expect(result.preview.households).toHaveLength(2)
    expect(result.preview.schedule).toHaveLength(1)
  })

  test('reusing an id with different details is refused, not silently overwritten', () => {
    const result = importRoundFile(
      'extra.csv',
      csv(householdRow('h-1', 'Chirwa household', 'Ntaja')),
      { mode: 'append', current },
    )
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.errors[0].message).toContain('already in this round with different details')
  })

  test('a new visit can point at a household already stored, by id or by label', () => {
    const result = importRoundFile(
      'extra.csv',
      csv(visitRow('v-2', 'h-1', '14:00', 'growth'), visitRow('v-3', 'CHIRWA HOUSEHOLD', '15:00', 'illness')),
      { mode: 'append', current },
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.preview.schedule.map((row) => row.householdId)).toEqual(['h-1', 'h-1', 'h-1'])
  })

  test('replace mode does not need the stored round at all', () => {
    const result = importRoundFile('extra.csv', csv(householdRow('h-9', 'New household', 'Liwonde')))
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.preview.mode).toBe('replace')
    expect(result.preview.households.map((row) => row.id)).toEqual(['h-9'])
  })
})

describe('household ids a hand-written file leaves out', () => {
  test('an id is generated from the label and village and reported', () => {
    const result = importRoundFile(
      'round.csv',
      csv(row({ type: 'household', label: 'Nkhoma household', head: 'Alice', village: 'Liwonde', distanceKm: '2', lat: '-15', lng: '35' })),
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.preview.households[0].id).toBe('nkhoma-household-liwonde')
    expect(result.preview.warnings.join(' ')).toContain('had no household id')
  })

  test('generated ids do not collide with an id the file already uses', () => {
    const result = importRoundFile(
      'round.csv',
      csv(
        householdRow('phiri-household-ntaja', 'Phiri household', 'Ntaja'),
        row({ type: 'household', id: '', label: 'Phiri household', head: 'Mercy', village: 'Ntaja', distanceKm: '2', lat: '-15', lng: '35' }),
      ),
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.preview.households.map((row) => row.id)).toEqual(['phiri-household-ntaja', 'phiri-household-ntaja-2'])
  })
})

describe('naming a household by label', () => {
  test('a unique label resolves to its id', () => {
    const result = importRoundFile(
      'round.csv',
      csv(householdRow('h-1', 'Chirwa household', 'Chikwanda'), visitRow('v-1', 'chirwa household')),
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.preview.schedule[0].householdId).toBe('h-1')
  })

  test('a repeated label is refused with the ids to choose from', () => {
    const result = importRoundFile(
      'round.csv',
      csv(
        householdRow('h-1', 'Banda household', 'Chikwanda'),
        householdRow('h-2', 'Banda household', 'Ntaja'),
        visitRow('v-1', 'Banda household'),
      ),
    )
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.errors[0].message).toContain('matches more than one household')
    expect(result.errors[0].message).toContain('h-1')
    expect(result.errors[0].message).toContain('h-2')
  })

  test('two rows with the same label and village are flagged as a likely duplicate', () => {
    const result = importRoundFile(
      'round.csv',
      csv(
        householdRow('h-1', 'Banda household', 'Chikwanda'),
        householdRow('h-2', 'Banda household', 'Chikwanda'),
      ),
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.preview.warnings.join(' ')).toContain('look like the same household')
  })
})
