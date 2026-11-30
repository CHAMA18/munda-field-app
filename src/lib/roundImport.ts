import type { Household, ScheduledVisit } from '../types'
import { readHousehold, readScheduledVisit } from './round'

/**
 * Importing a round from a file, for the district round editor.
 *
 * One importer for both formats, and the same per-row readers the editor and
 * the server use (`readHousehold`, `readScheduledVisit`), so a rule cannot
 * differ between typing a round, importing one and saving one. Every problem
 * is reported with the row it came from; nothing is written until the whole
 * file is clean.
 *
 * A file can either replace a round or add to it. In append mode a row that
 * matches what is already stored is skipped rather than duplicated, and a row
 * that reuses an id with different details is an error, so a second tranche of
 * households can be pushed without silently rewriting the first.
 */

export type RowKind = 'file' | 'household' | 'visit'

export interface ImportIssue {
  /** 1-based CSV line (the header is line 1), or 1-based item in JSON. 0 for the file. */
  row: number
  kind: RowKind
  message: string
}

export type RoundShape = { households: Household[]; schedule: ScheduledVisit[] }

export type ImportMode = 'replace' | 'append'

export interface ImportOptions {
  mode?: ImportMode
  /** The round already stored for this worker; append mode merges into it. */
  current?: RoundShape
}

export interface RoundImportPreview extends RoundShape {
  mode: ImportMode
  /** Valid but worth a second look. */
  warnings: string[]
  /** Rows that already matched the stored round, so they were left alone. */
  skipped: number
}

export type RoundImportFormat = 'csv' | 'json'

export type RoundImportResult =
  | { ok: true; format: RoundImportFormat; preview: RoundImportPreview }
  | { ok: false; format: RoundImportFormat; errors: ImportIssue[] }

/** The columns a CSV round is read from. `type` says which half a row is. */
export const ROUND_CSV_COLUMNS = {
  household: ['id', 'label', 'head', 'village', 'houseNo', 'distanceKm', 'lat', 'lng', 'phoneTail', 'summary', 'child', 'childAge', 'landmark'],
  visit: ['id', 'householdId', 'time', 'reason', 'priority'],
} as const

export const ROUND_CSV_REQUIRED = {
  household: ['id', 'label', 'head', 'village', 'distanceKm', 'lat', 'lng'],
  visit: ['id', 'householdId', 'time', 'reason', 'priority'],
} as const

/**
 * Spreadsheet writers type what the desk shows ("Antenatal"), not the stored
 * code ("anc"). Both are accepted and the importer stores the code, so the
 * round it produces is exactly the round the editor would save.
 */
const REASON_ALIASES: Record<string, string> = {
  anc: 'anc',
  antenatal: 'anc',
  'ante-natal': 'anc',
  newborn: 'newborn',
  growth: 'growth',
  'growth monitoring': 'growth',
  illness: 'illness',
  sick: 'illness',
  'sick child': 'illness',
}

const PRIORITY_ALIASES: Record<string, string> = {
  routine: 'routine',
  'follow-up': 'follow-up',
  followup: 'follow-up',
  'follow up': 'follow-up',
  newborn: 'newborn',
}

const alias = (table: Record<string, string>, value: string): string =>
  table[value.trim().toLowerCase()] ?? value.trim().toLowerCase()

const MAX_ERRORS = 60

interface CsvRecord {
  line: number
  cells: string[]
}

type CsvParse =
  | { ok: true; header: CsvRecord; rows: CsvRecord[] }
  | { ok: false; error: string }

