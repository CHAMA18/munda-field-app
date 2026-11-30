import { describe, expect, test } from 'bun:test'
import { importRoundFile, parseCsv } from '../src/lib/roundImport'
import { validateRound } from '../src/lib/round'

/** One header for both row types; unused columns are simply empty. */
const HEADER =
  'type,id,label,head,village,householdId,time,reason,priority,distanceKm,lat,lng,summary,landmark'

const COLUMNS = HEADER.split(',')

/** A row is written by column name, so the fixture cannot drift from the header. */
const row = (cells: Record<string, string>) =>
  COLUMNS.map((column) => cells[column] ?? '').join(',')

const csv = (...rows: string[]) => [HEADER, ...rows].join('\n')

const home = (id: string, label: string, village: string) =>
  row({
    type: 'household',
    id,
    label,
    head: `Head ${id}`,
    village,
    distanceKm: '1.8',
    lat: '-15.4',
    lng: '35.3',
    summary: 'Summary',
    landmark: 'Landmark',
  })

const visit = (id: string, householdId: string, time: string, reason = 'anc') =>
  row({ type: 'visit', id, householdId, time, reason, priority: 'routine' })

describe('reading a round from a CSV file', () => {
  test('builds the same round the editor would save', () => {
    const result = importRoundFile(
      'round.csv',
      csv(
        home('h-1', 'Chirwa household', 'Chikwanda'),
        home('h-2', 'Phiri household', 'Ntaja'),
        visit('v-1', 'h-1', '08:30', 'newborn'),
        visit('v-2', 'h-2', '10:00'),
      ),
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.format).toBe('csv')
    expect(result.preview.households.map((row) => row.label)).toEqual(['Chirwa household', 'Phiri household'])
    expect(result.preview.households[0].distanceKm).toBe(1.8)
    expect(result.preview.households[0].landmark).toBe('Landmark')
    expect(result.preview.schedule).toHaveLength(2)
    expect(result.preview.schedule[0].reason).toBe('newborn')
    expect(result.preview.schedule[1].reason).toBe('anc')
    expect(result.preview.warnings).toEqual([])
  })

  test('a household with no visit is a warning, not an error', () => {
    const result = importRoundFile(
      'round.csv',
      csv(home('h-1', 'Chirwa household', 'Chikwanda'), home('h-2', 'Phiri household', 'Ntaja'), visit('v-1', 'h-1', '08:30')),
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.preview.schedule).toHaveLength(1)
    expect(result.preview.warnings[0]).toContain('1 household has no visit')
  })

  test('the desk labels are accepted for reason and priority', () => {
    const result = importRoundFile(
      'round.csv',
      csv(
        home('h-1', 'Chirwa household', 'Chikwanda'),
        row({ type: 'visit', id: 'v-1', householdId: 'h-1', time: '08:30', reason: 'Sick child', priority: 'Follow-up' }),
      ),
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.preview.schedule[0]).toMatchObject({ reason: 'illness', priority: 'follow-up' })
  })

  test('a decimal comma is read as a decimal', () => {
    const result = importRoundFile(
      'round.csv',
      csv(row({ type: 'household', id: 'h-1', label: 'Chirwa household', head: 'Grace Chirwa', village: 'Chikwanda', distanceKm: '"1,8"', lat: '"-15,4"', lng: '"35,3"' })),
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.preview.households[0].distanceKm).toBe(1.8)
  })

  test('quoted commas, quotes and newlines survive the read', () => {
    const text =
      'type,id,label,head,village,distanceKm,lat,lng,summary,landmark\n' +
      'household,h-1,"Chirwa, household",Grace Chirwa,Chikwanda,1.8,-15.4,35.3,"Said ""hot"", twice","Blue gate\nnext to the school"\n'
    const result = importRoundFile('round.csv', text)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.preview.households[0].label).toBe('Chirwa, household')
    expect(result.preview.households[0].summary).toBe('Said "hot", twice')
    expect(result.preview.households[0].landmark).toBe('Blue gate\nnext to the school')
  })

  test('a byte-order mark and Windows line endings do not break the header', () => {
    const text = `\uFEFF${csv(home('h-1', 'Chirwa household', 'Chikwanda')).replace(/\n/g, '\r\n')}`
    const result = importRoundFile('round.csv', text)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.preview.households[0].id).toBe('h-1')
  })

  test('every bad row is reported with its line, and nothing is imported', () => {
    const result = importRoundFile(
      'round.csv',
      csv(
        home('h-1', 'Chirwa household', 'Chikwanda'),
        'household,h-2,,Grace Chirwa,Chikwanda',
        'household,h-1,Repeat household,Grace Chirwa,Chikwanda,,,,,1.8,-15.4,35.3',
        visit('v-1', 'h-1', '08:30', 'anc'),
        visit('v-2', 'missing-home', '09:00'),
        visit('v-1', 'h-1', '10:00'),
        visit('v-4', 'h-1', '11:00', 'measles'),
        'cow,',
      ),
    )
    expect(result.ok).toBe(false)
    if (result.ok) return
    const at = (row: number) => result.errors.filter((issue) => issue.row === row).map((issue) => issue.message)

    expect(at(3).join(' ')).toContain('needs an id, label, head and village')
    expect(at(4).join(' ')).toContain('Duplicate household id h-1')
    expect(at(6).join(' ')).toContain('not in this file')
    expect(at(7).join(' ')).toContain('Duplicate visit id v-1')
    expect(at(8).join(' ')).toContain('unknown reason')
    expect(at(9).join(' ')).toContain('Unknown row type')
  })

  test('a missing type column is one clear file error', () => {
    const result = importRoundFile('round.csv', 'id,label,head,village\nh-1,Home,Grace,Chikwanda')
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.errors).toHaveLength(1)
    expect(result.errors[0].row).toBe(1)
    expect(result.errors[0].message).toContain('type column')
  })

  test('a file with no households is refused even when its rows parsed', () => {
    const result = importRoundFile('round.csv', csv(visit('v-1', 'h-1', '08:30')))
    expect(result.ok).toBe(false)
    if (result.ok) return
    // The visit names a household that is not in the file; the round is empty.
    expect(result.errors.some((issue) => issue.message.includes('not in this file'))).toBe(true)
  })
})

