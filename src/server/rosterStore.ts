import { accountForEmail, rosterEntries, type ClinicRosterAccount, type RosterAccount } from './roster'
import type { Identity } from './auth'
import type { AdminAuditEvent, AdminChange } from '../lib/admin'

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

export interface RosterEnv {
  DB?: D1Database
  MUNDA_ROSTER?: string
  /** Serverless deployments without a durable override store use configuration. */
  ROSTER_READ_ONLY?: boolean
  /**
   * `1` lets a local demo edit the roster without a database. Demo only: the
   * Vite dev middleware sets it, and the Worker never does, so a deployment
   * without D1 keeps refusing roster writes instead of forgetting them.
   */
  MUNDA_DEMO_ROSTER?: string
}

/** Whether this deployment can hold a roster change at all. */
export function rosterWritable(env: RosterEnv | undefined): boolean {
  if (!env || env.ROSTER_READ_ONLY) return false
  return Boolean(env.DB) || env.MUNDA_DEMO_ROSTER === '1'
}

interface AccountState {
  email: string
  active: boolean
  revokedBefore: string | null
  updatedAt: string | null
  revision: number
}

export type DistrictAccount = RosterAccount & AccountState
type ClinicDistrictAccount = ClinicRosterAccount & AccountState
export type Administrator = Extract<DistrictAccount, { role: 'admin' }>
type AccessManager = Extract<DistrictAccount, { role: 'admin' | 'clinic' }>
type Failure = { ok: false; error: string; status: 400 | 403 | 404 | 409 }
type ChangeResult<T = DistrictAccount> = { ok: true; account: T } | Failure

const schema = [
  // Legacy access overrides still apply until an account has a history event.
  `CREATE TABLE IF NOT EXISTS roster_accounts (
    clinic_id TEXT NOT NULL, email TEXT NOT NULL, account TEXT NOT NULL,
    active INTEGER NOT NULL, revoked_before TEXT, updated_at TEXT NOT NULL,
    PRIMARY KEY (clinic_id, email)
  )`,
  `CREATE TABLE IF NOT EXISTS roster_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT NOT NULL,
    actor_email TEXT NOT NULL,
    actor_name TEXT NOT NULL,
    at TEXT NOT NULL,
    before_state TEXT,
    after_state TEXT NOT NULL,
    clinic_ids TEXT NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS roster_history_email ON roster_history(email, id DESC)',
  // Clinics a district opened itself, so a clinic can exist before its first
  // account. Roster clinics stay the source of truth for their own name.
  `CREATE TABLE IF NOT EXISTS clinic_directory (
    clinic_id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    district TEXT,
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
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
  if (!result) throw new Error('Roster store is unavailable')
  return result.results
}

const memoryOverrides = new Map<string, AccountState>()
// The demo's roster store: no D1, so additions last until the dev server stops.
const memoryAccounts = new Map<string, DistrictAccount>()
let memoryRevision = 0
const memoryKey = (clinicId: string, email: string) => JSON.stringify([clinicId, email])

export interface DirectoryClinic {
  id: string
  name: string
  district?: string
  /** The administrator who opened it, so it stays inside their district. */
  createdBy: string
}

/** Clinics the district added on top of the roster. */
const memoryClinics = new Map<string, DirectoryClinic>()

export async function listDirectoryClinics(env: RosterEnv | undefined): Promise<DirectoryClinic[]> {
  const found = new Map<string, DirectoryClinic>(memoryClinics)
  const db = env?.DB
  if (db) {
    await ensureSchema(db)
    for (const row of await rows(db.prepare('SELECT clinic_id, name, district, created_by FROM clinic_directory'))) {
      const id = String(row.clinic_id)
      found.set(id, {
        id,
        name: String(row.name),
        createdBy: String(row.created_by ?? ''),
        ...(typeof row.district === 'string' && row.district ? { district: row.district } : {}),
      })
    }
  }
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name))
}

/** Clinic ids are the lowercase slugs the roster already uses. */
export function clinicIdFrom(name: string): string {
  return name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48)
}