/** RFC 4180 with quoted newlines: enough for a spreadsheet export, no more. */
export function parseCsv(text: string): CsvParse {
  const source = text.replace(/^\uFEFF/, '')
  const records: CsvRecord[] = []
  let cells: string[] = []
  let field = ''
  let quoted = false
  let line = 1
  let recordLine = 1

  for (let index = 0; index < source.length; index += 1) {
    const char = source[index]
    if (quoted) {
      if (char === '"') {
        if (source[index + 1] === '"') {
          field += '"'
          index += 1
        } else {
          quoted = false
        }
      } else {
        if (char === '\n') line += 1
        field += char
      }
      continue
    }
    if (char === '"') {
      quoted = true
      continue
    }
    if (char === ',') {
      cells.push(field)
      field = ''
      continue
    }
    if (char === '\r') continue
    if (char === '\n') {
      cells.push(field)
      records.push({ line: recordLine, cells })
      cells = []
      field = ''
      line += 1
      recordLine = line
      continue
    }
    field += char
  }

  if (quoted) return { ok: false, error: 'The file ends inside a quoted value.' }
  if (field !== '' || cells.length > 0) {
    cells.push(field)
    records.push({ line: recordLine, cells })
  }

  const rows = records.filter((record) => record.cells.some((cell) => cell.trim() !== ''))
  if (rows.length === 0) return { ok: false, error: 'The file is empty.' }
  const [header, ...body] = rows
  return { ok: true, header, rows: body }
}

const cell = (record: CsvRecord, index: Map<string, number>, name: string): string => {
  // Header names are compared case-insensitively; column names stay camelCase
  // here because that is the shape the round object uses.
  const at = index.get(name.toLowerCase())
  if (at === undefined) return ''
  return (record.cells[at] ?? '').trim()
}

const numberCell = (record: CsvRecord, index: Map<string, number>, name: string): number => {
  const raw = cell(record, index, name)
  if (!raw) return Number.NaN
  // A spreadsheet may write 1,8 in some locales; accept the decimal comma only
  // when there is no dot, so a thousands separator cannot be misread.
  const normalised = raw.includes('.') ? raw : raw.replace(',', '.')
  return Number(normalised)
}

/**
 * Read a district round from a CSV or JSON file. File extension is a hint, not
 * a rule: JSON is recognised by its first character, anything else is CSV.
 */
export function importRoundFile(
  fileName: string,
  text: string,
  options: ImportOptions = {},
): RoundImportResult {
  const trimmed = text.replace(/^\uFEFF/, '').trimStart()
  if (!trimmed) {
    return { ok: false, format: 'csv', errors: [{ row: 0, kind: 'file', message: 'The file is empty.' }] }
  }

  if (/\.json$/i.test(fileName) || trimmed.startsWith('{')) {
    return importJson(text, options)
  }
  return importCsv(text, options)
}

function importJson(text: string, options: ImportOptions): RoundImportResult {
  let parsed: unknown
  try {
    parsed = JSON.parse(text.replace(/^\uFEFF/, ''))
  } catch {
    return {
      ok: false,
      format: 'json',
      errors: [{ row: 0, kind: 'file', message: 'That file is not valid JSON.' }],
    }
  }
  if (!parsed || typeof parsed !== 'object') {
    return { ok: false, format: 'json', errors: [{ row: 0, kind: 'file', message: 'Expected a round object.' }] }
  }
  const body = parsed as { households?: unknown; schedule?: unknown }
  if (!Array.isArray(body.households) || !Array.isArray(body.schedule)) {
    return {
      ok: false,
      format: 'json',
      errors: [
        {
          row: 0,
          kind: 'file',
          message: 'A round needs a households array and a schedule array.',
        },
      ],
    }
  }

  const result = buildRound(
    body.households.map((value, index) => ({ value, row: index + 1 })),
    body.schedule.map((value, index) => ({ value, row: index + 1 })),
    options,
  )
  return { ...result, format: 'json' }
}

