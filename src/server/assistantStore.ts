import type { DistrictEnv } from './store'

/**
 * What the assistant did, kept where the district can see it.
 *
 * Two tables, one job each: `assistant_tool_calls` makes a repeated `call_id`
 * harmless (a socket reconnect or a double tap must not propose twice), and
 * `assistant_proposals` holds the change until a person at the desk decides.
 * Nothing here writes a record — applying a proposal goes through the same
 * clinic action path the desk's own buttons use, so it lands in the same audit.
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

export interface AssistantStoreEnv {
  DB?: D1Database
}

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS assistant_tool_calls (
    call_id TEXT PRIMARY KEY,
    account_email TEXT NOT NULL,
    tool TEXT NOT NULL,
    result TEXT NOT NULL,
    proposal_id TEXT,
    at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS assistant_proposals (
    id TEXT PRIMARY KEY,
    call_id TEXT NOT NULL UNIQUE,
    clinic_id TEXT NOT NULL,
    account_email TEXT NOT NULL,
    account_name TEXT NOT NULL,
    tool TEXT NOT NULL,
    target_id TEXT NOT NULL,
    note TEXT NOT NULL,
    status TEXT NOT NULL,
    error TEXT,
    created_at TEXT NOT NULL,
    decided_at TEXT,
    decided_by TEXT
  )`,
  'CREATE INDEX IF NOT EXISTS assistant_proposals_clinic ON assistant_proposals(clinic_id, status)',
  // One row per call the executor answered, so the turn and day caps can be
  // counted. Nothing here holds a result; it is a meter, not a transcript.
  `CREATE TABLE IF NOT EXISTS assistant_tool_events (
    call_id TEXT PRIMARY KEY,
    account_email TEXT NOT NULL,
    day TEXT NOT NULL,
    turn_id TEXT NOT NULL,
    tool TEXT NOT NULL,
    at TEXT NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS assistant_tool_events_usage ON assistant_tool_events(account_email, day, turn_id)',
]

const schemaReady = new WeakMap<D1Database, Promise<void>>()

async function ensureSchema(db: D1Database): Promise<void> {
  const existing = schemaReady.get(db)
  if (existing) return existing
  const pending = (async () => {
    for (const statement of SCHEMA) await db.prepare(statement).run()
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
  if (!result) throw new Error('The assistant store is unavailable')
  return result.results
}

export interface StoredToolCall {
  callId: string
  accountEmail: string
  tool: string
  result: string
  proposalId: string | null
  at: string
}

export type ProposalStatus = 'proposed' | 'applied' | 'rejected' | 'failed'

export interface Proposal {
  id: string
  callId: string
  clinicId: string
  accountEmail: string
  accountName: string
  tool: string
  targetId: string
  note: string
  status: ProposalStatus
  error: string | null
  createdAt: string
  decidedAt: string | null
  decidedBy: string | null
}

const memoryCalls = new Map<string, StoredToolCall>()
const memoryProposals = new Map<string, Proposal>()
const memoryEvents = new Map<string, ToolCallEvent>()

/** One call the executor answered, counted against a turn and a day. */
export interface ToolCallEvent {
  callId: string
  accountEmail: string
  /** UTC day, `YYYY-MM-DD`: the daily ceiling resets at midnight UTC. */
  day: string
  turnId: string
  tool: string
  at: string
}

/** What this account has already used, before the call being checked. */
export interface ToolUsage {
  turn: number
  day: number
}

/** The day a call counts against, in UTC, so a device's timezone cannot move it. */
export function toolDay(now = new Date()): string {
  return now.toISOString().slice(0, 10)
}

function readCall(row: D1Row): StoredToolCall {
  return {
    callId: String(row.call_id),
    accountEmail: String(row.account_email),
    tool: String(row.tool),
    result: String(row.result),
    proposalId: typeof row.proposal_id === 'string' ? row.proposal_id : null,
    at: String(row.at),
  }
}

function readProposalRow(row: D1Row): Proposal {
  return {
    id: String(row.id),
    callId: String(row.call_id),
    clinicId: String(row.clinic_id),
    accountEmail: String(row.account_email),
    accountName: String(row.account_name),
    tool: String(row.tool),
    targetId: String(row.target_id),
    note: String(row.note),
    status: String(row.status) as ProposalStatus,
    error: typeof row.error === 'string' ? row.error : null,
    createdAt: String(row.created_at),
    decidedAt: typeof row.decided_at === 'string' ? row.decided_at : null,
    decidedBy: typeof row.decided_by === 'string' ? row.decided_by : null,
  }
}

/** The result already recorded for this call id, if the district has seen it. */
export async function readToolCall(env: AssistantStoreEnv, callId: string): Promise<StoredToolCall | null> {
  const db = env.DB
  if (!db) return memoryCalls.get(callId) ?? null
  await ensureSchema(db)
  const [row] = await rows(db.prepare(
    'SELECT call_id, account_email, tool, result, proposal_id, at FROM assistant_tool_calls WHERE call_id = ? LIMIT 1',
  ).bind(callId))
  return row ? readCall(row) : null
}

export async function rememberToolCall(env: AssistantStoreEnv, call: StoredToolCall): Promise<void> {
  const db = env.DB
  if (!db) {
    memoryCalls.set(call.callId, call)
    return
  }
  await ensureSchema(db)
  await db.prepare(
    `INSERT INTO assistant_tool_calls (call_id, account_email, tool, result, proposal_id, at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(call_id) DO NOTHING`,
  ).bind(call.callId, call.accountEmail, call.tool, call.result, call.proposalId, call.at).run()
}

/**
 * One proposal per call id: the unique index is the guard, and a losing insert
 * reads the winner back rather than failing.
 */