export async function saveClinic(
  env: RosterEnv | undefined,
  input: { id: string; name: string; district?: string; createdBy: string },
): Promise<{ ok: true; clinic: DirectoryClinic } | Failure> {
  if (!rosterWritable(env)) {
    return { ok: false, error: 'This deployment manages clinics through its configured roster', status: 403 }
  }
  const name = input.name.trim()
  if (name.length < 2 || name.length > 80) {
    return { ok: false, error: 'Give the clinic a name between two and eighty characters', status: 400 }
  }
  const id = input.id.trim() || clinicIdFrom(name)
  if (!/^[a-z0-9][a-z0-9-]{1,47}$/.test(id)) {
    return { ok: false, error: 'A clinic id uses lowercase letters, numbers and dashes', status: 400 }
  }
  if ((await listDirectoryClinics(env)).some((clinic) => clinic.id === id)) {
    return { ok: false, error: 'A clinic with that id already exists', status: 409 }
  }
  const district = input.district?.trim()
  const clinic: DirectoryClinic = { id, name, createdBy: input.createdBy, ...(district ? { district } : {}) }
  const db = env?.DB
  if (db) {
    await ensureSchema(db)
    await db.prepare('INSERT INTO clinic_directory (clinic_id, name, district, created_by, created_at) VALUES (?, ?, ?, ?, ?)')
      .bind(id, name, district ?? null, input.createdBy, new Date().toISOString()).run()
  } else {
    memoryClinics.set(id, clinic)
  }
  return { ok: true, clinic }
}

function withState(account: RosterAccount, email: string, row?: D1Row): DistrictAccount {
  return {
    ...account,
    email,
    active: row ? Number(row.active) === 1 : true,
    revokedBefore: typeof row?.revoked_before === 'string' ? row.revoked_before : null,
    updatedAt: typeof row?.updated_at === 'string' ? row.updated_at : null,
    revision: 0,
  }
}

function readAccount(row: D1Row): DistrictAccount {
  const account = JSON.parse(String(row.after_state)) as DistrictAccount
  return { ...account, revision: Number(row.id) }
}

export function accountClinics(account: DistrictAccount): string[] {
  return account.role === 'admin' ? account.clinicIds : [account.clinicId]
}

export async function lookupAccount(env: RosterEnv | undefined, email: string): Promise<DistrictAccount | null> {
  const key = email.trim().toLowerCase()
  const configured = accountForEmail(key, env)
  const db = env?.DB
  if (!db) {
    const added = memoryAccounts.get(key)
    if (added) return added
    if (!configured) return null
    const override = configured.role === 'admin' ? undefined : memoryOverrides.get(memoryKey(configured.clinicId, key))
    return { ...withState(configured, key), ...override }
  }
  await ensureSchema(db)
  const [event] = await rows(db.prepare(
    'SELECT id, after_state FROM roster_history WHERE email = ? ORDER BY id DESC LIMIT 1',
  ).bind(key))
  if (event) return readAccount(event)
  if (!configured) return null
  if (configured.role === 'admin') return withState(configured, key)
  const [legacy] = await rows(db.prepare(
    'SELECT active, revoked_before, updated_at FROM roster_accounts WHERE clinic_id = ? AND email = ?',
  ).bind(configured.clinicId, key))
  return withState(configured, key, legacy)
}

export function isAccountCurrent(account: DistrictAccount, identity: Identity): boolean {
  if (!account.active) return false
  if (!account.revokedBefore) return true
  if (typeof identity.authTime !== 'number') return false
  return identity.authTime * 1000 >= Date.parse(account.revokedBefore)
}

async function rosterSnapshot(env: RosterEnv | undefined) {
  const accounts = new Map<string, DistrictAccount>()
  const db = env?.DB
  if (db) await ensureSchema(db)
  const events = db ? await rows(db.prepare(
    'SELECT id, email, after_state FROM roster_history WHERE id IN (SELECT MAX(id) FROM roster_history GROUP BY email)',
  )) : []
  const legacyByKey = new Map((db ? await rows(db.prepare(
    'SELECT clinic_id, email, active, revoked_before, updated_at FROM roster_accounts',
  )) : []).map((row) => [memoryKey(String(row.clinic_id), String(row.email)), row]))
  for (const { email, account } of rosterEntries(env)) {
    const key = account.role === 'admin' ? '' : memoryKey(account.clinicId, email)
    accounts.set(email, {
      ...withState(account, email, legacyByKey.get(key)),
      ...(db ? undefined : memoryOverrides.get(key)),
    })
  }
  let revision = 0
  for (const event of events) {
    const account = readAccount(event)
    accounts.set(account.email, account)
    revision = Math.max(revision, account.revision)
  }
  if (!db) {
    for (const [email, account] of memoryAccounts) accounts.set(email, account)
    revision = Math.max(revision, memoryRevision)
  }
  return { accounts, revision }
}