function importCsv(text: string, options: ImportOptions): RoundImportResult {
  const parsed = parseCsv(text)
  if (!parsed.ok) {
    return { ok: false, format: 'csv', errors: [{ row: 0, kind: 'file', message: parsed.error }] }
  }

  const index = new Map<string, number>()
  parsed.header.cells.forEach((name, at) => index.set(name.trim().toLowerCase(), at))
  if (!index.has('type')) {
    return {
      ok: false,
      format: 'csv',
      errors: [
        {
          row: parsed.header.line,
          kind: 'file',
          message: 'The header needs a type column: household or visit on each row.',
        },
      ],
    }
  }

  const households: { value: Record<string, unknown>; row: number }[] = []
  const visits: { value: Record<string, unknown>; row: number }[] = []
  const errors: ImportIssue[] = []

  for (const record of parsed.rows) {
    const type = cell(record, index, 'type').toLowerCase()
    if (type === 'household' || type === 'house') {
      households.push({
        row: record.line,
        value: {
          id: cell(record, index, 'id'),
          label: cell(record, index, 'label'),
          head: cell(record, index, 'head'),
          village: cell(record, index, 'village'),
          houseNo: cell(record, index, 'houseNo'),
          distanceKm: numberCell(record, index, 'distanceKm'),
          lat: numberCell(record, index, 'lat'),
          lng: numberCell(record, index, 'lng'),
          phoneTail: cell(record, index, 'phoneTail'),
          summary: cell(record, index, 'summary'),
          child: cell(record, index, 'child'),
          childAge: cell(record, index, 'childAge'),
          landmark: cell(record, index, 'landmark'),
        },
      })
      continue
    }
    if (type === 'visit') {
      visits.push({
        row: record.line,
        value: {
          id: cell(record, index, 'id'),
          householdId: cell(record, index, 'householdId'),
          time: cell(record, index, 'time'),
          reason: alias(REASON_ALIASES, cell(record, index, 'reason')),
          priority: alias(PRIORITY_ALIASES, cell(record, index, 'priority')),
        },
      })
      continue
    }
    errors.push({
      row: record.line,
      kind: 'file',
      message: type
        ? `Unknown row type “${type}” — use household or visit.`
        : 'This row has no type — use household or visit.',
    })
  }

  if (households.length === 0 && visits.length === 0 && errors.length === 0) {
    return { ok: false, format: 'csv', errors: [{ row: 0, kind: 'file', message: 'The file has no rows.' }] }
  }

  // Row-type problems do not stop the rest of the file being checked: a district
  // team fixing a file wants every problem in one pass, not one per attempt.
  const built = buildRound(households, visits, options)
  if (!built.ok) {
    return { ok: false, format: 'csv', errors: cap([...errors, ...built.errors]) }
  }
  if (errors.length > 0) return { ok: false, format: 'csv', errors: cap(errors) }
  return { ok: true, format: 'csv', preview: built.preview }
}

type Built = { ok: true; preview: RoundImportPreview } | { ok: false; errors: ImportIssue[] }

const HOUSEHOLD_KEYS = [
  'label', 'head', 'village', 'houseNo', 'distanceKm', 'lat', 'lng',
  'phoneTail', 'summary', 'child', 'childAge', 'landmark',
] as const

const sameHousehold = (a: Household, b: Household): boolean =>
  HOUSEHOLD_KEYS.every((key) => (a[key] ?? '') === (b[key] ?? ''))

const sameVisit = (a: ScheduledVisit, b: ScheduledVisit): boolean =>
  a.householdId === b.householdId && a.time === b.time && a.reason === b.reason && a.priority === b.priority

/** A readable, stable seed for an id when the file leaves one out. */
const slug = (value: string): string =>
  value
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)

const nextId = (base: string, taken: Set<string>): string => {
  const seed = base || 'household'
  if (!taken.has(seed)) return seed
  for (let suffix = 2; suffix < 1000; suffix += 1) {
    const candidate = `${seed}-${suffix}`
    if (!taken.has(candidate)) return candidate
  }
  return `${seed}-${crypto.randomUUID().slice(0, 8)}`
}

