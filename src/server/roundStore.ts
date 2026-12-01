import type { Household, ScheduledVisit } from '../types'

/**
 * The round the district assigned to one worker.
 *
 * A round is written by clinic staff or a district administrator and read by
 * that worker's device at the morning sync or after a replacement is
 * provisioned. It is one JSON payload per worker: households and scheduled
 * visits are always consistent with each other because they are validated and
 * stored together.
 *
 * Every write also keeps a revision, and every read of the round by a device
 * leaves a download receipt. Together they answer the two questions a district
 * asks after a push: "can we undo that?" and "has it reached the device?".
 */

interface D1Row {
  [column: string]: unknown
}

interface D1Statement {
  bind(...values: unknown[]): D1Statement
  run(): Promise<unknown>
  all?(): Promise<{ results: D1Row[] }>
}

interface D1Database {
  prepare(sql: string): D1Statement
}

export interface RoundEnv {
  DB?: D1Database
}

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS round_assignments (
    clinic_id TEXT NOT NULL,
    worker_id TEXT NOT NULL,
    households TEXT NOT NULL,
    schedule TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    updated_by TEXT,
    PRIMARY KEY (clinic_id, worker_id)
  )`,
  // One row per saved round. `revision` counts up per worker, so a desk can
  // restore "the round before this one" without knowing any ids.
  `CREATE TABLE IF NOT EXISTS round_revisions (
    clinic_id TEXT NOT NULL,
    worker_id TEXT NOT NULL,
    revision INTEGER NOT NULL,
    households TEXT NOT NULL,
    schedule TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    updated_by TEXT NOT NULL,
    action TEXT NOT NULL,
    PRIMARY KEY (clinic_id, worker_id, revision)
  )`,
  // The last time this worker's device downloaded a round, and which version.
  `CREATE TABLE IF NOT EXISTS round_downloads (
    clinic_id TEXT NOT NULL,
    worker_id TEXT NOT NULL,
    round_updated_at TEXT,
    at TEXT NOT NULL,
    PRIMARY KEY (clinic_id, worker_id)
  )`,
]

/** How many past rounds are kept per worker. Enough to undo a day's mistake. */
export const REVISION_LIMIT = 20

const schemaReady = new WeakMap<object, Promise<void>>()

async function ensureSchema(db: D1Database): Promise<void> {
  const existing = schemaReady.get(db as object)
  if (existing) return existing
  const pending = (async () => {
    for (const statement of SCHEMA) await db.prepare(statement).run()
  })()
  schemaReady.set(db as object, pending)
  try {
    await pending
  } catch (error) {
    schemaReady.delete(db as object)
    throw error
  }
}

const memoryRounds = new Map<
  string,
  { households: Household[]; schedule: ScheduledVisit[]; updatedAt: string; updatedBy: string }
>()
const memoryRevisions = new Map<string, RoundRevision[]>()
const memoryDownloads = new Map<string, RoundDownload>()
const keyFor = (clinicId: string, workerId: string) => `${clinicId}:${workerId}`

export interface StoredRound {
  households: Household[]
  schedule: ScheduledVisit[]
  updatedAt: string | null
  updatedBy: string | null
}

export type RoundAction = 'save' | 'restore'

export interface RoundRevision {
  revision: number
  at: string
  by: string
  action: RoundAction
  households: Household[]
  schedule: ScheduledVisit[]
}

/** A revision without its payload, for the list a desk reads first. */
export type RoundRevisionSummary = Omit<RoundRevision, 'households' | 'schedule'> & {
  households: number
  visits: number
}

export interface RoundDownload {
  at: string
  /** The version of the round the device received, or null when it had none. */
  roundUpdatedAt: string | null
}

export interface RoundPush extends RoundRevisionSummary {
  clinicId: string
  workerId: string
}

const EMPTY: StoredRound = { households: [], schedule: [], updatedAt: null, updatedBy: null }

export async function readRound(
  env: RoundEnv | undefined,
  clinicId: string,
  workerId: string,
): Promise<StoredRound> {
  if (env?.DB) {
    await ensureSchema(env.DB)
    const result = await env.DB.prepare(
      'SELECT households, schedule, updated_at, updated_by FROM round_assignments WHERE clinic_id = ? AND worker_id = ? LIMIT 1',
    )
      .bind(clinicId, workerId)
      .all?.()
    const row = result?.results?.[0]
    if (!row) return { ...EMPTY }
    return {
      households: JSON.parse(String(row.households)) as Household[],
      schedule: JSON.parse(String(row.schedule)) as ScheduledVisit[],
      updatedAt: String(row.updated_at),
      updatedBy: typeof row.updated_by === 'string' ? row.updated_by : null,
    }
  }
  return memoryRounds.get(keyFor(clinicId, workerId)) ?? { ...EMPTY }
}

export async function writeRound(
  env: RoundEnv | undefined,
  clinicId: string,
  workerId: string,
  round: { households: Household[]; schedule: ScheduledVisit[] },
  updatedBy: string,
  expectedUpdatedAt?: string | null,
  action: RoundAction = 'save',
): Promise<StoredRound | null> {
  const previous = expectedUpdatedAt ? Date.parse(expectedUpdatedAt) : 0
  const updatedAt = new Date(Math.max(Date.now(), previous + 1)).toISOString()
  if (env?.DB) {
    await ensureSchema(env.DB)
    // Compare first, then write. An `ON CONFLICT ... DO UPDATE ... WHERE` with a
    // bound expected revision cannot report its own outcome: SQLite's RETURNING
    // comes back empty even when the row was written, so the desk saw a conflict
    // for a save that had actually happened.
    if (expectedUpdatedAt !== undefined) {
      const current = await env.DB.prepare(
        'SELECT updated_at FROM round_assignments WHERE clinic_id = ? AND worker_id = ? LIMIT 1',
      )
        .bind(clinicId, workerId)
        .all?.()
      const row = current?.results?.[0]
      const stored = row ? String(row.updated_at) : null
      if (stored !== expectedUpdatedAt) return null
    }
    await env.DB.prepare(
      `INSERT INTO round_assignments (clinic_id, worker_id, households, schedule, updated_at, updated_by)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(clinic_id, worker_id) DO UPDATE SET
         households = excluded.households,
         schedule = excluded.schedule,
         updated_at = excluded.updated_at,
         updated_by = excluded.updated_by`,
    )
      .bind(
        clinicId,
        workerId,
        JSON.stringify(round.households),
        JSON.stringify(round.schedule),
        updatedAt,
        updatedBy,
      )
      .run()
    await appendRevision(env.DB, clinicId, workerId, {
      households: round.households,
      schedule: round.schedule,
      at: updatedAt,
      by: updatedBy,
      action,
    })
  } else {
    const key = keyFor(clinicId, workerId)
    if (expectedUpdatedAt !== undefined && expectedUpdatedAt !== (memoryRounds.get(key)?.updatedAt ?? null)) return null
    memoryRounds.set(key, { ...round, updatedAt, updatedBy })
    const revisions = memoryRevisions.get(key) ?? []
    memoryRevisions.set(key, [
      ...revisions,
      { revision: (revisions.at(-1)?.revision ?? 0) + 1, at: updatedAt, by: updatedBy, action, ...round },
    ].slice(-REVISION_LIMIT))
  }
  return { ...round, updatedAt, updatedBy }
}

async function appendRevision(
  db: D1Database,
  clinicId: string,
  workerId: string,
  revision: { households: Household[]; schedule: ScheduledVisit[]; at: string; by: string; action: RoundAction },
): Promise<void> {
  const next = await db.prepare(
    'SELECT COALESCE(MAX(revision), 0) + 1 AS next FROM round_revisions WHERE clinic_id = ? AND worker_id = ?',
  )
    .bind(clinicId, workerId)
    .all?.()
  const number = Number(next?.results?.[0]?.next ?? 1)
  await db.prepare(
    `INSERT INTO round_revisions (clinic_id, worker_id, revision, households, schedule, updated_at, updated_by, action)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      clinicId,
      workerId,
      number,
      JSON.stringify(revision.households),
      JSON.stringify(revision.schedule),
      revision.at,
      revision.by,
      revision.action,
    )
    .run()
  await db.prepare(
    'DELETE FROM round_revisions WHERE clinic_id = ? AND worker_id = ? AND revision <= ?',
  )
    .bind(clinicId, workerId, number - REVISION_LIMIT)
    .run()
}