export async function listDistrictAccounts(env: RosterEnv | undefined): Promise<DistrictAccount[]> {
  const { accounts } = await rosterSnapshot(env)
  return [...accounts.values()].sort((a, b) => a.email.localeCompare(b.email))
}

export async function listClinicRoster(env: RosterEnv | undefined, clinicId: string): Promise<ClinicDistrictAccount[]> {
  return (await listDistrictAccounts(env)).filter(
    (row): row is ClinicDistrictAccount => row.role !== 'admin' && row.clinicId === clinicId,
  )
}

type NextState = DistrictAccount | Failure

// An event is both the durable account state and its audit record. The revision
// guard serializes all changes, including simultaneous administrator handovers.
async function appendChange(
  env: RosterEnv & { DB: D1Database },
  actor: AccessManager,
  email: string,
  next: (accounts: Map<string, DistrictAccount>, current: DistrictAccount | null, at: string) => NextState,
): Promise<ChangeResult> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const { accounts, revision } = await rosterSnapshot(env)
    const manager = accounts.get(actor.email)
    if (!manager?.active || manager.revision !== actor.revision || manager.role !== actor.role) {
      return { ok: false, status: 403, error: 'Your district permissions changed. Sign in again.' }
    }
    const current = accounts.get(email) ?? null
    const at = new Date().toISOString()
    const after = next(accounts, current, at)
    if ('ok' in after) return after
    if (after === current) return { ok: true, account: after }
    const scope = [...new Set([...(current ? accountClinics(current) : []), ...accountClinics(after)])]
    const [inserted] = await rows(env.DB.prepare(
      `INSERT INTO roster_history (email, actor_email, actor_name, at, before_state, after_state, clinic_ids)
       SELECT ?, ?, ?, ?, ?, ?, ? WHERE COALESCE((SELECT MAX(id) FROM roster_history), 0) = ?
       RETURNING id`,
    ).bind(
      email, actor.email, actor.name, at, current && JSON.stringify(current), JSON.stringify(after),
      JSON.stringify(scope), revision,
    ))
    if (inserted) return { ok: true, account: { ...after, revision: Number(inserted.id) } }
  }
  return { ok: false, status: 409, error: 'The roster changed while you were reviewing it. Refresh and try again.' }
}

const outsideClinic: Failure = { ok: false, status: 404, error: 'That account is outside your clinic scope.' }
const conflict: Failure = { ok: false, status: 409, error: 'This account changed. Refresh and review the latest roster.' }

function changeAccess<T extends DistrictAccount>(account: T, active: boolean, at: string): T {
  if (account.active === active) return account
  return { ...account, active, updatedAt: at, revokedBefore: active ? account.revokedBefore : at }
}

export async function setAccountActive(
  env: RosterEnv | undefined,
  actor: AccessManager,
  clinicId: string,
  email: string,
  active: boolean,
  expectedRevision?: number,
): Promise<ChangeResult<ClinicDistrictAccount>> {
  const key = email.trim().toLowerCase()
  const update = (current: DistrictAccount | null, at: string): ClinicDistrictAccount | Failure => {
    if (!accountClinics(actor).includes(clinicId) || !current || current.role === 'admin' || current.clinicId !== clinicId) {
      return outsideClinic
    }
    if (actor.role === 'clinic' && current.role !== 'worker') {
      return { ok: false, status: 403, error: 'Clinic staff can only change field worker access' }
    }
    if (expectedRevision !== undefined && current.revision !== expectedRevision && current.active !== active) return conflict
    return changeAccess(current, active, at)
  }

  if (env?.DB) {
    const result = await appendChange({ ...env, DB: env.DB }, actor, key, (_accounts, current, at) => {
      const updated = update(current, at)
      if ('ok' in updated) return updated
      return updated
    })
    if (!result.ok) return result
    if (result.account.role === 'admin') throw new Error('Unexpected administrator access change')
    return { ok: true, account: result.account }
  }

  const current = await lookupAccount(env, key)
  const updated = update(current, new Date().toISOString())
  if ('ok' in updated) return updated
  if (updated === current) return { ok: true, account: updated }
  const state = { ...updated, revision: updated.revision + 1 }
  memoryOverrides.set(memoryKey(clinicId, key), state)
  return { ok: true, account: state }
}