function buildRound(
  rawHouseholds: { value: unknown; row: number }[],
  rawVisits: { value: unknown; row: number }[],
  options: ImportOptions = {},
): Built {
  const mode: ImportMode = options.mode ?? 'replace'
  const current: RoundShape = options.current ?? { households: [], schedule: [] }
  const currentHomes = new Map(current.households.map((home) => [home.id, home]))
  const currentVisits = new Map(current.schedule.map((visit) => [visit.id, visit]))

  const errors: ImportIssue[] = []
  const warnings: string[] = []
  const generated: string[] = []
  let skipped = 0

  const taken = new Set(currentHomes.keys())
  const fileHomes: Household[] = []
  const fileById = new Map<string, { home: Household; row: number }>()
  const seenHomes = new Map<string, number>()

  for (const { value, row } of rawHouseholds) {
    const raw = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>
    const givenId = typeof raw.id === 'string' ? raw.id.trim() : ''
    let id = givenId
    if (!id) {
      const base = [slug(String(raw.label ?? '')), slug(String(raw.village ?? ''))]
        .filter(Boolean)
        .join('-')
      id = nextId(base || `household-${row}`, taken)
      generated.push(`Row ${row} had no household id; it was given “${id}”. Visits to it must use that id.`)
    }

    const parsed = readHousehold({ ...raw, id })
    if (!parsed.ok) {
      errors.push({ row, kind: 'household', message: parsed.error })
      continue
    }
    const home = parsed.value
    const first = seenHomes.get(home.id)
    if (first !== undefined) {
      errors.push({
        row,
        kind: 'household',
        message: `Duplicate household id ${home.id} (already on row ${first}).`,
      })
      continue
    }
    seenHomes.set(home.id, row)
    taken.add(home.id)

    const existing = currentHomes.get(home.id)
    if (mode === 'append' && existing) {
      if (sameHousehold(existing, home)) {
        skipped += 1
        continue
      }
      errors.push({
        row,
        kind: 'household',
        message: `Household ${home.id} is already in this round with different details. Switch to replace, or change the id.`,
      })
      continue
    }

    fileById.set(home.id, { home, row })
    fileHomes.push(home)
  }

  const labels = new Map<string, string[]>()
  const rememberLabel = (home: Household) => {
    const key = home.label.trim().toLowerCase()
    if (!key) return
    labels.set(key, [...(labels.get(key) ?? []), home.id])
  }
  fileHomes.forEach(rememberLabel)
  if (mode === 'append') current.households.forEach(rememberLabel)

  /** A visit may name a household by id or, for hand-written files, by its label. */
  const resolveHome = (value: string): { id: string } | { message: string } => {
    if (fileById.has(value)) return { id: value }
    if (mode === 'append' && currentHomes.has(value)) return { id: value }
    const matches = [...new Set(labels.get(value.trim().toLowerCase()) ?? [])]
    if (matches.length === 1) return { id: matches[0] }
    if (matches.length > 1) {
      return { message: `“${value}” matches more than one household (${matches.join(', ')}). Use the household id.` }
    }
    return {
      message: mode === 'append'
        ? `Household ${value} is in neither this file nor this round.`
        : `Household ${value} is not in this file.`,
    }
  }

  const schedule: ScheduledVisit[] = []
  const seenVisits = new Map<string, number>()

  for (const { value, row } of rawVisits) {
    const raw = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>
    const target = typeof raw.householdId === 'string' ? raw.householdId.trim() : ''
    const resolved = resolveHome(target)
    if ('message' in resolved) {
      const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : `on row ${row}`
      errors.push({ row, kind: 'visit', message: `Visit ${id}: ${resolved.message}` })
      continue
    }

    const parsed = readScheduledVisit({ ...raw, householdId: resolved.id })
    if (!parsed.ok) {
      errors.push({ row, kind: 'visit', message: parsed.error })
      continue
    }
    const visit = parsed.value
    const first = seenVisits.get(visit.id)
    if (first !== undefined) {
      errors.push({
        row,
        kind: 'visit',
        message: `Duplicate visit id ${visit.id} (already on row ${first}).`,
      })
      continue
    }
    seenVisits.set(visit.id, row)

    const existing = currentVisits.get(visit.id)
    if (mode === 'append' && existing) {
      if (sameVisit(existing, visit)) {
        skipped += 1
        continue
      }
      errors.push({
        row,
        kind: 'visit',
        message: `Visit ${visit.id} is already in this round with different details. Switch to replace, or change the id.`,
      })
      continue
    }

    schedule.push(visit)
  }

  const households = mode === 'append' ? [...current.households, ...fileHomes] : fileHomes
  const mergedSchedule = mode === 'append' ? [...current.schedule, ...schedule] : schedule

  if (households.length > 300) {
    errors.push({ row: 0, kind: 'file', message: 'A round is limited to 300 households.' })
  }
  if (mergedSchedule.length > 500) {
    errors.push({ row: 0, kind: 'file', message: 'A round is limited to 500 visits.' })
  }
  if (errors.length > 0) return { ok: false, errors: cap(errors) }
  if (households.length === 0) {
    return {
      ok: false,
      errors: [{ row: 0, kind: 'file', message: 'The file has no households, so there is nothing to visit.' }],
    }
  }

  warnings.push(...generated)

  // Two rows that agree on label and village are almost certainly one home
  // entered twice, which is how a household ends up visited twice.
  const looks = new Map<string, number[]>()
  for (const { home, row } of fileById.values()) {
    const key = `${home.label.trim().toLowerCase()}|${home.village.trim().toLowerCase()}`
    looks.set(key, [...(looks.get(key) ?? []), row])
  }
  for (const rows of looks.values()) {
    if (rows.length > 1) {
      warnings.push(`Rows ${rows.join(', ')} look like the same household (same label and village). Check for a duplicate.`)
    }
  }

  const visited = new Set(mergedSchedule.map((visit) => visit.householdId))
  const unvisited = households.filter((household) => !visited.has(household.id))
  if (unvisited.length > 0) {
    warnings.push(
      `${unvisited.length} household${unvisited.length === 1 ? ' has' : 's have'} no visit in this round and will be downloaded without one.`,
    )
  }

  return { ok: true, preview: { mode, households, schedule: mergedSchedule, warnings, skipped } }
}

