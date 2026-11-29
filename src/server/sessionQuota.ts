import type { RosterEnv } from './rosterStore'

/**
 * The durable Napster session quota, one counter per account per district day.
 *
 * The in-isolate limiter in front of the district API stops a burst inside a
 * single 60-second window, but it forgets everything when the isolate is
 * recycled and it is keyed on the caller's address. This store is the district's
 * own record: every session that actually reaches Napster is written down here,
 * so the allowance holds across isolates, deploys and devices, and an
 * administrator can see who has spent theirs.
 *
 * A session is reserved before the upstream call and released again if the call
 * fails, so a refused key or a timeout never burns someone's allowance.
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

export interface SessionQuotaEnv extends RosterEnv {
  /** Sessions per account per day; unset or invalid means the default. */
  NAPSTER_DAILY_SESSIONS?: string
}

export const DEFAULT_DAILY_SESSIONS = 40

/** The district's day boundary: allowances reset at midnight in Blantyre. */
const SESSION_ZONE = 'Africa/Blantyre'
const RETENTION_DAYS = 30

const dayFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: SESSION_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

/** The district day an instant falls in, as `YYYY-MM-DD`. */
export function sessionDay(at: Date = new Date()): string {
  return dayFormat.format(at)
}

export function dailySessionLimit(env: SessionQuotaEnv | undefined): number {
  const raw = Number(env?.NAPSTER_DAILY_SESSIONS)
  return Number.isSafeInteger(raw) && raw > 0 && raw <= 1000 ? raw : DEFAULT_DAILY_SESSIONS
}

const schema = [
  `CREATE TABLE IF NOT EXISTS napster_sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT NOT NULL,
    channel TEXT NOT NULL,
    day TEXT NOT NULL,
    at TEXT NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS napster_sessions_account_day ON napster_sessions(email, day)',
]

const schemaReady = new WeakMap<D1Database, Promise<void>>()

async function ensureSchema(db: D1Database): Promise<void> {
  const existing = schemaReady.get(db)
  if (existing) return existing
  const pending = (async () => {
    for (const statement of schema) await db.prepare(statement).run()
  })()
  schemaReady.set(db, pending)
  try {
    await pending
  } catch (error) {
    schemaReady.delete(db)
    throw error
  }
}

async function rows(statement: D1Statement): Promise<D1Row[]> {
  const result = await statement.all?.()
  if (!result) throw new Error('Session store is unavailable')
  return result.results
}

async function usedToday(db: D1Database, email: string, day: string): Promise<number> {
  const [row] = await rows(db.prepare(
    'SELECT COUNT(*) AS used FROM napster_sessions WHERE email = ? AND day = ?',
  ).bind(email, day))
  return Number(row?.used ?? 0)
}

export type SessionReservation =
  | { ok: true; id: number; used: number; limit: number; day: string }
  | { ok: false; used: number; limit: number; day: string }

/**
 * Take one session from the account's daily allowance. Returns `null` when no
 * district database is bound, which leaves the deployment on the in-isolate
 * limiter alone.
 *
 * The insert carries its own allowance check, so two requests arriving together
 * cannot both take the last session.
 */
export async function reserveSession(
  env: SessionQuotaEnv | undefined,
  email: string,
  channel: 'chat' | 'video',
): Promise<SessionReservation | null> {
  const db = env?.DB
  if (!db) return null
  await ensureSchema(db)

  const key = email.trim().toLowerCase()
  const day = sessionDay()
  const limit = dailySessionLimit(env)
  const [inserted] = await rows(db.prepare(
    `INSERT INTO napster_sessions (email, channel, day, at)
     SELECT ?, ?, ?, ?
      WHERE (SELECT COUNT(*) FROM napster_sessions WHERE email = ? AND day = ?) < ?
     RETURNING id`,
  ).bind(key, channel, day, new Date().toISOString(), key, day, limit))

  if (inserted) {
    // Working history, not a clinical record: old rows are pruned on the way in.
    const retained = sessionDay(new Date(Date.now() - RETENTION_DAYS * 86_400_000))
    await db.prepare('DELETE FROM napster_sessions WHERE day < ?').bind(retained).run().catch(() => {})
    return { ok: true, id: Number(inserted.id), used: await usedToday(db, key, day), limit, day }
  }
  return { ok: false, used: await usedToday(db, key, day), limit, day }
}

/** A reservation the caller must either keep or hand back. */
export type SessionClaim =
  | { ok: true; id: number | null }
  | { ok: false; id: null; error: string }

/** Take one session from the account's allowance, with the refusal ready to send. */
export async function claimSession(
  env: SessionQuotaEnv | undefined,
  email: string,
  channel: 'chat' | 'video',
): Promise<SessionClaim> {
  const reservation = await reserveSession(env, email, channel)
  if (!reservation) return { ok: true, id: null }
  if (!reservation.ok) {
    return {
      ok: false,
      id: null,
      error: `Today’s assistant sessions are used up for this account (${reservation.used} of ${reservation.limit}). It resets at midnight.`,
    }
  }
  return { ok: true, id: reservation.id }
}

/** Give back a reservation whose upstream session never opened. */
export async function releaseSession(env: SessionQuotaEnv | undefined, id: number | null): Promise<void> {
  if (id === null) return
  await env?.DB?.prepare('DELETE FROM napster_sessions WHERE id = ?').bind(id).run()
}

export interface SessionUsageAccount {
  email: string
  used: number
  lastAt: string | null
}

export interface SessionUsage {
  day: string
  limit: number
  total: number
  accounts: SessionUsageAccount[]
}

/**
 * Today's usage per account, for the district panel. `null` when no database is
 * bound, so the caller can say so plainly instead of showing an empty list.
 */
export async function sessionUsageToday(env: SessionQuotaEnv | undefined): Promise<SessionUsage | null> {
  const db = env?.DB
  if (!db) return null
  await ensureSchema(db)
  const day = sessionDay()
  const rowsUsed = await rows(db.prepare(
    'SELECT email, COUNT(*) AS used, MAX(at) AS last_at FROM napster_sessions WHERE day = ? GROUP BY email',
  ).bind(day))
  const accounts = rowsUsed
    .map((row) => ({
      email: String(row.email),
      used: Number(row.used),
      lastAt: typeof row.last_at === 'string' ? row.last_at : null,
    }))
    .sort((a, b) => b.used - a.used || a.email.localeCompare(b.email))
  return {
    day,
    limit: dailySessionLimit(env),
    total: accounts.reduce((sum, account) => sum + account.used, 0),
    accounts,
  }
}
