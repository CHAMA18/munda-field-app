import type { Household, ScheduledVisit } from '../types'

/**
 * The round the district assigned to one worker.
 *
 * A round is written by clinic staff and read by that worker's phone at the
 * morning sync or after a replacement is provisioned. It is one JSON payload per
 * worker: households and scheduled visits are always consistent with each other
 * because they are validated and stored together.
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

const SCHEMA = `CREATE TABLE IF NOT EXISTS round_assignments (
  clinic_id TEXT NOT NULL,
  worker_id TEXT NOT NULL,
  households TEXT NOT NULL,
  schedule TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by TEXT,
  PRIMARY KEY (clinic_id, worker_id)
)`

const schemaReady = new WeakMap<object, Promise<void>>()

async function ensureSchema(db: D1Database): Promise<void> {
  const existing = schemaReady.get(db as object)
  if (existing) return existing
  const pending = db.prepare(SCHEMA).run().then(() => undefined)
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
const keyFor = (clinicId: string, workerId: string) => `${clinicId}:${workerId}`

export interface StoredRound {
  households: Household[]
  schedule: ScheduledVisit[]
  updatedAt: string | null
  updatedBy: string | null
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
): Promise<StoredRound | null> {
  const previous = expectedUpdatedAt ? Date.parse(expectedUpdatedAt) : 0
  const updatedAt = new Date(Math.max(Date.now(), previous + 1)).toISOString()
  if (env?.DB) {
    await ensureSchema(env.DB)
    const result = await env.DB.prepare(
      `INSERT INTO round_assignments (clinic_id, worker_id, households, schedule, updated_at, updated_by)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(clinic_id, worker_id) DO UPDATE SET
         households = excluded.households,
         schedule = excluded.schedule,
         updated_at = excluded.updated_at,
         updated_by = excluded.updated_by
       WHERE ? = 1 OR round_assignments.updated_at = ?
       RETURNING updated_at`,
    )
      .bind(
        clinicId,
        workerId,
        JSON.stringify(round.households),
        JSON.stringify(round.schedule),
        updatedAt,
        updatedBy,
        expectedUpdatedAt === undefined ? 1 : 0,
        expectedUpdatedAt ?? null,
      )
      .all?.()
    if (!result?.results.length) return null
  } else {
    const key = keyFor(clinicId, workerId)
    if (expectedUpdatedAt !== undefined && expectedUpdatedAt !== (memoryRounds.get(key)?.updatedAt ?? null)) return null
    memoryRounds.set(key, { ...round, updatedAt, updatedBy })
  }
  return { ...round, updatedAt, updatedBy }
}