/** Past rounds for one worker, newest first. */
export async function listRoundRevisions(
  env: RoundEnv | undefined,
  clinicId: string,
  workerId: string,
): Promise<RoundRevisionSummary[]> {
  if (env?.DB) {
    await ensureSchema(env.DB)
    const result = await env.DB.prepare(
      `SELECT revision, updated_at, updated_by, action, households, schedule
         FROM round_revisions WHERE clinic_id = ? AND worker_id = ?
        ORDER BY revision DESC LIMIT ?`,
    )
      .bind(clinicId, workerId, REVISION_LIMIT)
      .all?.()
    return (result?.results ?? []).map((row) => {
      const households = JSON.parse(String(row.households)) as Household[]
      const schedule = JSON.parse(String(row.schedule)) as ScheduledVisit[]
      return {
        revision: Number(row.revision),
        at: String(row.updated_at),
        by: String(row.updated_by),
        action: String(row.action) === 'restore' ? 'restore' : 'save',
        households: households.length,
        visits: schedule.length,
      }
    })
  }
  return (memoryRevisions.get(keyFor(clinicId, workerId)) ?? [])
    .slice()
    .reverse()
    .map(({ households, schedule, ...rest }) => ({
      ...rest,
      households: households.length,
      visits: schedule.length,
    }))
}