export async function saveAdminAccount(
  env: RosterEnv | undefined,
  actor: Administrator,
  change: AdminChange,
): Promise<ChangeResult> {
  const email = change.email.trim().toLowerCase()
  const workerId = change.operation === 'save' && change.role === 'worker' ? `chw-${crypto.randomUUID()}` : ''
  const next = (accounts: Map<string, DistrictAccount>, current: DistrictAccount | null, at: string): NextState => {
    if (current && !accountClinics(current).every((id) => actor.clinicIds.includes(id))) return outsideClinic
    if ((current?.revision ?? null) !== change.expectedRevision) return conflict

    let after: DistrictAccount
    if (change.operation === 'access') {
      if (!current) return outsideClinic
      after = changeAccess(current, change.active, at)
    } else {
      if (!change.clinicIds.every((id) => actor.clinicIds.includes(id))) return outsideClinic
      if (current && current.role !== change.role) {
        return { ok: false, status: 400, error: 'Keep the original role when transferring a person.' }
      }
      const clinicId = change.clinicIds[0]
      const clinic = [...accounts.values()].find((row) => row.role !== 'admin' && row.clinicId === clinicId)
      const clinicName = clinic && clinic.role !== 'admin' ? clinic.clinicName : clinicId
      const profile = { name: change.name }
      const account: RosterAccount = change.role === 'admin'
        ? { ...profile, role: 'admin', clinicIds: change.clinicIds }
        : change.role === 'clinic'
          ? { ...profile, role: 'clinic', clinicId, clinicName }
          : {
            ...profile, role: 'worker', clinicId, clinicName,
            workerId: current?.role === 'worker' && current.clinicId === clinicId ? current.workerId : workerId,
            district: current?.role === 'worker' ? current.district : '',
          }
      const moved = current && (
        accountClinics(current).length !== change.clinicIds.length ||
        !accountClinics(current).every((id) => change.clinicIds.includes(id))
      )
      if (current && !moved && current.name === change.name) return current
      after = {
        ...account, email, active: current?.active ?? true, updatedAt: at,
        revokedBefore: moved ? at : current?.revokedBefore ?? null,
        revision: current?.revision ?? 0,
      }
    }

    if (current?.role === 'admin' && current.active) {
      const retained = after.role === 'admin' && after.active ? after.clinicIds : []
      const uncovered = current.clinicIds.filter((id) => !retained.includes(id) &&
        ![...accounts.values()].some((row) => row.email !== email && row.role === 'admin' && row.active && row.clinicIds.includes(id)))
      if (uncovered.length) return {
        ok: false, status: 409,
        error: `Assign another active administrator before removing coverage for ${uncovered.join(', ')}.`,
      }
    }
    return after
  }

  if (env?.DB) return appendChange({ ...env, DB: env.DB }, actor, email, next)

  const { accounts, revision } = await rosterSnapshot(env)
  const manager = accounts.get(actor.email)
  if (!manager?.active || manager.revision !== actor.revision || manager.role !== 'admin') {
    return { ok: false, status: 403, error: 'Your district permissions changed. Sign in again.' }
  }
  const current = accounts.get(email) ?? null
  const after = next(accounts, current, new Date().toISOString())
  if ('ok' in after) return after
  if (after === current) return { ok: true, account: after }
  memoryRevision = revision + 1
  const saved: DistrictAccount = { ...after, revision: memoryRevision }
  memoryAccounts.set(email, saved)
  return { ok: true, account: saved }
}

const auditState = (account: DistrictAccount) => ({
  name: account.name, role: account.role, clinicIds: accountClinics(account), active: account.active,
})

export async function listAdminAudit(
  db: D1Database,
  actor: Administrator,
  before: number,
): Promise<AdminAuditEvent[]> {
  await ensureSchema(db)
  const events = await rows(db.prepare(
    `SELECT id, email, actor_email, actor_name, at, before_state, after_state FROM roster_history
      WHERE id < ? AND NOT EXISTS (
        SELECT 1 FROM json_each(roster_history.clinic_ids)
        WHERE value NOT IN (SELECT value FROM json_each(?))
      )
      ORDER BY id DESC LIMIT 25`,
  ).bind(before, JSON.stringify(actor.clinicIds)))
  return events.map((row) => ({
    id: Number(row.id),
    at: String(row.at),
    email: String(row.email),
    actor: { email: String(row.actor_email), name: String(row.actor_name) },
    before: row.before_state ? auditState(JSON.parse(String(row.before_state)) as DistrictAccount) : null,
    after: auditState(readAccount(row)),
  }))
}