function cap(errors: ImportIssue[]): ImportIssue[] {
  if (errors.length <= MAX_ERRORS) return errors
  return [
    ...errors.slice(0, MAX_ERRORS),
    {
      row: 0,
      kind: 'file',
      message: `${errors.length - MAX_ERRORS} more problems were not listed. Fix these rows and import again.`,
    },
  ]
}

/* ------------------------------------------------------------------ export */

/** One header for both row types; unused columns are empty. */
const CSV_EXPORT_HEADER = [
  'type', 'id', 'label', 'head', 'village', 'houseNo', 'distanceKm', 'lat', 'lng',
  'phoneTail', 'summary', 'child', 'childAge', 'landmark',
  'householdId', 'time', 'reason', 'priority',
] as const

const csvCell = (value: unknown): string => {
  const text = value === null || value === undefined ? '' : String(value)
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

/**
 * A file a district team can edit: the round as it stands, in the same format
 * the importer reads. Reasons are written as codes so a round trip is lossless;
 * the importer accepts the desk's labels too.
 */
export function roundToCsv(round: RoundShape): string {
  const lines: string[] = [CSV_EXPORT_HEADER.join(',')]
  for (const home of round.households) {
    const cells: Record<string, unknown> = {
      type: 'household',
      id: home.id,
      label: home.label,
      head: home.head,
      village: home.village,
      houseNo: home.houseNo,
      distanceKm: home.distanceKm,
      lat: home.lat,
      lng: home.lng,
      phoneTail: home.phoneTail,
      summary: home.summary,
      child: home.child ?? '',
      childAge: home.childAge ?? '',
      landmark: home.landmark,
    }
    lines.push(CSV_EXPORT_HEADER.map((column) => csvCell(cells[column])).join(','))
  }
  for (const visit of round.schedule) {
    const cells: Record<string, unknown> = {
      type: 'visit',
      id: visit.id,
      householdId: visit.householdId,
      time: visit.time,
      reason: visit.reason,
      priority: visit.priority,
    }
    lines.push(CSV_EXPORT_HEADER.map((column) => csvCell(cells[column])).join(','))
  }
  return `${lines.join('\r\n')}\r\n`
}

/** The problem list as a file, so it can be fixed in the spreadsheet it came from. */
export function issuesToCsv(errors: ImportIssue[]): string {
  const lines = ['row,kind,message', ...errors.map((issue) => [issue.row, issue.kind, issue.message].map(csvCell).join(','))]
  return `${lines.join('\r\n')}\r\n`
}
