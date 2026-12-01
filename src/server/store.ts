import type { OpinionProgress, ReferralProgress, SyncRequest, SyncResponse } from '../lib/api'
import type { RecordCounts } from '../lib/admin'
import type {
  ClinicActionName,
  ClinicActionRequest,
  ClinicEscalationItem,
  ClinicItemKind,
  ClinicReferralItem,
  ReferralOutcome,
} from '../lib/clinic'
import {
  FirestoreError,
  clinicItemExists,
  firestoreMode,
  readClinicDocuments,
} from './firestore'

/**
 * District-side record keeping.
 *
 * On Cloudflare this is D1 (`env.DB`). In local development the Worker has no
 * binding, so the same calls fall back to an in-process store: the API still
 * behaves correctly, the data just does not survive a restart.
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

export interface DistrictEnv {
  DB?: D1Database
  ASSETS?: { fetch(request: Request): Promise<Response> }
  /** `1` mirrors accepted items into Firestore, `only` makes Firestore the store. */
  FIRESTORE_SYNC?: string
  /** Server-side service account JSON for enabled Firestore modes. */
  FIRESTORE_SERVICE_ACCOUNT?: string
  /** Defaults to the project in google-services.json. */
  FIREBASE_PROJECT_ID?: string
  /** JSON roster keyed by email; see src/server/roster.ts. */
  MUNDA_ROSTER?: string
  /** Reviewed language packs for deployments with no durable review store. */
  MUNDA_REVIEWED_PACKS?: string
  NAPSTER_API_KEY?: string
  NAPSTER_AGENT_ID?: string
  NAPSTER_FIELD_AGENT_ID?: string
  NAPSTER_CLINIC_AGENT_ID?: string
  NAPSTER_VIDEO_AGENT_ID?: string
  /** Serverless deployments without a durable override store use configuration. */
  ROSTER_READ_ONLY?: boolean
  /** `1` refuses sync and escalation calls without a valid App Check token. */
  APP_CHECK_REQUIRED?: string
  /** Optional comma-separated app ids allowed by App Check. */
  APP_CHECK_APP_IDS?: string
  /** Days to keep transport receipts. Defaults to 90. */
  RETENTION_DAYS?: string
}

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS visits (
     id TEXT PRIMARY KEY,
     clinic_id TEXT NOT NULL,
     worker_id TEXT NOT NULL,
     household_id TEXT NOT NULL,
     household_label TEXT,
     village TEXT,
     reason TEXT,
     completed_at TEXT,
     summary TEXT,
     payload TEXT,
     walk_in INTEGER NOT NULL DEFAULT 0,
     received_at TEXT NOT NULL
   )`,
  `CREATE TABLE IF NOT EXISTS referrals (
     id TEXT PRIMARY KEY,
     clinic_id TEXT NOT NULL,
     worker_id TEXT NOT NULL,
     visit_id TEXT,
     household_id TEXT,
     household_label TEXT,
     village TEXT,
     distance_km REAL,
     location TEXT,
     danger_sign TEXT,
     urgency TEXT,
     note TEXT,
     status TEXT NOT NULL,
     created_at TEXT,
     received_at TEXT NOT NULL
   )`,
  `CREATE TABLE IF NOT EXISTS escalations (
     id TEXT PRIMARY KEY,
     clinic_id TEXT NOT NULL,
     worker_id TEXT NOT NULL,
     visit_id TEXT,
     household_id TEXT,
     summary TEXT,
     flags TEXT,
     answer TEXT,
     created_at TEXT,
     answered_at TEXT NOT NULL
   )`,
  // One row per thing the triage desk did to an item. Keeping the actions
  // separate means the queue works against tables that already exist, and the
  // history of who claimed and acknowledged a case is never overwritten.
  `CREATE TABLE IF NOT EXISTS clinic_actions (
     id TEXT PRIMARY KEY,
     clinic_id TEXT NOT NULL,
     kind TEXT NOT NULL,
     item_id TEXT NOT NULL,
     action TEXT NOT NULL,
     nurse TEXT,
     note TEXT,
     at TEXT NOT NULL
   )`,
  // One receipt per device-minted item id. This is what makes a resend safe:
  // the same item id can be sent again after a dropped signal, and gets its
  // original acknowledgement back instead of becoming a second record.
  `CREATE TABLE IF NOT EXISTS sync_items (
     clinic_id TEXT NOT NULL,
     kind TEXT NOT NULL,
     item_id TEXT NOT NULL,
     batch_id TEXT,
     received_at TEXT NOT NULL,
     receipt TEXT,
     PRIMARY KEY (clinic_id, kind, item_id)
   )`,
  // One row per worker device. A pending wipe means the clinic reported the
  // device lost: the device erases itself at its next contact, and the
  // district refuses its syncs until then. The wipe is per device, not per
  // account, so revoking the login and wiping the phone are separate acts.
  `CREATE TABLE IF NOT EXISTS device_flags (
     clinic_id TEXT NOT NULL,
     worker_id TEXT NOT NULL,
     wipe_pending INTEGER NOT NULL DEFAULT 0,
     updated_at TEXT NOT NULL,
     PRIMARY KEY (clinic_id, worker_id)
   )`,
]

const schemaReady = new WeakMap<object, Promise<void>>()

/**
 * Columns added after a table first shipped. A visit's unassigned flag is the
 * first, so a database created before it needs the column added; SQLite refuses
 * a duplicate column, which is exactly the signal that it is already there.
 */
const MIGRATIONS = ['ALTER TABLE visits ADD COLUMN walk_in INTEGER NOT NULL DEFAULT 0']

async function ensureSchema(db: D1Database): Promise<void> {
  const existing = schemaReady.get(db as object)
  if (existing) return existing
  const pending = (async () => {
    for (const statement of SCHEMA) {
      await db.prepare(statement).run()
    }
    for (const statement of MIGRATIONS) {
      try {
        await db.prepare(statement).run()
      } catch {
        // Already migrated.
      }
    }
  })()
  schemaReady.set(db as object, pending)
  try {
    await pending
  } catch (error) {
    schemaReady.delete(db as object)
    throw error
  }
}

export async function readDistrictActivity(
  db: D1Database,
  clinicId: string,
  from: string | null,
  until: string | null,
): Promise<{ counts: RecordCounts; lastAcceptedAt: string | null }> {
  await ensureSchema(db)
  const collections = { visits: 'received_at', referrals: 'received_at', escalations: 'answered_at' } as const
  const results = await Promise.all(Object.entries(collections).map(async ([table, field]) => {
    const result = await db.prepare(
      `SELECT COUNT(CASE WHEN (?1 IS NULL OR ${field} >= ?1) AND (?2 IS NULL OR ${field} < ?2) THEN 1 END) AS total,
              MAX(${field}) AS latest FROM ${table} WHERE clinic_id = ?3`,
    ).bind(from, until, clinicId).all?.()
    const row = result?.results[0]
    if (!row || typeof row.total !== 'number') throw new Error('District record counts are unavailable')
    return { total: row.total, latest: typeof row.latest === 'string' ? row.latest : null }
  }))
  const [visits, referrals, escalations] = results
  return {
    counts: { visits: visits.total, referrals: referrals.total, escalations: escalations.total },
    lastAcceptedAt: results.flatMap(({ latest }) => latest ? [latest] : []).sort().at(-1) ?? null,
  }
}

export interface ClinicActionRecord {
  id: string
  clinicId: string
  kind: ClinicItemKind
  itemId: string
  action: ClinicActionName
  nurse: string
  note: string
  at: string
}

const lastPrune = new WeakMap<object, number>()

/**
 * Transport receipts expire. Desk actions carry the case history and stay with it.
 */
export async function pruneDistrict(env: DistrictEnv): Promise<void> {
  const days = Math.max(1, Number(env.RETENTION_DAYS) || 90)
  const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString()

  if (!env.DB) {
    for (const [key, row] of memory.syncItems) {
      if (row.receivedAt < cutoff) memory.syncItems.delete(key)
    }
    return
  }

  const previous = lastPrune.get(env.DB as object) ?? 0
  if (Date.now() - previous < 60 * 60 * 1000) return
  lastPrune.set(env.DB as object, Date.now())

  await ensureSchema(env.DB)
  await env.DB.prepare('DELETE FROM sync_items WHERE received_at < ?').bind(cutoff).run()
}

const memory = {
  visits: new Map<string, Record<string, unknown>>(),
  referrals: new Map<string, Record<string, unknown>>(),
  escalations: new Map<string, Record<string, unknown>>(),
  actions: [] as ClinicActionRecord[],
  syncItems: new Map<string, SyncReceiptRow>(),
  deviceFlags: new Map<string, DeviceFlag>(),
}

export interface DeviceFlag {
  clinicId: string
  workerId: string
  wipePending: boolean
}

const deviceKey = (clinicId: string, workerId: string) => `${clinicId}:${workerId}`

/** Set or cancel the pending wipe for one worker's device. */
export async function setDeviceWipe(
  env: DistrictEnv,
  clinicId: string,
  workerId: string,
  wipe: boolean,
): Promise<DeviceFlag> {
  const flag: DeviceFlag = { clinicId, workerId, wipePending: wipe }
  if (!env.DB) {
    memory.deviceFlags.set(deviceKey(clinicId, workerId), flag)
    return flag
  }
  const db = env.DB
  await ensureSchema(db)
  await db
    .prepare(
      `INSERT INTO device_flags (clinic_id, worker_id, wipe_pending, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT (clinic_id, worker_id) DO UPDATE SET
         wipe_pending = excluded.wipe_pending,
         updated_at = excluded.updated_at`,
    )
    .bind(clinicId, workerId, wipe ? 1 : 0, new Date().toISOString())
    .run()
  return flag
}

export async function readDeviceWipe(
  env: DistrictEnv,
  clinicId: string,
  workerId: string,
): Promise<DeviceFlag | null> {
  if (!env.DB) return memory.deviceFlags.get(deviceKey(clinicId, workerId)) ?? null
  const db = env.DB
  await ensureSchema(db)
  const result = await db
    .prepare('SELECT wipe_pending FROM device_flags WHERE clinic_id = ? AND worker_id = ?')
    .bind(clinicId, workerId)
    .all?.()
  const row = result?.results?.[0]
  if (!row) return null
  return { clinicId, workerId, wipePending: Number(row.wipe_pending) === 1 }
}

export async function listDeviceWipes(env: DistrictEnv, clinicId: string): Promise<DeviceFlag[]> {
  if (!env.DB) {
    return [...memory.deviceFlags.values()].filter((row) => row.clinicId === clinicId)
  }
  const db = env.DB
  await ensureSchema(db)
  const result = await db
    .prepare('SELECT worker_id, wipe_pending FROM device_flags WHERE clinic_id = ?')
    .bind(clinicId)
    .all?.()
  return (result?.results ?? []).map((row) => ({
    clinicId,
    workerId: text(row.worker_id),
    wipePending: Number(row.wipe_pending) === 1,
  }))
}

export async function persistSync(
  env: DistrictEnv,
  request: SyncRequest,
  response: SyncResponse,
): Promise<void> {
  const answerById = new Map(response.escalations.map((row) => [row.id, row]))
  const ackById = new Map(response.referrals.map((row) => [row.id, row]))
  const receivedAt = response.receivedAt

  if (!env.DB) {
    const owner = { clinicId: request.clinicId, workerId: request.workerId }
    for (const visit of request.visits) {
      if (!memory.visits.has(visit.id)) memory.visits.set(visit.id, { ...visit, ...owner, receivedAt })
    }
    for (const referral of request.referrals) {
      if (!memory.referrals.has(referral.id)) {
        memory.referrals.set(referral.id, { ...referral, ...owner, receivedAt })
      }
    }
    for (const escalation of request.escalations) {
      if (!memory.escalations.has(escalation.id)) {
        memory.escalations.set(escalation.id, {
          ...escalation,
          ...owner,
          receivedAt,
          answer: answerById.get(escalation.id)?.answer ?? null,
        })
      }
    }
    return
  }

  const db = env.DB
  await ensureSchema(db)

  for (const visit of request.visits) {
    await db
      .prepare(
        `INSERT OR IGNORE INTO visits
         (id, clinic_id, worker_id, household_id, household_label, village, reason, completed_at, summary, payload, walk_in, received_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        visit.id,
        request.clinicId,
        request.workerId,
        visit.householdId,
        null,
        null,
        visit.reason,
        visit.completedAt,
        visit.summary,
        JSON.stringify(visit.answers),
        visit.walkIn ? 1 : 0,
        receivedAt,
      )
      .run()
  }

  for (const referral of request.referrals) {
    const ack = ackById.get(referral.id)
    await db
      .prepare(
        `INSERT OR IGNORE INTO referrals
         (id, clinic_id, worker_id, visit_id, household_id, household_label, village, distance_km, location, danger_sign, urgency, note, status, created_at, received_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        referral.id,
        request.clinicId,
        request.workerId,
        referral.visitId,
        referral.householdId,
        null,
        null,
        referral.distanceKm,
        null,
        referral.dangerSign,
        referral.urgency,
        referral.note,
        ack?.status ?? 'received',
        referral.createdAt,
        ack?.receivedAt ?? receivedAt,
      )
      .run()
  }

  for (const escalation of request.escalations) {
    const answered = answerById.get(escalation.id)
    await db
      .prepare(
        `INSERT OR IGNORE INTO escalations
         (id, clinic_id, worker_id, visit_id, household_id, summary, flags, answer, created_at, answered_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        escalation.id,
        request.clinicId,
        request.workerId,
        escalation.visitId,
        escalation.householdId,
        escalation.summary,
        JSON.stringify(escalation.flags),
        JSON.stringify(answered?.answer ?? null),
        escalation.createdAt,
        answered?.answeredAt ?? receivedAt,
      )
      .run()
  }
}