export async function createProposal(env: AssistantStoreEnv, input: {
  callId: string
  clinicId: string
  accountEmail: string
  accountName: string
  tool: string
  targetId: string
  note: string
}): Promise<Proposal> {
  const proposal: Proposal = {
    id: crypto.randomUUID(),
    callId: input.callId,
    clinicId: input.clinicId,
    accountEmail: input.accountEmail,
    accountName: input.accountName,
    tool: input.tool,
    targetId: input.targetId,
    note: input.note,
    status: 'proposed',
    error: null,
    createdAt: new Date().toISOString(),
    decidedAt: null,
    decidedBy: null,
  }
  const db = env.DB
  if (!db) {
    const existing = [...memoryProposals.values()].find((row) => row.callId === input.callId)
    if (existing) return existing
    memoryProposals.set(proposal.id, proposal)
    return proposal
  }
  await ensureSchema(db)
  const inserted = await rows(db.prepare(
    `INSERT INTO assistant_proposals
       (id, call_id, clinic_id, account_email, account_name, tool, target_id, note, status, error, created_at, decided_at, decided_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'proposed', NULL, ?, NULL, NULL)
     ON CONFLICT(call_id) DO NOTHING
     RETURNING id`,
  ).bind(
    proposal.id, proposal.callId, proposal.clinicId, proposal.accountEmail, proposal.accountName,
    proposal.tool, proposal.targetId, proposal.note, proposal.createdAt,
  ))
  if (inserted.length) return proposal
  const [row] = await rows(db.prepare(
    'SELECT * FROM assistant_proposals WHERE call_id = ? LIMIT 1',
  ).bind(input.callId))
  return readProposalRow(row)
}

export async function readProposal(env: AssistantStoreEnv, id: string): Promise<Proposal | null> {
  const db = env.DB
  if (!db) return memoryProposals.get(id) ?? null
  await ensureSchema(db)
  const [row] = await rows(db.prepare('SELECT * FROM assistant_proposals WHERE id = ? LIMIT 1').bind(id))
  return row ? readProposalRow(row) : null
}

/** Undecided proposals for one clinic, oldest first — what a desk has to look at. */
export async function listProposals(env: AssistantStoreEnv, clinicId: string): Promise<Proposal[]> {
  const db = env.DB
  if (!db) {
    return [...memoryProposals.values()]
      .filter((row) => row.clinicId === clinicId && row.status === 'proposed')
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  }
  await ensureSchema(db)
  const found = await rows(db.prepare(
    "SELECT * FROM assistant_proposals WHERE clinic_id = ? AND status = 'proposed' ORDER BY created_at",
  ).bind(clinicId))
  return found.map(readProposalRow)
}

/**
 * Records a decision exactly once. The `status = 'proposed'` guard is what makes
 * a double approval harmless: the second call matches no row.
 */
export async function decideProposal(env: AssistantStoreEnv, id: string, decision: {
  status: Exclude<ProposalStatus, 'proposed'>
  decidedBy: string
  error?: string
}): Promise<Proposal | null> {
  const decidedAt = new Date().toISOString()
  const db = env.DB
  if (!db) {
    const current = memoryProposals.get(id)
    if (!current || current.status !== 'proposed') return null
    const next: Proposal = {
      ...current,
      status: decision.status,
      decidedAt,
      decidedBy: decision.decidedBy,
      error: decision.error ?? null,
    }
    memoryProposals.set(id, next)
    return next
  }
  await ensureSchema(db)
  const updated = await rows(db.prepare(
    `UPDATE assistant_proposals
        SET status = ?, decided_at = ?, decided_by = ?, error = ?
      WHERE id = ? AND status = 'proposed'
      RETURNING *`,
  ).bind(decision.status, decidedAt, decision.decidedBy, decision.error ?? null, id))
  return updated[0] ? readProposalRow(updated[0]) : null
}

/**
 * What this account has used of its turn and its day.
 *
 * Read before a tool runs, so a refused call costs nothing and the caps only
 * ever count calls the executor actually answered.
 */
export async function readToolUsage(
  env: AssistantStoreEnv,
  input: { accountEmail: string; day: string; turnId: string },
): Promise<ToolUsage> {
  const db = env.DB
  if (!db) {
    let turn = 0
    let day = 0
    for (const event of memoryEvents.values()) {
      if (event.accountEmail !== input.accountEmail || event.day !== input.day) continue
      day += 1
      if (event.turnId === input.turnId) turn += 1
    }
    return { turn, day }
  }
  await ensureSchema(db)
  const [turnRow] = await rows(db.prepare(
    'SELECT count(*) AS n FROM assistant_tool_events WHERE account_email = ? AND day = ? AND turn_id = ?',
  ).bind(input.accountEmail, input.day, input.turnId))
  const [dayRow] = await rows(db.prepare(
    'SELECT count(*) AS n FROM assistant_tool_events WHERE account_email = ? AND day = ?',
  ).bind(input.accountEmail, input.day))
  return { turn: Number(turnRow?.n ?? 0), day: Number(dayRow?.n ?? 0) }
}

/** Counts one call. A repeated call id is the same call, and is counted once. */
export async function rememberToolEvent(env: AssistantStoreEnv, event: ToolCallEvent): Promise<void> {
  const db = env.DB
  if (!db) {
    if (!memoryEvents.has(event.callId)) memoryEvents.set(event.callId, event)
    return
  }
  await ensureSchema(db)
  await db.prepare(
    `INSERT INTO assistant_tool_events (call_id, account_email, day, turn_id, tool, at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(call_id) DO NOTHING`,
  ).bind(event.callId, event.accountEmail, event.day, event.turnId, event.tool, event.at).run()
}

export type { DistrictEnv }
