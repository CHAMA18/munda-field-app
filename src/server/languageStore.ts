import { LOCALES } from '../lib/i18n'

/**
 * District review of the desk language packs.
 *
 * A pack exists once its chrome is translated, but translation is not approval:
 * a reviewer has to mark it reviewed before the field app offers it. This store
 * keeps that mark in the district database, one row per pack, with who reviewed
 * it and when. Withdrawing a review deletes the row, so a pack goes back to
 * draft everywhere on the next picker load.
 *
 * Deployments without a durable store (the serverless API, local development)
 * can name their reviewed packs in `MUNDA_REVIEWED_PACKS`; that list is read-only
 * there, exactly as `MUNDA_ROSTER` is.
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

export interface LanguageReviewEnv {
  DB?: D1Database
  MUNDA_REVIEWED_PACKS?: string
  ROSTER_READ_ONLY?: boolean
}

export interface PackReview {
  locale: string
  reviewedBy: string
  reviewedEmail: string
  /** `null` for a pack named in configuration rather than marked in a district. */
  reviewedAt: string | null
}

const schema = [
  `CREATE TABLE IF NOT EXISTS language_packs (
    locale TEXT PRIMARY KEY,
    reviewed_by TEXT NOT NULL,
    reviewed_email TEXT NOT NULL,
    reviewed_at TEXT NOT NULL
  )`,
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
  if (!result) throw new Error('Language review store is unavailable')
  return result.results
}

/** English is the source catalogue and always available; it is never "reviewed". */
export function isReviewablePack(locale: string): boolean {
  return locale !== 'en' && LOCALES.some((pack) => pack.id === locale)
}

/** Whether this deployment can record a review rather than read one. */
export function canReviewPacks(env: LanguageReviewEnv | undefined): boolean {
  return Boolean(env?.DB) && !env?.ROSTER_READ_ONLY
}

function configuredReviews(env: LanguageReviewEnv | undefined): PackReview[] {
  const named = (env?.MUNDA_REVIEWED_PACKS ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter(isReviewablePack)
  return [...new Set(named)].map((locale) => ({
    locale,
    reviewedBy: 'District configuration',
    reviewedEmail: '',
    reviewedAt: null,
  }))
}

/** Every pack a district has marked reviewed, newest mark first per pack. */
export async function listPackReviews(env: LanguageReviewEnv | undefined): Promise<PackReview[]> {
  const db = env?.DB
  if (!db) return configuredReviews(env)
  await ensureSchema(db)
  const stored = await rows(db.prepare(
    'SELECT locale, reviewed_by, reviewed_email, reviewed_at FROM language_packs ORDER BY locale',
  ))
  return stored
    .map((row) => ({
      locale: String(row.locale),
      reviewedBy: String(row.reviewed_by ?? ''),
      reviewedEmail: String(row.reviewed_email ?? ''),
      reviewedAt: typeof row.reviewed_at === 'string' ? row.reviewed_at : null,
    }))
    // A pack removed from the catalogues must not linger in the picker.
    .filter((review) => isReviewablePack(review.locale))
}

export type ReviewResult = { ok: true } | { ok: false; error: string; status: 400 | 503 }

/** Mark one pack reviewed, or withdraw the mark. */
export async function setPackReview(
  env: LanguageReviewEnv | undefined,
  locale: string,
  reviewed: boolean,
  reviewer: { name: string; email: string },
): Promise<ReviewResult> {
  if (!env?.DB) return { ok: false, status: 503, error: 'Language review requires the district database.' }
  if (!isReviewablePack(locale)) {
    return { ok: false, status: 400, error: 'That is not a language pack a district can review.' }
  }
  await ensureSchema(env.DB)
  if (reviewed) {
    await env.DB.prepare(
      `INSERT INTO language_packs (locale, reviewed_by, reviewed_email, reviewed_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(locale) DO UPDATE SET
         reviewed_by = excluded.reviewed_by,
         reviewed_email = excluded.reviewed_email,
         reviewed_at = excluded.reviewed_at`,
    ).bind(locale, reviewer.name, reviewer.email, new Date().toISOString()).run()
  } else {
    await env.DB.prepare('DELETE FROM language_packs WHERE locale = ?').bind(locale).run()
  }
  return { ok: true }
}