/* ------------------------------------------------------------------ */
/*  Clinic inbox                                                       */
/* ------------------------------------------------------------------ */

const text = (value: unknown, fallback = ''): string =>
  typeof value === 'string' ? value : value == null ? fallback : String(value)

/**
 * The clinic resolves the household from the district's own list, using the id
 * the device sent. This build has no household register of its own yet, so the
 * id is shown as-is: the district never learns a name or landmark from the
 * device, and the desk never invents one.
 */
function householdDisplay(householdId: string) {
  return {
    householdLabel: householdId,
    village: '',
    location: '',
  }
}

const amount = (value: unknown): number | null => {
  if (value == null) return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

interface Folded {
  reviewer: ClinicEscalationItem['reviewer']
  answeredBy: string | null
  claimedAt: string | null
  claimedBy: string | null
  acknowledgedAt: string | null
  ackNote: string | null
  arrivedAt: string | null
  answeredAt: string | null
  answerNote: string | null
  outcome: ReferralOutcome | null
  outcomeNote: string | null
  outcomeAt: string | null
}

const REFERRAL_OUTCOME_CODES = new Set<string>(['seen', 'treated', 'referred_on', 'other'])

/** The outcome action carries its code and note as JSON, the way `assign` does. */
function parseOutcomeNote(note: string): { outcome: ReferralOutcome; note: string } | null {
  try {
    const parsed = JSON.parse(note) as { outcome?: unknown; note?: unknown }
    if (typeof parsed.outcome !== 'string' || !REFERRAL_OUTCOME_CODES.has(parsed.outcome)) return null
    return {
      outcome: parsed.outcome as ReferralOutcome,
      note: typeof parsed.note === 'string' ? parsed.note : '',
    }
  } catch {
    return null
  }
}

/** The newest state of one item, folded from its action history. */
function foldActions(actions: ClinicActionRecord[]): Folded {
  const folded: Folded = {
    reviewer: null,
    answeredBy: null,
    claimedAt: null,
    claimedBy: null,
    acknowledgedAt: null,
    ackNote: null,
    arrivedAt: null,
    answeredAt: null,
    answerNote: null,
    outcome: null,
    outcomeNote: null,
    outcomeAt: null,
  }

  for (const action of actions) {
    switch (action.action) {
      case 'claim':
        folded.claimedAt = action.at
        folded.claimedBy = action.nurse
        break
      case 'assign':
        folded.reviewer = JSON.parse(action.note) as Folded['reviewer']
        folded.claimedAt = action.at
        folded.claimedBy = folded.reviewer?.name ?? null
        break
      case 'acknowledge':
        folded.acknowledgedAt = action.at
        folded.ackNote = action.note || null
        folded.claimedAt ??= action.at
        folded.claimedBy ??= action.nurse
        break
      case 'arrive':
        folded.arrivedAt = action.at
        folded.claimedAt ??= action.at
        folded.claimedBy ??= action.nurse
        break
      case 'outcome': {
        // The newest outcome wins, so a correction replaces the first record.
        const parsed = parseOutcomeNote(action.note)
        if (parsed) {
          folded.outcome = parsed.outcome
          folded.outcomeNote = parsed.note || null
          folded.outcomeAt = action.at
        }
        folded.claimedAt ??= action.at
        folded.claimedBy ??= action.nurse
        break
      }
      case 'answer':
        folded.answeredAt = action.at
        folded.answeredBy = action.nurse
        folded.answerNote = action.note || null
        folded.claimedAt ??= action.at
        folded.claimedBy ??= action.nurse
        break
    }
  }

  return folded
}

function groupActions(actions: ClinicActionRecord[]) {
  const grouped = new Map<string, ClinicActionRecord[]>()
  for (const action of actions) {
    const key = `${action.kind}:${action.itemId}`
    const list = grouped.get(key) ?? []
    list.push(action)
    grouped.set(key, list)
  }
  return grouped
}

async function readActions(env: DistrictEnv, clinicId: string): Promise<ClinicActionRecord[]> {
  if (!env.DB) return memory.actions.filter((action) => action.clinicId === clinicId)
  const db = env.DB
  await ensureSchema(db)
  const result = await db
    .prepare(
      `SELECT id, clinic_id, kind, item_id, action, nurse, note, at
         FROM clinic_actions WHERE clinic_id = ? ORDER BY rowid ASC`,
    )
    .bind(clinicId)
    .all?.()

  return (result?.results ?? []).map((row) => ({
    id: text(row.id),
    clinicId: text(row.clinic_id, clinicId),
    kind: text(row.kind) as ClinicItemKind,
    itemId: text(row.item_id),
    action: text(row.action) as ClinicActionName,
    nurse: text(row.nurse),
    note: text(row.note),
    at: text(row.at),
  }))
}

export interface ClinicQueueRows {
  referrals: ClinicReferralItem[]
  escalations: ClinicEscalationItem[]
}

/**
 * The households this worker has already completed, for the assistant's round
 * read. `null` when the district has no record store at all — a demo deployment
 * — because "not done" and "unknown" are different answers to give a model.
 */
export async function listCompletedHouseholds(
  env: DistrictEnv, clinicId: string, workerId: string,
): Promise<string[] | null> {
  if (!env.DB) return null
  await ensureSchema(env.DB)
  const result = await env.DB.prepare(
    'SELECT DISTINCT household_id FROM visits WHERE clinic_id = ? AND worker_id = ? AND completed_at IS NOT NULL',
  ).bind(clinicId, workerId).all?.()
  return (result?.results ?? []).map((row) => text(row.household_id))
}

export async function listFieldProgress(
  env: DistrictEnv, clinicId: string, workerId: string, token?: string,
): Promise<{ referrals: ReferralProgress[]; opinions: OpinionProgress[] }> {
  const collections = ['referrals', 'escalations'] as const
  const ownedIds = (rows: Record<string, unknown>[]) =>
    rows.filter((row) => row.workerId === workerId).map((row) => text(row.id))
  let ids: string[][]
  if (firestoreMode(env) === 'only') {
    if (!token) throw new FirestoreError(503, 'Firestore authentication is unavailable')
    const documents = await readClinicDocuments(env, token, clinicId)
    ids = collections.map((collection) => ownedIds(documents[collection]))
  } else if (env.DB) {
    const db = env.DB
    await ensureSchema(db)
    ids = await Promise.all(collections.map(async (table) => {
      const rows = await db.prepare(`SELECT id FROM ${table} WHERE clinic_id = ? AND worker_id = ?`)
        .bind(clinicId, workerId).all?.()
      return (rows?.results ?? []).map((row) => text(row.id))
    }))
  } else {
    ids = collections.map((collection) =>
      ownedIds([...memory[collection].values()].filter((row) => row.clinicId === clinicId)))
  }
  const [referralIds, escalationIds] = ids
  const actions = groupActions(await readActions(env, clinicId))
  return {
    referrals: referralIds.flatMap((id) => {
      const history = actions.get(`referral:${id}`)
      if (!history) return []
      const { claimedAt, claimedBy, acknowledgedAt, ackNote, arrivedAt, outcome, outcomeNote, outcomeAt } = foldActions(history)
      return [{ id, nurse: claimedBy, claimedAt, acknowledgedAt, ackNote, arrivedAt, outcome, outcomeNote, outcomeAt }]
    }),
    opinions: escalationIds.flatMap((id) => {
      const history = actions.get(`escalation:${id}`)
      if (!history) return []
      const { reviewer, answeredBy, answeredAt, answerNote } = foldActions(history)
      const reply = answeredBy && answeredAt && answerNote
        ? { note: answerNote, by: answeredBy, at: answeredAt }
        : null
      return [{ id, reviewer: reviewer?.name ?? null, reply }]
    }),
  }
}

/** Everything the triage desk has to look at, oldest first within each stage. */
export async function listClinicQueue(
  env: DistrictEnv,
  clinicId: string,
  accessToken?: string,
): Promise<ClinicQueueRows> {
  const actions = groupActions(await readActions(env, clinicId))

  // In `only` mode the district reads the authorized clinic's documents from Firestore.
  if (firestoreMode(env) === 'only') {
    if (!accessToken) throw new FirestoreError(503, 'Firestore authentication is unavailable')
    return listFirestoreQueue(env, accessToken, clinicId, actions)
  }

  const referrals: ClinicReferralItem[] = []
  const escalations: ClinicEscalationItem[] = []

  if (!env.DB) {
    for (const value of memory.referrals.values()) {
      const row = value
      if (row.clinicId !== clinicId) continue
      const id = text(row.id)
      if (!id) continue
      referrals.push(referralItem(row, foldActions(actions.get(`referral:${id}`) ?? [])))
    }

    for (const value of memory.escalations.values()) {
      const row = value
      if (row.clinicId !== clinicId) continue
      const id = text(row.id)
      if (!id) continue
      escalations.push(escalationItem(row, foldActions(actions.get(`escalation:${id}`) ?? [])))
    }
  } else {
    const db = env.DB
    await ensureSchema(db)

    const referralRows = await db
      .prepare(
        `SELECT id, visit_id, household_id, distance_km, danger_sign,
                urgency, note, created_at, received_at
           FROM referrals WHERE clinic_id = ? ORDER BY received_at ASC`,
      )
      .bind(clinicId)
      .all?.()

    for (const row of referralRows?.results ?? []) {
      const id = text(row.id)
      const folded = foldActions(actions.get(`referral:${id}`) ?? [])
      referrals.push({
        kind: 'referral',
        id,
        visitId: text(row.visit_id) || null,
        ...householdDisplay(text(row.household_id)),
        distanceKm: amount(row.distance_km),
        dangerSign: text(row.danger_sign),
        urgency: text(row.urgency, 'same-day'),
        note: text(row.note),
        createdAt: text(row.created_at) || null,
        receivedAt: text(row.received_at) || null,
        stage: folded.arrivedAt
          ? 'arrived'
          : folded.acknowledgedAt
            ? 'acknowledged'
            : folded.claimedAt
              ? 'claimed'
              : 'new',
        nurse: folded.claimedBy,
        claimedAt: folded.claimedAt,
        acknowledgedAt: folded.acknowledgedAt,
        ackNote: folded.ackNote,
        arrivedAt: folded.arrivedAt,
        outcome: folded.outcome,
        outcomeNote: folded.outcomeNote,
        outcomeAt: folded.outcomeAt,
      })
    }

    const escalationRows = await db
      .prepare(
        `SELECT id, visit_id, summary, flags, answer, created_at, answered_at
           FROM escalations WHERE clinic_id = ? ORDER BY answered_at ASC`,
      )
      .bind(clinicId)
      .all?.()

    for (const row of escalationRows?.results ?? []) {
      const id = text(row.id)
      const folded = foldActions(actions.get(`escalation:${id}`) ?? [])
      let simulated: ClinicEscalationItem['simulated'] = null
      try {
        simulated = row.answer ? (JSON.parse(text(row.answer)) as ClinicEscalationItem['simulated']) : null
      } catch {
        simulated = null
      }
      const flags = (() => {
        try {
          const parsed = JSON.parse(text(row.flags, '[]'))
          return Array.isArray(parsed) ? (parsed as string[]) : []
        } catch {
          return []
        }
      })()

      escalations.push({
        kind: 'escalation',
        id,
        visitId: text(row.visit_id) || null,
        summary: text(row.summary),
        flags,
        createdAt: text(row.created_at) || null,
        receivedAt: text(row.answered_at) || null,
        stage: folded.answeredAt ? 'answered' : folded.claimedAt ? 'claimed' : 'new',
        nurse: folded.claimedBy,
        answeredAt: folded.answeredAt,
        answerNote: folded.answerNote,
        reviewer: folded.reviewer,
        claimedAt: folded.claimedAt,
        simulated,
      })
    }
  }

  return orderQueue(referrals, escalations)
}

/** The queue shape a desk item takes, whether it came from memory or Firestore. */
function referralItem(row: Record<string, unknown>, folded: Folded): ClinicReferralItem {
  return {
    kind: 'referral',
    id: text(row.id),
    visitId: text(row.visitId) || null,
    ...householdDisplay(text(row.householdId)),
    distanceKm: amount(row.distanceKm),
    dangerSign: text(row.dangerSign),
    urgency: text(row.urgency, 'same-day'),
    note: text(row.note),
    createdAt: text(row.createdAt) || null,
    receivedAt: text(row.receivedAt) || null,
    stage: folded.arrivedAt
      ? 'arrived'
      : folded.acknowledgedAt
        ? 'acknowledged'
        : folded.claimedAt
          ? 'claimed'
          : 'new',
    nurse: folded.claimedBy,
    claimedAt: folded.claimedAt,
    acknowledgedAt: folded.acknowledgedAt,
    ackNote: folded.ackNote,
    arrivedAt: folded.arrivedAt,
    outcome: folded.outcome,
    outcomeNote: folded.outcomeNote,
    outcomeAt: folded.outcomeAt,
  }
}

function escalationItem(row: Record<string, unknown>, folded: Folded): ClinicEscalationItem {
  return {
    kind: 'escalation',
    id: text(row.id),
    visitId: text(row.visitId) || null,
    summary: text(row.summary),
    flags: Array.isArray(row.flags) ? (row.flags as string[]) : [],
    createdAt: text(row.createdAt) || null,
    receivedAt: text(row.receivedAt) || null,
    stage: folded.answeredAt ? 'answered' : folded.claimedAt ? 'claimed' : 'new',
    nurse: folded.claimedBy,
    answeredAt: folded.answeredAt,
    answerNote: folded.answerNote,
    reviewer: folded.reviewer,
    claimedAt: folded.claimedAt,
    simulated: (row.answer as ClinicEscalationItem['simulated']) ?? null,
  }
}

/** The desk queue read from Firestore in `FIRESTORE_SYNC=only`. */
async function listFirestoreQueue(
  env: DistrictEnv,
  accessToken: string,
  clinicId: string,
  actions: Map<string, ClinicActionRecord[]>,
): Promise<ClinicQueueRows> {
  const documents = await readClinicDocuments(env, accessToken, clinicId)

  const referrals = documents.referrals.map((row) =>
    referralItem(row, foldActions(actions.get(`referral:${text(row.id)}`) ?? [])),
  )
  const escalations = documents.escalations.map((row) =>
    escalationItem(row, foldActions(actions.get(`escalation:${text(row.id)}`) ?? [])),
  )

  return orderQueue(referrals, escalations)
}

/** Newest work in each stage: unclaimed first, immediate before same-day. */
function orderQueue(
  referrals: ClinicReferralItem[],
  escalations: ClinicEscalationItem[],
): ClinicQueueRows {
  const stageRank: Record<string, number> = {
    new: 0,
    claimed: 1,
    acknowledged: 2,
    answered: 2,
    arrived: 3,
  }
  const urgencyRank = (urgency: string) => (urgency === 'immediate' ? 0 : 1)

  referrals.sort(
    (a, b) =>
      stageRank[a.stage] - stageRank[b.stage] ||
      urgencyRank(a.urgency) - urgencyRank(b.urgency) ||
      (a.receivedAt ?? '').localeCompare(b.receivedAt ?? ''),
  )
  escalations.sort(
    (a, b) =>
      stageRank[a.stage] - stageRank[b.stage] ||
      (a.receivedAt ?? '').localeCompare(b.receivedAt ?? ''),
  )

  return { referrals, escalations }
}

async function itemExists(
  env: DistrictEnv,
  clinicId: string,
  kind: ClinicItemKind,
  id: string,
  accessToken?: string,
): Promise<boolean> {
  if (firestoreMode(env) === 'only') {
    if (!accessToken) return false
    return clinicItemExists(
      env,
      accessToken,
      clinicId,
      kind === 'referral' ? 'referrals' : 'escalations',
      id,
    )
  }
  if (!env.DB) {
    const collection = kind === 'referral' ? memory.referrals : memory.escalations
    return collection.get(id)?.clinicId === clinicId
  }
  const db = env.DB
  await ensureSchema(db)
  const table = kind === 'referral' ? 'referrals' : 'escalations'
  const result = await db
    .prepare(`SELECT id FROM ${table} WHERE id = ? AND clinic_id = ?`)
    .bind(id, clinicId)
    .all?.()
  return (result?.results.length ?? 0) > 0
}

export type ClinicActionOutcome =
  | { ok: true }
  | { ok: false; status: 404 | 409; error: string }

/** Records one inbox action, enforcing the order the desk works in. */
export async function recordClinicAction(
  env: DistrictEnv,
  clinicId: string,
  input: ClinicActionRequest,
  accessToken?: string,
): Promise<ClinicActionOutcome> {
  if (!(await itemExists(env, clinicId, input.kind, input.id, accessToken))) {
    return { ok: false, status: 404, error: 'That item is not in this clinic queue' }
  }

  const actions = (await readActions(env, clinicId)).filter(
    (action) => action.kind === input.kind && action.itemId === input.id,
  )
  const current = foldActions(actions)
  if (input.kind === 'escalation') {
    if (current.answeredAt) return { ok: false, status: 409, error: 'That case has already been answered' }
    if (input.action === 'answer' && (!current.reviewer || current.reviewer.email !== input.actorEmail)) {
      return { ok: false, status: 409, error: 'Only the assigned reviewer can answer this case' }
    }
    if (input.action === 'claim' && current.reviewer && current.reviewer.email !== input.actorEmail) {
      return { ok: false, status: 409, error: 'This case already has an assigned reviewer' }
    }
  }

  if (input.action === 'arrive') {
    if (!current.acknowledgedAt) {
      return {
        ok: false,
        status: 409,
        error: 'Acknowledge the referral with a note before marking it arrived',
      }
    }
    if (current.arrivedAt) {
      return { ok: false, status: 409, error: 'That referral is already marked arrived' }
    }
  }

  if (input.action === 'outcome') {
    if (input.kind !== 'referral' || !current.arrivedAt) {
      return {
        ok: false,
        status: 409,
        error: 'Record the outcome only after the referral is marked arrived',
      }
    }
    if (!parseOutcomeNote(input.note ?? '')) {
      return { ok: false, status: 409, error: 'Choose a valid outcome for this referral' }
    }
  }

  if (input.kind === 'referral' && input.action === 'claim' && current.claimedBy && current.claimedBy !== input.nurse) {
    return { ok: false, status: 409, error: `Already claimed by ${current.claimedBy}` }
  }

  const record: ClinicActionRecord = {
    id: crypto.randomUUID(),
    clinicId,
    kind: input.kind,
    itemId: input.id,
    action: input.reviewer ? 'assign' : input.action,
    nurse: input.nurse,
    note: input.reviewer ? JSON.stringify(input.reviewer) : (input.note ?? '').trim().slice(0, 600),
    at: new Date().toISOString(),
  }

  if (!env.DB) {
    memory.actions.push(record)
    return { ok: true }
  }

  const db = env.DB
  await ensureSchema(db)
  // A reassignment and an answer cannot both commit from the same state.
  const result = await db
    .prepare(
      `INSERT INTO clinic_actions (id, clinic_id, kind, item_id, action, nurse, note, at)
       SELECT ?, ?, ?, ?, ?, ?, ?, ?
       WHERE COALESCE((SELECT id FROM clinic_actions
         WHERE clinic_id = ? AND kind = ? AND item_id = ? ORDER BY rowid DESC LIMIT 1), '') = ?
       RETURNING id`,
    )
    .bind(
      record.id,
      record.clinicId,
      record.kind,
      record.itemId,
      record.action,
      record.nurse,
      record.note,
      record.at,
      clinicId,
      input.kind,
      input.id,
      actions.at(-1)?.id ?? '',
    )
    .all?.()
  return result?.results.length ? { ok: true }
    : { ok: false, status: 409, error: 'Someone updated this case. Refresh the queue and try again.' }
}

/* ------------------------------------------------------------------ */
/*  Idempotent sync receipts                                           */
/* ------------------------------------------------------------------ */

export type SyncItemKind = 'visit' | 'referral' | 'escalation'

export interface SyncReceiptRow {
  kind: SyncItemKind
  itemId: string
  clinicId: string
  workerId: string
  batchId: string
  receivedAt: string
  /** JSON: the acknowledgement the device should keep for this item. */
  receipt: string
}

const receiptKey = (clinicId: string, kind: SyncItemKind, itemId: string) =>
  `${clinicId}:${kind}:${itemId}`

/**
 * The receipt already stored for these device-minted ids, if any. A hit means
 * the item reached the district before — even if the device never heard back.
 */
const syncTables = { visit: 'visits', referral: 'referrals', escalation: 'escalations' } as const

export async function findSyncReceipts(
  env: DistrictEnv,
  kind: SyncItemKind,
  itemIds: string[],
): Promise<Map<string, SyncReceiptRow>> {
  const found = new Map<string, SyncReceiptRow>()
  if (!itemIds.length) return found
  const table = syncTables[kind]
  if (!env.DB) {
    for (const itemId of itemIds) {
      const item = memory[table].get(itemId)
      if (!item) continue
      const clinicId = text(item.clinicId)
      const row = memory.syncItems.get(receiptKey(clinicId, kind, itemId))
      found.set(itemId, row ?? {
        kind, itemId, clinicId, workerId: text(item.workerId),
        batchId: '', receivedAt: text(item.receivedAt), receipt: '{}',
      })
    }
    return found
  }

  const db = env.DB
  await ensureSchema(db)
  // Record ownership is permanent even when a transport receipt has expired.
  const receivedColumn = kind === 'escalation' ? 'answered_at' : 'received_at'
  for (let start = 0; start < itemIds.length; start += 90) {
    const ids = itemIds.slice(start, start + 90)
    const placeholders = ids.map(() => '?').join(',')
    const result = await db.prepare(
      `SELECT item.id, item.clinic_id, item.worker_id, r.batch_id,
              COALESCE(r.received_at, item.${receivedColumn}) AS received_at, r.receipt
         FROM ${table} item LEFT JOIN sync_items r
           ON r.clinic_id = item.clinic_id AND r.item_id = item.id AND r.kind = ?
        WHERE item.id IN (${placeholders})`,
    ).bind(kind, ...ids).all?.()
    if (!result) throw new Error('Sync ownership lookup is unavailable')
    for (const row of result.results) {
      const itemId = text(row.id)
      found.set(itemId, {
        kind, itemId, clinicId: text(row.clinic_id), workerId: text(row.worker_id),
        batchId: text(row.batch_id), receivedAt: text(row.received_at), receipt: text(row.receipt, '{}'),
      })
    }
  }
  return found
}

export async function rememberSyncReceipts(
  env: DistrictEnv,
  clinicId: string,
  rows: SyncReceiptRow[],
): Promise<void> {
  if (rows.length === 0) return

  if (!env.DB) {
    for (const row of rows) {
      const key = receiptKey(clinicId, row.kind, row.itemId)
      if (!memory.syncItems.has(key)) memory.syncItems.set(key, row)
    }
    return
  }

  const db = env.DB
  await ensureSchema(db)
  for (const row of rows) {
    await db
      .prepare(
        `INSERT OR IGNORE INTO sync_items (clinic_id, kind, item_id, batch_id, received_at, receipt)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .bind(clinicId, row.kind, row.itemId, row.batchId, row.receivedAt, row.receipt)
      .run()
  }
}