/** One past round, in full, ready to be written back. */
export async function readRoundRevision(
  env: RoundEnv | undefined,
  clinicId: string,
  workerId: string,
  revision: number,
): Promise<RoundRevision | null> {
  if (env?.DB) {
    await ensureSchema(env.DB)
    const result = await env.DB.prepare(
      `SELECT revision, updated_at, updated_by, action, households, schedule
         FROM round_revisions WHERE clinic_id = ? AND worker_id = ? AND revision = ? LIMIT 1`,
    )
      .bind(clinicId, workerId, revision)
      .all?.()
    const row = result?.results?.[0]
    if (!row) return null
    return {
      revision: Number(row.revision),
      at: String(row.updated_at),
      by: String(row.updated_by),
      action: String(row.action) === 'restore' ? 'restore' : 'save',
      households: JSON.parse(String(row.households)) as Household[],
      schedule: JSON.parse(String(row.schedule)) as ScheduledVisit[],
    }
  }
  const found = (memoryRevisions.get(keyFor(clinicId, workerId)) ?? []).find((row) => row.revision === revision)
  return found ?? null
}

/** Record that this worker's device fetched the round, and which version it saw. */
export async function recordRoundDownload(
  env: RoundEnv | undefined,
  clinicId: string,
  workerId: string,
  roundUpdatedAt: string | null,
): Promise<void> {
  const at = new Date().toISOString()
  if (env?.DB) {
    await ensureSchema(env.DB)
    await env.DB.prepare(
      `INSERT INTO round_downloads (clinic_id, worker_id, round_updated_at, at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(clinic_id, worker_id) DO UPDATE SET
         round_updated_at = excluded.round_updated_at,
         at = excluded.at`,
    )
      .bind(clinicId, workerId, roundUpdatedAt, at)
      .run()
    return
  }
  memoryDownloads.set(keyFor(clinicId, workerId), { at, roundUpdatedAt })
}

export async function readRoundDownload(
  env: RoundEnv | undefined,
  clinicId: string,
  workerId: string,
): Promise<RoundDownload | null> {
  if (env?.DB) {
    await ensureSchema(env.DB)
    const result = await env.DB.prepare(
      'SELECT at, round_updated_at FROM round_downloads WHERE clinic_id = ? AND worker_id = ? LIMIT 1',
    )
      .bind(clinicId, workerId)
      .all?.()
    const row = result?.results?.[0]
    if (!row) return null
    return {
      at: String(row.at),
      roundUpdatedAt: typeof row.round_updated_at === 'string' ? row.round_updated_at : null,
    }
  }
  return memoryDownloads.get(keyFor(clinicId, workerId)) ?? null
}

/**
 * Round pushes across the clinics a district administrator covers. This is the
 * audit record for round writes: who pushed which round for whom, and when.
 */
export async function listRoundPushes(
  env: RoundEnv | undefined,
  clinicIds: string[],
  limit = 25,
): Promise<RoundPush[]> {
  if (clinicIds.length === 0) return []
  if (env?.DB) {
    await ensureSchema(env.DB)
    const placeholders = clinicIds.map(() => '?').join(', ')
    const result = await env.DB.prepare(
      `SELECT clinic_id, worker_id, revision, updated_at, updated_by, action, households, schedule
         FROM round_revisions WHERE clinic_id IN (${placeholders})
        ORDER BY updated_at DESC LIMIT ?`,
    )
      .bind(...clinicIds, limit)
      .all?.()
    return (result?.results ?? []).map((row) => ({
      clinicId: String(row.clinic_id),
      workerId: String(row.worker_id),
      revision: Number(row.revision),
      at: String(row.updated_at),
      by: String(row.updated_by),
      action: String(row.action) === 'restore' ? 'restore' : 'save',
      households: (JSON.parse(String(row.households)) as Household[]).length,
      visits: (JSON.parse(String(row.schedule)) as ScheduledVisit[]).length,
    }))
  }
  const pushes: RoundPush[] = []
  for (const [key, revisions] of memoryRevisions) {
    const [clinicId, workerId] = key.split(':')
    if (!clinicIds.includes(clinicId)) continue
    for (const revision of revisions) {
      pushes.push({
        clinicId,
        workerId,
        revision: revision.revision,
        at: revision.at,
        by: revision.by,
        action: revision.action,
        households: revision.households.length,
        visits: revision.schedule.length,
      })
    }
  }
  // Two pushes in the same millisecond tie on time; the revision number
  // breaks it deterministically, so the newest write always leads.
  return pushes.sort((a, b) => b.at.localeCompare(a.at) || b.revision - a.revision).slice(0, limit)
}