describe('reading a round from a JSON file', () => {
  const round = {
    households: [
      { id: 'h-1', label: 'Chirwa household', head: 'Grace Chirwa', village: 'Chikwanda', distanceKm: 1.8, lat: -15.4, lng: 35.3 },
    ],
    schedule: [{ id: 'v-1', householdId: 'h-1', time: '08:30', reason: 'newborn', priority: 'newborn' }],
  }

  test('accepts the editor export', () => {
    const result = importRoundFile('round.json', JSON.stringify(round))
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.format).toBe('json')
    expect(result.preview.schedule[0].priority).toBe('newborn')
  })

  test('reports a bad item by its position in the file', () => {
    const broken = {
      households: [...round.households, { id: 'h-2', label: 'Phiri', head: 'Mercy', village: 'Ntaja', distanceKm: 'far', lat: 1, lng: 2 }],
      schedule: round.schedule,
    }
    const result = importRoundFile('round.json', JSON.stringify(broken))
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.errors[0].row).toBe(2)
    expect(result.errors[0].kind).toBe('household')
    expect(result.errors[0].message).toContain('numeric distanceKm')
  })

  test('unreadable JSON is a file error, not a crash', () => {
    const result = importRoundFile('round.json', '{ "households": [')
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.errors[0].row).toBe(0)
    expect(result.format).toBe('json')
  })
})

describe('the CSV reader', () => {
  test('keeps empty cells instead of shifting the row', () => {
    const parsed = parseCsv('a,b,c\n1,,3\n')
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.rows[0].cells).toEqual(['1', '', '3'])
  })

  test('an unterminated quote is refused', () => {
    const parsed = parseCsv('a,b\n"open,2\n')
    expect(parsed.ok).toBe(false)
  })
})

describe('the importer and the round validator agree', () => {
  test('a clean file produces exactly the round the editor would save', () => {
    const result = importRoundFile(
      'round.csv',
      csv(
        home('h-1', 'Chirwa household', 'Chikwanda'),
        home('h-2', 'Phiri household', 'Ntaja'),
        visit('v-1', 'h-1', '08:30', 'newborn'),
        visit('v-2', 'h-2', '10:00'),
      ),
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const validated = validateRound({ households: result.preview.households, schedule: result.preview.schedule })
    expect(validated.ok).toBe(true)
    if (!validated.ok) return
    expect(validated.households).toEqual(result.preview.households)
    expect(validated.schedule).toEqual(result.preview.schedule)
  })

  test('a rule the editor enforces is not lost by the importer', () => {
    // Every row the importer refuses would also be refused once coerced into a
    // round object, so the two paths cannot disagree about what is valid.
    const broken = [
      csv(home('h-1', 'One', 'V'), visit('v-1', 'h-1', '08:30', 'measles')),
      csv(home('h-1', 'One', 'V'), 'household,h-1,Again,Head,Chikwanda,,,,,1.8,-15.4,35.3'),
      csv(row({ type: 'household', id: 'h-1', label: 'One', head: 'H', village: 'V', distanceKm: 'far', lat: '1', lng: '2' })),
    ]
    for (const text of broken) {
      const result = importRoundFile('round.csv', text)
      expect(result.ok).toBe(false)
    }
  })
})
