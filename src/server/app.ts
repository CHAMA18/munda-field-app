import { Hono, type Context, type Next } from 'hono'
import { isClinicallyReviewed, LATEST_PACK, PACKS } from '../data/protocol'
import type {
  SyncEscalationResult,
  SyncItemResult,
  SyncReferralResult,
  SyncRequest,
  SyncResponse,
  SyncVisitPayload,
} from '../lib/api'
import type { SyncItemKind, SyncReceiptRow } from './store'
import type { ClinicActionName, ClinicItemKind, ClinicQueue, ReferralOutcome } from '../lib/clinic'
import { ASSISTANT_PATHS } from '../lib/assistant'
import type { SignInRole } from '../lib/credentials'
import type { AdminChange, AdminPerson, AdminRecords, AdminRoster, AssistantSessionUsage, RecordSource, StoreActivity } from '../lib/admin'
import { firestoreAccessToken } from './firestoreAccess'
import { assistantSession } from '../lib/assistantProfile'
import { executeAssistantTool } from './assistantTools'
import { decideProposal, listProposals, readProposal, readToolCall, rememberToolCall } from './assistantStore'
import { napsterChatAgent, napsterVideoAgent, NapsterError, startNapsterSession } from './napster'
import { hasVerifiedEmail, verifyFirebaseToken, type IdentityVerifier } from './auth'
import { appCheckRequired, verifyAppCheckToken } from './appcheck'
import { clinicIdFrom, isAccountCurrent, listAdminAudit, listClinicRoster, listDirectoryClinics, listDistrictAccounts, lookupAccount, rosterWritable, saveAdminAccount, saveClinic, setAccountActive, type DistrictAccount } from './rosterStore'
import { sessionUsageToday } from './sessionQuota'
import { canReviewPacks, isReviewablePack, listPackReviews, setPackReview } from './languageStore'
import { validateRound } from '../lib/round'
import {
  listRoundPushes,
  listRoundRevisions,
  readRound,
  readRoundDownload,
  readRoundRevision,
  recordRoundDownload,
  writeRound,
} from './roundStore'
import {
  countClinicDocuments,
  FirestoreError,
  firestoreMode,
  latestClinicDocumentAt,
  readSyncReceipts,
  writeSyncDocuments,
  type SyncDocument,
} from './firestore'
import {
  readDistrictActivity,
  findSyncReceipts,
  listClinicQueue,
  listDeviceWipes,
  listFieldProgress,
  persistSync,
  pruneDistrict,
  readDeviceWipe,
  recordClinicAction,
  rememberSyncReceipts,
  setDeviceWipe,
  type DistrictEnv,
} from './store'

const app = new Hono<{ Bindings: DistrictEnv }>()

app.use('/api/*', async (c, next) => {
  await next()
  c.header('cache-control', 'no-store')
  applyCors(c)
})

/**
 * Cross-origin district calls from the installed apps.
 *
 * The native builds are served from their own bundle (`https://localhost` on
 * Android, `capacitor://localhost` on iOS), so the district is a different
 * origin and the browser's CORS rules apply. Identity is a bearer token, never
 * a cookie, so this allowlist is not the security boundary — the token check
 * is. The web build is served by the district itself, so it needs no entry
 * here and is unaffected by these headers.
 */
const NATIVE_ORIGINS = ['https://localhost', 'capacitor://localhost']
const CORS_HEADERS = 'authorization, content-type, x-firebase-appcheck'
const CORS_METHODS = 'GET, POST, PUT, OPTIONS'

function applyCors(c: Context<{ Bindings: DistrictEnv }>): void {
  const origin = c.req.header('origin')
  if (!origin || !NATIVE_ORIGINS.includes(origin)) return
  c.header('access-control-allow-origin', origin)
  c.header('access-control-allow-headers', CORS_HEADERS)
  c.header('access-control-allow-methods', CORS_METHODS)
  c.header('vary', 'origin')
}

// Preflight: the /api/* middleware above supplies the headers after this runs.
app.options('/api/*', (c) => {
  c.header('access-control-max-age', '86400')
  return c.body(null, 204)
})

app.get('/api/health', (c) => c.json({ ok: true, service: 'district-sync' }))

/**
 * What the device pulls in the morning: this worker's profile and the round the
 * district has assigned. The district's schedule store is the only source; a
 * device with nothing assigned gets an empty round, never a sample one.
 */
async function handleSchedule(
  c: Context<{ Bindings: DistrictEnv }>,
  verify: IdentityVerifier,
) {
  const access = await districtAccess(c, verify)
  if (access instanceof Response) return access
  const { account } = access
  if (account.role !== 'worker') return c.json({ error: 'Only a field worker account can load a round' }, 403)

  const round = await readRound(c.env, account.clinicId, account.workerId)
  // A receipt for the desk: which version this device now has, and when.
  await recordRoundDownload(c.env, account.clinicId, account.workerId, round.updatedAt).catch(() => {})

  return c.json({
    workerId: account.workerId,
    generatedAt: new Date().toISOString(),
    worker: {
      id: account.workerId,
      name: account.name,
      role: 'Community health worker',
      clinicId: account.clinicId,
      clinicName: account.clinicName,
      district: account.district,
    },
    households: round.households,
    schedule: round.schedule,
    roundUpdatedAt: round.updatedAt,
    protocolVersion: LATEST_PACK.version,
  })
}

/**
 * The pack the device should run. Remote Config names a version; the Worker
 * serves that exact pack when it has it. An unknown or missing version falls
 * back to the latest, so a bad Remote Config value can never leave a worker
 * without guidance — the device still sees which version it actually got.
 */
app.get('/api/protocol/latest', (c) => {
  const requested = (c.req.query('version') ?? '').trim()
  const clinicalRelease = isClinicallyReviewed(LATEST_PACK)
  const pack = (requested && PACKS.find((row) => row.version === requested && (!clinicalRelease || isClinicallyReviewed(row)))) || LATEST_PACK

  return c.json({
    version: pack.version,
    publishedAt: pack.publishedAt,
    title: pack.title,
    requested: requested || null,
    pack,
  })
})

function isSyncRequest(value: unknown): value is SyncRequest {
  if (!value || typeof value !== 'object') return false
  const body = value as Partial<SyncRequest>
  // The verified account supplies the actual scope. New clients also identify
  // the vault their batch came from so a reassignment cannot move old records.
  return (
    Array.isArray(body.visits) &&
    Array.isArray(body.referrals) &&
    Array.isArray(body.escalations) &&
    body.visits.length + body.referrals.length + body.escalations.length <= 500 &&
    [...body.visits, ...body.referrals, ...body.escalations].every((item) => item && typeof item === 'object')
  )
}

const isItemId = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 128 &&
  !value.includes('/') && value !== '.' && value !== '..'

/** One item's receipt, parsed back out of storage. */
function readReceipt(rows: Map<string, SyncReceiptRow>, id: string) {
  const row = rows.get(id)
  if (!row) return null
  try {
    return JSON.parse(row.receipt) as Record<string, unknown>
  } catch {
    return null
  }
}

function rejected(id: string, reason: string): SyncItemResult {
  return { id, status: 'rejected', reason }
}

/**
 * One batch: finished visits, queued referrals and queued escalations.
 *
 * Every item is device-minted, so the batch is idempotent item by item. A
 * resend after a dropped signal gets the receipt from the first attempt back
 * (`duplicate`) instead of creating a second visit or answering a case twice.
 * Items that cannot be stored are refused individually, so one bad record does
 * not hold up the rest of the batch.
 */
async function handleSync(c: Context<{ Bindings: DistrictEnv }>, verify: IdentityVerifier) {
  const access = await districtAccess(c, verify)
  if (access instanceof Response) return access
  const { account } = access
  if (account.role !== 'worker') return c.json({ error: 'Only a field worker account can sync visits' }, 403)

  // A device reported lost refuses to sync until the clinic clears the flag:
  // its records are already being erased by the device itself, and nothing
  // new leaves it in the meantime. (The field app also checks the wipe flag
  // before scheduling and erases itself; this is the belt and braces.)
  const wipe = await readDeviceWipe(c.env, account.clinicId, account.workerId)
  if (wipe?.wipePending) {
    return c.json({ error: 'This device has been marked for erasure — contact the clinic' }, 403)
  }

  let body: unknown
  try {
    body = await c.req.json()
  } catch {
    return c.json({ error: 'Expected a JSON sync batch' }, 400)
  }

  if (!isSyncRequest(body)) {
    return c.json({ error: 'Malformed sync batch' }, 400)
  }
  if (body.actorUid !== undefined && (
    body.actorUid !== access.uid || body.clinicId !== account.clinicId || body.workerId !== account.workerId
  )) {
    return c.json({ error: 'These records belong to a different worker or clinic' }, 403)
  }

  const receivedAt = new Date().toISOString()
  const batchId =
    typeof (body as { batchId?: unknown }).batchId === 'string' &&
    (body as { batchId: string }).batchId.trim()
      ? (body as { batchId: string }).batchId.trim().slice(0, 80)
      : `batch-${receivedAt}-${Math.random().toString(36).slice(2, 8)}`
  const clinicId = account.clinicId
  const mode = firestoreMode(c.env)
  let storageToken = ''
  if (mode !== 'off') {
    try {
      storageToken = await firestoreAccessToken(c.env.FIRESTORE_SERVICE_ACCOUNT)
    } catch {
      return c.json({ error: 'District store unavailable — retry at the next signal' }, 502)
    }
  }
  const clinicAck = `${account.clinicName} · received ${new Date(receivedAt).toLocaleTimeString(
    'en-GB',
    { hour: '2-digit', minute: '2-digit' },
  )}`

  const itemIds = {
    visit: body.visits.map((visit) => visit.id).filter(isItemId),
    referral: body.referrals.map((referral) => referral.id).filter(isItemId),
    escalation: body.escalations.map((escalation) => escalation.id).filter(isItemId),
  }
  const [visitReceipts, referralReceipts, escalationReceipts] = await Promise.all(
    (['visit', 'referral', 'escalation'] as const).map((kind) => mode === 'only'
      ? new Map<string, SyncReceiptRow>()
      : findSyncReceipts(c.env, kind, itemIds[kind])),
  )
  const ownsReceipt = (row: SyncReceiptRow | undefined) =>
    row?.clinicId === clinicId && row.workerId === account.workerId
  const ownedByAnother = (row: SyncReceiptRow | undefined) => !!row && !ownsReceipt(row)

  // Firestore keeps the receipt inside the item document. Merging those in is
  // what makes a resend safe when this Worker has no D1 receipt book, or is a
  // fresh instance after a restart. When D1 is bound in mirror mode it already
  // holds durable receipts, so the extra reads are skipped.
  if (mode !== 'off' && (mode === 'only' || !c.env.DB)) {
    try {
      const [firestoreVisits, firestoreReferrals, firestoreEscalations] = await Promise.all([
        readSyncReceipts(
          c.env,
          storageToken,
          clinicId,
          'visit',
          itemIds.visit,
        ),
        readSyncReceipts(
          c.env,
          storageToken,
          clinicId,
          'referral',
          itemIds.referral,
        ),
        readSyncReceipts(
          c.env,
          storageToken,
          clinicId,
          'escalation',
          itemIds.escalation,
        ),
      ])

      for (const [id, row] of firestoreVisits) if (!visitReceipts.has(id)) visitReceipts.set(id, row)
      for (const [id, row] of firestoreReferrals) {
        if (!referralReceipts.has(id)) referralReceipts.set(id, row)
      }
      for (const [id, row] of firestoreEscalations) {
        if (!escalationReceipts.has(id)) escalationReceipts.set(id, row)
      }
    } catch {
      return c.json({ error: 'District store unavailable — retry at the next signal' }, 502)
    }
  }

  const seen = new Set<string>()
  const duplicateOf = (kind: SyncItemKind, id: string, rows: Map<string, SyncReceiptRow>) => {
    const key = `${kind}:${id}`
    const repeated = seen.has(key)
    seen.add(key)
    return repeated || rows.has(id)
  }

  const freshVisits: SyncVisitPayload[] = []
  const visits: SyncItemResult[] = body.visits.map((visit) => {
    if (!isItemId(visit.id) || !visit.householdId || !visit.completedAt) {
      return rejected(visit.id ?? '', 'Visit is missing its id, household or completion time')
    }
    if (ownedByAnother(visitReceipts.get(visit.id))) {
      return rejected(visit.id, 'This item id is already in use')
    }
    if (duplicateOf('visit', visit.id, visitReceipts)) {
      return { id: visit.id, status: 'duplicate' }
    }
    freshVisits.push(visit)
    return { id: visit.id, status: 'accepted' }
  })

  const freshReferrals: SyncRequest['referrals'] = []
  const referrals: SyncReferralResult[] = body.referrals.map((referral) => {
    if (!isItemId(referral.id) || !referral.dangerSign || !referral.urgency) {
      return rejected(referral.id ?? '', 'Referral is missing its id, danger sign or urgency')
    }

    if (ownedByAnother(referralReceipts.get(referral.id))) {
      return rejected(referral.id, 'This item id is already in use')
    }
    if (duplicateOf('referral', referral.id, referralReceipts)) {
      const stored = readReceipt(referralReceipts, referral.id) ?? {}
      return {
        id: referral.id,
        status: 'duplicate',
        receivedAt: typeof stored.receivedAt === 'string' ? stored.receivedAt : undefined,
        clinicAck: typeof stored.clinicAck === 'string' ? stored.clinicAck : undefined,
      }
    }

    freshReferrals.push(referral)
    return { id: referral.id, status: 'accepted', receivedAt, clinicAck }
  })

  const freshEscalations: SyncRequest['escalations'] = []
  const escalations: SyncEscalationResult[] = body.escalations.map((escalation) => {
    if (!isItemId(escalation.id) || !escalation.summary) {
      return rejected(escalation.id ?? '', 'Second opinion is missing its id or summary')
    }

    if (ownedByAnother(escalationReceipts.get(escalation.id))) {
      return rejected(escalation.id, 'This item id is already in use')
    }
    if (duplicateOf('escalation', escalation.id, escalationReceipts)) {
      const stored = readReceipt(escalationReceipts, escalation.id) ?? {}
      return {
        id: escalation.id,
        status: 'duplicate',
        answeredAt: typeof stored.answeredAt === 'string' ? stored.answeredAt : undefined,
        answer: stored.answer as SyncEscalationResult['answer'],
      }
    }

    // Accepted, not answered: a second opinion is written by the district's
    // clinical desk, never fabricated by the transport layer. It stays open
    // until a clinician answers it.
    freshEscalations.push(escalation)
    return { id: escalation.id, status: 'accepted' }
  })

  const response: SyncResponse = {
    batchId,
    receivedAt,
    visitsAccepted: freshVisits.length,
    visits,
    referrals,
    escalations,
    protocol: {
      version: LATEST_PACK.version,
      publishedAt: LATEST_PACK.publishedAt,
      title: LATEST_PACK.title,
    },
  }

  const freshReferralResults: SyncReferralResult[] = freshReferrals.map((referral) => ({
    id: referral.id,
    status: 'accepted',
    receivedAt,
    clinicAck,
  }))
  const freshEscalationResults: SyncEscalationResult[] = freshEscalations.map((escalation) => ({
    id: escalation.id,
    status: 'accepted',
  }))

  // Firestore first: if the district's Firestore is unreachable, the device gets
  // a 502 and retries the batch instead of being told it was stored. A retry is
  // safe because every document id is the item's own id.
  if (mode !== 'off') {
    const shared = { clinicId, workerId: account.workerId, receivedAt, batchId }
    const documents: SyncDocument[] = [
      ...freshVisits.map((visit) => ({
        collection: 'visits' as const,
        id: visit.id,
        document: { ...visit, ...shared, receipt: '{}' },
      })),
      ...freshReferrals.map((referral) => ({
        collection: 'referrals' as const,
        id: referral.id,
        document: {
          ...referral,
          ...shared,
          status: 'received',
          clinicAck,
          receipt: JSON.stringify({ receivedAt, clinicAck }),
        },
      })),
      ...freshEscalations.map((escalation) => ({
        collection: 'escalations' as const,
        id: escalation.id,
        document: {
          ...escalation,
          ...shared,
          status: 'queued',
          answeredAt: null,
          answer: null,
          receipt: '{}',
        },
      })),
    ]

    try {
      await writeSyncDocuments(c.env, storageToken, clinicId, documents)
    } catch (error) {
      if (error instanceof FirestoreError && error.status === 409) {
        return c.json({ error: error.message }, 409)
      }
      return c.json({ error: 'District store unavailable — retry at the next signal' }, 502)
    }
  }

  // In `only` mode the documents also carry their own receipts.
  if (mode !== 'only') {
    await persistSync(
      c.env,
      {
        ...body,
        workerId: account.workerId,
        clinicId: account.clinicId,
        visits: freshVisits,
        referrals: freshReferrals,
        escalations: freshEscalations,
      },
      {
        ...response,
        visitsAccepted: freshVisits.length,
        referrals: freshReferralResults,
        escalations: freshEscalationResults,
      },
    )
  }

  const receipts: SyncReceiptRow[] = [
    ...freshVisits.map((visit) => ({
      kind: 'visit' as const,
      itemId: visit.id,
      clinicId,
      workerId: account.workerId,
      batchId,
      receivedAt,
      receipt: '{}',
    })),
    ...freshReferrals.map((referral) => ({
      kind: 'referral' as const,
      itemId: referral.id,
      clinicId,
      workerId: account.workerId,
      batchId,
      receivedAt,
      receipt: JSON.stringify({ receivedAt, clinicAck }),
    })),
    ...freshEscalations.map((escalation) => ({
      kind: 'escalation' as const,
      itemId: escalation.id,
      clinicId,
      workerId: account.workerId,
      batchId,
      receivedAt,
      receipt: '{}',
    })),
  ]
  if (mode !== 'only') {
    const stored = await Promise.all((['visit', 'referral', 'escalation'] as const).map(
      kind => findSyncReceipts(c.env, kind, receipts.filter(row => row.kind === kind).map(row => row.itemId)),
    ))
    if (stored.some(rows => [...rows.values()].some(ownedByAnother))) {
      return c.json({ error: 'A record id collided with an existing record' }, 409)
    }
    await rememberSyncReceipts(c.env, clinicId, receipts)
  }

  // Receipts and desk actions are working history, not the clinical record:
  // they are pruned after the district's retention window.
  await pruneDistrict(c.env).catch(() => {})

  return c.json(response)
}

/* ------------------------------------------------------------------ */
/*  Clinic inbox — the receiving half of the referral handoff           */
/* ------------------------------------------------------------------ */

const ALLOWED: Record<ClinicItemKind, ClinicActionName[]> = {
  referral: ['claim', 'acknowledge', 'arrive', 'outcome'],
  escalation: ['claim', 'assign', 'answer'],
}

const REFERRAL_OUTCOME_CODES = new Set(['seen', 'treated', 'referred_on', 'other'])

type ClinicAccount = Extract<DistrictAccount, { role: 'clinic' }>

/**
 * The desk is staff, not a device. The request must carry a Firebase ID token for
 * an account with the clinic role; the nurse's name and the clinic both come from
 * that account, never from the body.
 */
function bearerToken(c: Context<{ Bindings: DistrictEnv }>): string {
  const header = c.req.header('authorization') ?? ''
  return header.toLowerCase().startsWith('bearer ') ? header.slice(7).trim() : ''
}

async function districtAccess(c: Context<{ Bindings: DistrictEnv }>, verify: IdentityVerifier) {
  const token = bearerToken(c)
  if (!token) return c.json({ error: 'Sign in to use the district' }, 401)
  const identity = await verify(token)
  if (!identity) return c.json({ error: 'Session expired — sign in again' }, 401)
  if (!hasVerifiedEmail(identity)) {
    return c.json({ error: 'Confirm your email address before using the district' }, 403)
  }

  let account: DistrictAccount | null
  try {
    account = await lookupAccount(c.env, identity.email)
  } catch {
    return c.json({ error: 'District access is temporarily unavailable' }, 503)
  }
  if (!account) return c.json({ error: 'This account is not on the district roster' }, 403)
  if (!isAccountCurrent(account, identity)) {
    return c.json({ error: 'This account has been switched off or needs a fresh sign-in' }, 403)
  }
  return { account, uid: identity.uid }
}

async function clinicStaff(
  c: Context<{ Bindings: DistrictEnv }>,
  verify: IdentityVerifier,
): Promise<ClinicAccount | Response> {
  const access = await districtAccess(c, verify)
  if (access instanceof Response) return access
  if (access.account.role !== 'clinic') return c.json({ error: 'This account is not clinic staff' }, 403)
  return access.account
}

async function sessionInfo(c: Context<{ Bindings: DistrictEnv }>, verify: IdentityVerifier) {
  const access = await districtAccess(c, verify)
  if (access instanceof Response) return access
  const { uid, account } = access
  return c.json({
    uid,
    email: account.email,
    role: account.role,
    ...(account.role === 'admin' ? { clinicIds: account.clinicIds } : { clinicId: account.clinicId }),
    ...(account.role === 'worker' ? { workerId: account.workerId } : {}),
  })
}

async function clinicQueue(c: Context<{ Bindings: DistrictEnv }>, verify: IdentityVerifier) {
  const account = await clinicStaff(c, verify)
  if (account instanceof Response) return account

  let rows
  try {
    // In Firestore-only mode the queue is read from the district's documents.
    const token = firestoreMode(c.env) === 'only'
      ? await firestoreAccessToken(c.env.FIRESTORE_SERVICE_ACCOUNT)
      : undefined
    rows = await listClinicQueue(c.env, account.clinicId, token)
  } catch (cause) {
    if (cause instanceof FirestoreError) {
      return c.json({ error: 'District store unavailable — refresh the queue' }, 502)
    }
    throw cause
  }
  const staff = await listClinicRoster(c.env, account.clinicId)
  const queue: ClinicQueue = {
    clinicId: account.clinicId,
    clinicName: account.clinicName,
    nurse: account.name,
    deskEmail: account.email,
    reviewers: staff.filter((row) => row.role === 'clinic' && row.active).map(({ email, name }) => ({ email, name })),
    generatedAt: new Date().toISOString(),
    ...rows,
  }
  return c.json(queue)
}

async function inboxAction(
  c: Context<{ Bindings: DistrictEnv }>,
  verify: IdentityVerifier,
  kind: ClinicItemKind,
  action: ClinicActionName,
) {
  const account = await clinicStaff(c, verify)
  if (account instanceof Response) return account

  const id = c.req.param('id')
  if (!isItemId(id)) return c.json({ error: 'Invalid item id' }, 400)
  if (!ALLOWED[kind].includes(action)) {
    return c.json({ error: `${action} is not valid for a ${kind}` }, 400)
  }

  // Only the note is taken from the body; who did it comes from the token.
  const body = (await c.req.json().catch(() => ({}))) as { note?: unknown; reviewerEmail?: unknown; outcome?: unknown } | null
  const nurse = account.name
  let note = typeof body?.note === 'string' ? body.note.trim().slice(0, 600) : ''
  if (action === 'outcome') {
    // The outcome code and its note travel together, as JSON in the note —
    // the same way `assign` carries its reviewer.
    if (typeof body?.outcome !== 'string' || !REFERRAL_OUTCOME_CODES.has(body.outcome)) {
      return c.json({ error: 'Choose what happened after arrival' }, 400)
    }
    note = JSON.stringify({ outcome: body.outcome, note })
  }
  let reviewer
  if (action === 'assign' || (kind === 'escalation' && action === 'claim')) {
    const email = action === 'claim' ? account.email
      : typeof body?.reviewerEmail === 'string' ? body.reviewerEmail.trim().toLowerCase() : ''
    const target = await lookupAccount(c.env, email)
    if (target?.role !== 'clinic' || target.clinicId !== account.clinicId || !target.active) {
      return c.json({ error: 'Choose an active reviewer from this clinic' }, 400)
    }
    reviewer = { email: target.email, name: target.name }
  }

  // A note is the point of an acknowledgement and of a clinician's reply.
  if ((action === 'acknowledge' || action === 'answer') && !note) {
    return c.json({ error: 'A note is required' }, 400)
  }

  try {
    const token = firestoreMode(c.env) === 'only'
      ? await firestoreAccessToken(c.env.FIRESTORE_SERVICE_ACCOUNT)
      : undefined
    const outcome = await recordClinicAction(c.env, account.clinicId, { kind, id, action, nurse, note, actorEmail: account.email, reviewer, ...(action === 'outcome' ? { outcome: (JSON.parse(note) as { outcome: string }).outcome as ReferralOutcome } : {}) }, token)
    if (!outcome.ok) return c.json({ error: outcome.error }, outcome.status)
  } catch (error) {
    if (!(error instanceof FirestoreError)) throw error
    return c.json({ error: 'District store unavailable — retry the action' }, 502)
  }

  return c.json({ ok: true, id, action, nurse, note })
}

/** Everyone the clinic can reach, including switched-off accounts. */
async function clinicTeam(c: Context<{ Bindings: DistrictEnv }>, verify: IdentityVerifier) {
  const account = await clinicStaff(c, verify)
  if (account instanceof Response) return account

  const roster = await listClinicRoster(c.env, account.clinicId)
  const wipes = new Map(
    (await listDeviceWipes(c.env, account.clinicId)).map((row) => [row.workerId, row.wipePending]),
  )
  return c.json({
    clinicId: account.clinicId,
    clinicName: account.clinicName,
    canManageAccess: !c.env.ROSTER_READ_ONLY,
    generatedAt: new Date().toISOString(),
    accounts: roster.map((row) => ({
      email: row.email,
      name: row.name,
      role: row.role,
      workerId: row.role === 'worker' ? row.workerId : null,
      active: row.active,
      revokedBefore: row.revokedBefore,
      wipePending: row.role === 'worker' ? (wipes.get(row.workerId ?? '') ?? false) : false,
    })),
  })
}

/** Switch an account on or off. Revocation is immediate, including its tokens. */
async function clinicTeamMember(c: Context<{ Bindings: DistrictEnv }>, verify: IdentityVerifier) {
  const account = await clinicStaff(c, verify)
  if (account instanceof Response) return account
  if (c.env.ROSTER_READ_ONLY) {
    return c.json({ error: 'This deployment manages account access through the district roster' }, 403)
  }

  const body = (await c.req.json().catch(() => ({}))) as { email?: unknown; active?: unknown }
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : ''
  if (!email) return c.json({ error: 'Which email?' }, 400)
  if (typeof body.active !== 'boolean') {
    return c.json({ error: 'Say whether the account should be active' }, 400)
  }
  if (email === account.email && !body.active) {
    return c.json({ error: 'You cannot switch off your own clinic account' }, 400)
  }

  const outcome = await setAccountActive(c.env, account, account.clinicId, email, body.active)
  if (!outcome.ok) return c.json({ error: outcome.error }, outcome.status)

  return c.json({
    ok: true,
    account: {
      email: outcome.account.email,
      name: outcome.account.name,
      role: outcome.account.role,
      active: outcome.account.active,
      revokedBefore: outcome.account.revokedBefore,
    },
  })
}

/**
 * The lost-device half of revocation. Switching the account off already stops
 * the login; this marks that worker's phone for erasure at its next contact.
 * Cancelling clears the flag before the device ever sees it.
 */
async function clinicDeviceWipe(c: Context<{ Bindings: DistrictEnv }>, verify: IdentityVerifier) {
  const account = await clinicStaff(c, verify)
  if (account instanceof Response) return account

  const workerId = c.req.param('workerId') ?? ''
  const roster = await listClinicRoster(c.env, account.clinicId)
  if (!roster.some((row) => row.role === 'worker' && row.workerId === workerId)) {
    return c.json({ error: 'That worker is not in this clinic' }, 404)
  }

  const body = (await c.req.json().catch(() => ({}))) as { wipe?: unknown }
  if (typeof body.wipe !== 'boolean') {
    return c.json({ error: 'Say whether the device should be wiped' }, 400)
  }

  const flag = await setDeviceWipe(c.env, account.clinicId, workerId, body.wipe)
  return c.json({ ok: true, workerId, wipePending: flag.wipePending })
}

/** What the field device asks before it does anything else with signal. */
async function deviceWipeStatus(c: Context<{ Bindings: DistrictEnv }>, verify: IdentityVerifier) {
  const access = await districtAccess(c, verify)
  if (access instanceof Response) return access
  if (access.account.role !== 'worker') {
    return c.json({ error: 'Only a field worker account can check its device' }, 403)
  }
  const flag = await readDeviceWipe(c.env, access.account.clinicId, access.account.workerId)
  return c.json({ wipePending: flag?.wipePending ?? false })
}

/**
 * The device has seen the flag and is about to erase itself, so it says so
 * first: clearing the flag from here stops the next (new) device it signs in
 * on from being wiped in its turn. Best-effort from the device's side.
 */
async function deviceWipeAck(c: Context<{ Bindings: DistrictEnv }>, verify: IdentityVerifier) {
  const access = await districtAccess(c, verify)
  if (access instanceof Response) return access
  if (access.account.role !== 'worker') {
    return c.json({ error: 'Only a field worker account can acknowledge a wipe' }, 403)
  }
  await setDeviceWipe(c.env, access.account.clinicId, access.account.workerId, false)
  return c.json({ ok: true })
}

async function districtAdmin(c: Context<{ Bindings: DistrictEnv }>, verify: IdentityVerifier) {
  const access = await districtAccess(c, verify)
  if (access instanceof Response) return access
  if (access.account.role !== 'admin') return c.json({ error: 'District administrator access is required' }, 403)
  return access.account
}

export interface AssistantProxy {
  video: (role: SignInRole, action: 'status' | 'video', token: string, env: DistrictEnv) => Promise<Response>
  clinicChat: (token: string, env: DistrictEnv) => Promise<Response>
}

async function readProxyChannels(response: Response) {
  const status = (response.ok ? await response.json().catch(() => null) : null) as
    { channels?: { chat?: boolean; video?: boolean } } | null
  return { chat: status?.channels?.chat === true, video: status?.channels?.video === true }
}

const assistantAccessMessage: Record<SignInRole, string> = {
  admin: 'District administrator access is required',
  clinic: 'Clinic staff access is required',
  worker: 'Field worker access is required',
}

async function assistant(c: Context<{ Bindings: DistrictEnv }>, verify: IdentityVerifier, role: SignInRole, action: 'status' | 'chat' | 'video', proxy?: AssistantProxy) {
  if (proxy && (action === 'video' || role === 'clinic')) {
    const token = bearerToken(c)
    if (action === 'chat') return proxy.clinicChat(token, c.env)
    const upstream = await proxy.video(role, action, token, c.env)
    if (action === 'video' || !upstream.ok) return upstream
    const channels = await readProxyChannels(upstream)
    return c.json({ configured: channels.chat, channels })
  }

  const access = await districtAccess(c, verify)
  const account = access instanceof Response ? access : access.account.role === role ? access.account
    : c.json({ error: assistantAccessMessage[role] }, 403)
  const key = c.env.NAPSTER_API_KEY?.trim()
  const chatAgent = napsterChatAgent(c.env, role)
  const videoAgent = napsterVideoAgent(c.env, role)
  if (action === 'status') {
    const denied = account instanceof Response ? account : null
    const chat = !denied && Boolean(key && chatAgent)
    if (!proxy) return denied ?? c.json({ configured: chat, channels: { chat, video: Boolean(key && videoAgent) } })

    const token = bearerToken(c)
    if (!token && denied) return denied
    const upstream = await proxy.video(role, action, token, c.env)
    if (!upstream.ok && denied) return denied
    const { video } = await readProxyChannels(upstream)
    return c.json({ configured: chat, channels: { chat, video } })
  }
  if (account instanceof Response) return account
  if (access instanceof Response) return access
  const agent = action === 'video' ? videoAgent : chatAgent
  if (!key || !agent) return c.json({ error: 'The Napster assistant is not configured for this workspace.' }, 503)

  try {
    const context = await assistantSession({
      role: account.role,
      clinicName: 'clinicName' in account ? account.clinicName : undefined,
      district: account.role === 'worker' ? account.district : undefined,
    }, access.uid)
    return c.json(await startNapsterSession(c.env, account.email, action, key, agent, context))
  } catch (error) {
    if (error instanceof NapsterError) return c.json({ error: error.message }, error.status)
    return c.json({ error: 'The Napster assistant could not connect. Try again.' }, 502)
  }
}

function adminPerson(account: Extract<DistrictAccount, { role: 'worker' | 'clinic' }>): AdminPerson {
  const { email, name, role, clinicId, clinicName, active, updatedAt, revision } = account
  return { email, name, role, clinicId, clinicName, active, updatedAt, revision }
}

async function adminRoster(c: Context<{ Bindings: DistrictEnv }>, verify: IdentityVerifier) {
  const account = await districtAdmin(c, verify)
  if (account instanceof Response) return account
  try {
    const accounts = await listDistrictAccounts(c.env)
    // The administrator's own clinics plus the ones they opened by hand. Nothing
    // outside that scope is listed, so the district stays inside its roster.
    const directory = (await listDirectoryClinics(c.env))
      .filter((clinic) => account.clinicIds.includes(clinic.id) || clinic.createdBy === account.email)
    const ids = [...new Set([...account.clinicIds, ...directory.map((clinic) => clinic.id)])]
    const clinics = ids.map((id) => {
      const people = accounts.flatMap((entry) => entry.role !== 'admin' && entry.clinicId === id ? [adminPerson(entry)] : [])
      const name = directory.find((clinic) => clinic.id === id)?.name ?? people[0]?.clinicName ?? id
      return { id, name, people }
    })
    const roster: AdminRoster = {
      administrator: { email: account.email, name: account.name },
      clinics,
      canManageAccess: !c.env.ROSTER_READ_ONLY,
      canEditRoster: rosterWritable(c.env),
      administrators: accounts.flatMap((entry) => entry.role === 'admin' && entry.clinicIds.every((id) => account.clinicIds.includes(id))
        ? [{ email: entry.email, name: entry.name, clinicIds: entry.clinicIds, active: entry.active, revision: entry.revision }]
        : []),
      generatedAt: new Date().toISOString(),
    }
    return c.json(roster)
  } catch {
    return c.json({ error: 'The district roster is temporarily unavailable' }, 503)
  }
}

async function adminRecords(c: Context<{ Bindings: DistrictEnv }>, verify: IdentityVerifier) {
  const account = await districtAdmin(c, verify)
  if (account instanceof Response) return account
  const clinicId = c.req.query('clinicId')
  if (!clinicId || !account.clinicIds.includes(clinicId)) {
    return c.json({ error: 'That clinic is outside your administrator scope.' }, 404)
  }
  const fromDay = c.req.query('from')
  const throughDay = c.req.query('through')
  const from = reportDay(fromDay)
  const through = reportDay(throughDay)
  if ((fromDay && !from) || (throughDay && !through) || (from && through && from > through)) {
    return c.json({ error: 'Enter a valid reporting period.' }, 400)
  }
  const until = through ? new Date(Date.parse(through) + 86_400_000).toISOString() : null
  const mode = firestoreMode(c.env)
  const sources: RecordSource[] = []
  if (mode !== 'off') sources.push('firestore')
  if (mode !== 'only' && c.env.DB) sources.push('district')
  if (!sources.length) {
    return c.json({ error: 'This deployment has no persistent clinic record store.' }, 503)
  }

  const stores = await Promise.all(sources.map(async (source): Promise<StoreActivity> => {
    try {
      if (source === 'district' && c.env.DB) {
        return { source, status: 'ok', ...await readDistrictActivity(c.env.DB, clinicId, from, until) }
      }
      const token = await firestoreAccessToken(c.env.FIRESTORE_SERVICE_ACCOUNT)
      const collections = ['visits', 'referrals', 'escalations'] as const
      const [[visits, referrals, escalations], latest] = await Promise.all([
        Promise.all(collections.map((collection) => countClinicDocuments(c.env, token, clinicId, collection, from, until))),
        Promise.all(collections.map((collection) => latestClinicDocumentAt(c.env, token, clinicId, collection))),
      ])
      const lastAcceptedAt = latest.flatMap((at) => at ? [at] : []).sort().at(-1) ?? null
      return { source, status: 'ok', counts: { visits, referrals, escalations }, lastAcceptedAt }
    } catch {
      return { source, status: 'unavailable' }
    }
  }))
  const primary = stores.find((store) => store.status === 'ok')
  if (!primary) {
    return c.json({ error: 'The clinic record totals are temporarily unavailable.' }, 503)
  }
  const countsDiffer = stores.some((store) => store.status === 'ok' &&
    (store.counts.visits !== primary.counts.visits || store.counts.referrals !== primary.counts.referrals ||
      store.counts.escalations !== primary.counts.escalations))
  return c.json<AdminRecords>({ ...primary.counts, source: primary.source, stores, countsDiffer, checkedAt: new Date().toISOString() })
}

function reportDay(value?: string): string | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000') || value.startsWith('9999')) return null
  const date = new Date(`${value}T00:00:00.000Z`)
  return Number.isFinite(date.getTime()) && date.toISOString().startsWith(value + 'T') ? date.toISOString() : null
}

/**
 * Today's Napster sessions per account, for the district panel. Only accounts
 * inside the administrator's own clinics are listed, and the total is the sum of
 * those rows, so the panel never reports spend it cannot attribute.
 */
async function adminAssistantSessions(c: Context<{ Bindings: DistrictEnv }>, verify: IdentityVerifier) {
  c.header('cache-control', 'no-store')
  const account = await districtAdmin(c, verify)
  if (account instanceof Response) return account

  let usage
  try {
    usage = await sessionUsageToday(c.env)
  } catch {
    return c.json({ error: 'Assistant session usage is temporarily unavailable.' }, 503)
  }
  if (!usage) return c.json({ error: 'Assistant session usage requires the district database.' }, 503)

  const roster = await listDistrictAccounts(c.env).catch(() => [])
  const visible = new Map<string, AssistantSessionUsage['accounts'][number]>()
  for (const row of roster) {
    if (row.role === 'admin') {
      if (row.clinicIds.some((id) => account.clinicIds.includes(id))) {
        visible.set(row.email, { email: row.email, name: row.name, role: 'admin', used: 0, lastAt: null })
      }
    } else if (account.clinicIds.includes(row.clinicId)) {
      visible.set(row.email, { email: row.email, name: row.name, role: row.role, used: 0, lastAt: null })
    }
  }
  const accounts = usage.accounts.flatMap((row) => {
    const person = visible.get(row.email)
    return person ? [{ ...person, used: row.used, lastAt: row.lastAt }] : []
  })
  return c.json<AssistantSessionUsage>({
    day: usage.day,
    limit: usage.limit,
    total: accounts.reduce((sum, row) => sum + row.used, 0),
    accounts,
  })
}

/**
 * Which desk packs a district has reviewed. Public on purpose: the field and
 * clinic pickers are offered before sign-in, and the answer identifies nobody —
 * locale ids only, never the reviewer's name.
 */
async function reviewedPacks(c: Context<{ Bindings: DistrictEnv }>) {
  c.header('cache-control', 'no-store')
  try {
    const reviews = await listPackReviews(c.env)
    return c.json({ reviewed: reviews.map((review) => review.locale), generatedAt: new Date().toISOString() })
  } catch {
    return c.json({ error: 'The reviewed language packs are temporarily unavailable.' }, 503)
  }
}

async function adminLanguageReview(c: Context<{ Bindings: DistrictEnv }>, verify: IdentityVerifier) {
  c.header('cache-control', 'no-store')
  const account = await districtAdmin(c, verify)
  if (account instanceof Response) return account
  try {
    return c.json({
      reviewed: await listPackReviews(c.env),
      canReview: canReviewPacks(c.env),
      generatedAt: new Date().toISOString(),
    })
  } catch {
    return c.json({ error: 'Language review is temporarily unavailable.' }, 503)
  }
}

async function setLanguageReview(c: Context<{ Bindings: DistrictEnv }>, verify: IdentityVerifier) {
  c.header('cache-control', 'no-store')
  const account = await districtAdmin(c, verify)
  if (account instanceof Response) return account
  if (!canReviewPacks(c.env)) {
    return c.json({ error: 'This deployment manages language review through its configured pack list.' }, 503)
  }
  const body = await c.req.json().catch(() => null) as { locale?: unknown; reviewed?: unknown } | null
  const locale = typeof body?.locale === 'string' ? body.locale.trim() : ''
  if (!isReviewablePack(locale)) {
    return c.json({ error: 'That is not a language pack a district can review.' }, 400)
  }
  if (typeof body?.reviewed !== 'boolean') return c.json({ error: 'Say whether the pack is reviewed.' }, 400)
  try {
    const result = await setPackReview(c.env, locale, body.reviewed, { name: account.name, email: account.email })
    if (!result.ok) return c.json({ error: result.error }, result.status)
    return c.json({ reviewed: await listPackReviews(c.env) })
  } catch {
    return c.json({ error: 'The review could not be saved. Try again.' }, 503)
  }
}

/** Opens a clinic before it has staff, so the directory is the district's own. */
/**
 * One tool call, run against the caller's own roster row.
 *
 * The browser still answers tool calls today (`src/lib/assistantTools.ts`); this
 * route exists so a read can also be answered by the district, which is where a
 * write will have to run. It answers with `result` as a string because
 * `send_function_output` sends an object to the model as `{}`.
 */
async function assistantTool(c: Context<{ Bindings: DistrictEnv }>, verify: IdentityVerifier) {
  c.header('cache-control', 'no-store')
  const access = await districtAccess(c, verify)
  if (access instanceof Response) return access
  const body = await c.req.json().catch(() => null) as
    { callId?: unknown; turnId?: unknown; arguments?: unknown } | null
  if (body?.callId !== undefined && typeof body.callId !== 'string') {
    return c.json({ error: 'The call id must be a string' }, 400)
  }
  if (body?.turnId !== undefined && typeof body.turnId !== 'string') {
    return c.json({ error: 'The turn id must be a string' }, 400)
  }
  const callId = typeof body?.callId === 'string' ? body.callId.trim() : ''
  const turnId = typeof body?.turnId === 'string' ? body.turnId.trim() : ''
  const name = c.req.param('name') ?? ''
  const args = body?.arguments && typeof body.arguments === 'object' && !Array.isArray(body.arguments)
    ? body.arguments as Record<string, unknown>
    : {}

  // A repeated call id is the same call — a reconnect or a double tap — so the
  // district answers with what it already decided instead of proposing twice.
  if (callId) {
    const seen = await readToolCall(c.env, callId)
    if (seen) {
      if (seen.accountEmail !== access.account.email) {
        return c.json({ error: 'That call id belongs to another account' }, 409)
      }
      return c.json({ ok: true, result: seen.result, ...(seen.proposalId ? { proposalId: seen.proposalId } : {}), replay: true })
    }
  }

  const outcome = await executeAssistantTool(name, {
    env: c.env,
    account: access.account,
    callId,
    turnId,
    arguments: args,
  })
  if (callId && outcome.body.ok && outcome.body.proposalId) {
    await rememberToolCall(c.env, {
      callId,
      accountEmail: access.account.email,
      tool: name,
      result: outcome.body.result,
      proposalId: outcome.body.proposalId,
      at: new Date().toISOString(),
    }).catch(() => {})
  }
  return c.json(outcome.body, outcome.status as 200 | 400 | 403 | 404 | 409 | 429 | 501 | 503)
}

/** The proposals this desk has not decided yet. */
async function clinicProposals(c: Context<{ Bindings: DistrictEnv }>, verify: IdentityVerifier) {
  const account = await clinicStaff(c, verify)
  if (account instanceof Response) return account
  return c.json({ clinicId: account.clinicId, proposals: await listProposals(c.env, account.clinicId) })
}

/**
 * A person decides. Approving runs the desk's own acknowledge path, so the
 * record, the ordering rules and the audit row are exactly the ones the button
 * would have produced.
 */
async function clinicProposalDecision(
  c: Context<{ Bindings: DistrictEnv }>,
  verify: IdentityVerifier,
  decision: 'approve' | 'reject',
) {
  c.header('cache-control', 'no-store')
  const account = await clinicStaff(c, verify)
  if (account instanceof Response) return account
  const proposal = await readProposal(c.env, c.req.param('id') ?? '')
  if (!proposal || proposal.clinicId !== account.clinicId) {
    return c.json({ error: 'That proposal is not in this clinic.' }, 404)
  }
  if (proposal.status !== 'proposed') {
    return c.json({ error: 'That proposal was already decided.' }, 409)
  }

  if (decision === 'reject') {
    const rejected = await decideProposal(c.env, proposal.id, { status: 'rejected', decidedBy: account.email })
    if (!rejected) return c.json({ error: 'That proposal was already decided.' }, 409)
    return c.json({ ok: true, proposal: rejected })
  }

  const outcome = await recordClinicAction(c.env, account.clinicId, {
    kind: 'referral',
    id: proposal.targetId,
    action: 'acknowledge',
    nurse: account.name,
    note: proposal.note,
    actorEmail: account.email,
  })
  if (!outcome.ok) {
    // The queue moved under the proposal; record why so the card cannot linger.
    await decideProposal(c.env, proposal.id, {
      status: 'failed',
      decidedBy: account.email,
      error: outcome.error,
    }).catch(() => {})
    return c.json({ error: outcome.error }, outcome.status)
  }
  const applied = await decideProposal(c.env, proposal.id, { status: 'applied', decidedBy: account.email })
  return c.json({ ok: true, proposal: applied ?? { ...proposal, status: 'applied' } })
}

/** Opens a clinic before it has staff, so the directory is the district's own. */
async function adminClinic(c: Context<{ Bindings: DistrictEnv }>, verify: IdentityVerifier) {
  c.header('cache-control', 'no-store')
  const account = await districtAdmin(c, verify)
  if (account instanceof Response) return account
  const body = await c.req.json().catch(() => null) as { name?: unknown; id?: unknown; district?: unknown } | null
  if (!body || typeof body.name !== 'string' || !body.name.trim()) {
    return c.json({ error: 'Give the clinic a name' }, 400)
  }
  const id = (typeof body.id === 'string' && body.id.trim() ? body.id : clinicIdFrom(body.name)).trim()
  try {
    const taken = new Set([
      ...account.clinicIds,
      ...(await listDistrictAccounts(c.env)).flatMap((entry) => (entry.role === 'admin' ? entry.clinicIds : [entry.clinicId])),
    ])
    if (taken.has(id)) return c.json({ error: 'A clinic with that id already exists' }, 409)
    const result = await saveClinic(c.env, {
      id,
      name: body.name,
      createdBy: account.email,
      district: typeof body.district === 'string' ? body.district : undefined,
    })
    if (!result.ok) return c.json({ error: result.error }, result.status)
    return c.json({ clinic: result.clinic })
  } catch {
    return c.json({ error: 'The clinic could not be saved. Try again.' }, 503)
  }
}

async function adminAccess(c: Context<{ Bindings: DistrictEnv }>, verify: IdentityVerifier) {
  const account = await districtAdmin(c, verify)
  if (account instanceof Response) return account
  if (c.env.ROSTER_READ_ONLY) {
    return c.json({ error: 'This deployment manages access through the configured roster' }, 403)
  }
  const body = await c.req.json().catch(() => null) as { clinicId?: unknown; email?: unknown; active?: unknown; expectedRevision?: unknown } | null
  if (!body || typeof body.clinicId !== 'string' || typeof body.email !== 'string' || typeof body.active !== 'boolean') {
    return c.json({ error: 'Provide a clinic, an email address, and an access status' }, 400)
  }
  try {
    const revision = body.expectedRevision
    if (revision !== undefined && (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0)) {
      return c.json({ error: 'Invalid roster revision' }, 400)
    }
    const outcome = await setAccountActive(c.env, account, body.clinicId, body.email, body.active, revision)
    if (!outcome.ok) return c.json({ error: outcome.error }, outcome.status)
    return c.json(adminPerson(outcome.account))
  } catch {
    return c.json({ error: 'The access change could not be confirmed. Refresh and try again.' }, 503)
  }
}

function parseAdminChange(value: unknown): AdminChange | null {
  if (!value || typeof value !== 'object') return null
  const input = value as Record<string, unknown>
  const email = typeof input.email === 'string' ? input.email.trim().toLowerCase() : ''
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null
  const revision = input.expectedRevision
  const expectedRevision = typeof revision === 'number' && Number.isSafeInteger(revision) && revision >= 0 ? revision : null
  if (input.operation === 'access' && typeof input.active === 'boolean' && expectedRevision !== null) {
    return { operation: 'access', email, active: input.active, expectedRevision }
  }
  const name = typeof input.name === 'string' ? input.name.trim() : ''
  const role = input.role
  if (input.operation !== 'save' || !name || name.length > 120 || (revision !== null && expectedRevision === null) ||
    (role !== 'worker' && role !== 'clinic' && role !== 'admin') ||
    !Array.isArray(input.clinicIds) || !input.clinicIds.length || (role !== 'admin' && input.clinicIds.length !== 1) ||
    !input.clinicIds.every((id) => typeof id === 'string')) return null
  return { operation: 'save', email, name, role, clinicIds: [...new Set(input.clinicIds as string[])], expectedRevision }
}

async function adminAccounts(c: Context<{ Bindings: DistrictEnv }>, verify: IdentityVerifier) {
  const account = await districtAdmin(c, verify)
  if (account instanceof Response) return account
  if (!rosterWritable(c.env)) return c.json({ error: 'Roster editing requires the district database.' }, 503)
  const change = parseAdminChange(await c.req.json().catch(() => null))
  if (!change) return c.json({ error: 'Check the account details and clinic assignments.' }, 400)
  try {
    const result = await saveAdminAccount(c.env, account, change)
    return result.ok ? c.json({ ok: true }) : c.json({ error: result.error }, result.status)
  } catch {
    return c.json({ error: 'The roster change could not be confirmed. Refresh and try again.' }, 503)
  }
}

async function adminAudit(c: Context<{ Bindings: DistrictEnv }>, verify: IdentityVerifier) {
  const account = await districtAdmin(c, verify)
  if (account instanceof Response) return account
  if (!c.env.DB) return c.json({ error: 'Access history requires the district database.' }, 503)
  const before = Number(c.req.query('before') ?? Number.MAX_SAFE_INTEGER)
  if (!Number.isSafeInteger(before) || before < 1) return c.json({ error: 'Invalid history cursor.' }, 400)
  try {
    return c.json({ events: await listAdminAudit(c.env.DB, account, before) })
  } catch {
    return c.json({ error: 'Access history is temporarily unavailable.' }, 503)
  }
}

/** Read one worker's assigned round, for the clinic's setup surface. */
async function clinicRound(c: Context<{ Bindings: DistrictEnv }>, verify: IdentityVerifier) {
  const account = await clinicStaff(c, verify)
  if (account instanceof Response) return account

  const workerId = (c.req.query('workerId') ?? '').trim()
  if (!workerId) return c.json({ error: 'Name the worker whose round you want' }, 400)

  const roster = await listClinicRoster(c.env, account.clinicId)
  const worker = roster.find((row) => row.role === 'worker' && row.workerId === workerId)
  if (!worker) return c.json({ error: 'That worker is not at this clinic' }, 404)

  const round = await readRound(c.env, account.clinicId, workerId)
  return c.json({
    clinicId: account.clinicId,
    workerId,
    workerName: worker.name,
    households: round.households,
    schedule: round.schedule,
    updatedAt: round.updatedAt,
    updatedBy: round.updatedBy,
    lastDownload: await readRoundDownload(c.env, account.clinicId, workerId),
  })
}

/** Past rounds for one worker, newest first: the undo a bad push needs. */
async function clinicRoundHistory(c: Context<{ Bindings: DistrictEnv }>, verify: IdentityVerifier) {
  const account = await clinicStaff(c, verify)
  if (account instanceof Response) return account

  const workerId = (c.req.query('workerId') ?? '').trim()
  if (!workerId) return c.json({ error: 'Name the worker whose rounds you want' }, 400)

  const roster = await listClinicRoster(c.env, account.clinicId)
  const worker = roster.find((row) => row.role === 'worker' && row.workerId === workerId)
  if (!worker) return c.json({ error: 'That worker is not at this clinic' }, 404)

  return c.json({ revisions: await listRoundRevisions(c.env, account.clinicId, workerId) })
}

async function clinicRoundRestore(c: Context<{ Bindings: DistrictEnv }>, verify: IdentityVerifier) {
  const account = await clinicStaff(c, verify)
  if (account instanceof Response) return account

  const body = (await c.req.json().catch(() => null)) as
    { workerId?: unknown; revision?: unknown; expectedUpdatedAt?: unknown } | null
  if (!body) return c.json({ error: 'Expected a round revision' }, 400)
  const workerId = typeof body.workerId === 'string' ? body.workerId.trim() : ''
  if (!workerId) return c.json({ error: 'Name the worker whose round you want to restore' }, 400)

  const roster = await listClinicRoster(c.env, account.clinicId)
  const worker = roster.find((row) => row.role === 'worker' && row.workerId === workerId)
  if (!worker) return c.json({ error: 'That worker is not at this clinic' }, 404)

  return restoreRound(c, account.clinicId, workerId, account.name, body)
}

/**
 * Write an earlier revision back as the current round. It is a normal save, so
 * the restore is itself a revision and can be undone the same way.
 */
async function restoreRound(
  c: Context<{ Bindings: DistrictEnv }>,
  clinicId: string,
  workerId: string,
  actor: string,
  body: { revision?: unknown; expectedUpdatedAt?: unknown },
): Promise<Response> {
  const revision = typeof body.revision === 'number' ? body.revision : Number.NaN
  if (!Number.isSafeInteger(revision) || revision < 1) return c.json({ error: 'Choose the round to restore' }, 400)
  const expected = body.expectedUpdatedAt
  if (expected != null && (typeof expected !== 'string' || !Number.isFinite(Date.parse(expected)))) {
    return c.json({ error: 'Invalid round revision' }, 400)
  }

  const saved = await readRoundRevision(c.env, clinicId, workerId, revision)
  if (!saved) return c.json({ error: 'That earlier round is no longer kept' }, 404)

  const stored = await writeRound(
    c.env,
    clinicId,
    workerId,
    { households: saved.households, schedule: saved.schedule },
    actor,
    expected,
    'restore',
  )
  if (!stored) return c.json({ error: 'The round changed at another desk. Reload before restoring.' }, 409)
  return c.json({
    ok: true,
    workerId,
    households: stored.households.length,
    schedule: stored.schedule.length,
    updatedAt: stored.updatedAt,
  })
}

/** Replace one worker's round. The whole round is validated before any of it is stored. */
async function saveClinicRound(c: Context<{ Bindings: DistrictEnv }>, verify: IdentityVerifier) {
  const account = await clinicStaff(c, verify)
  if (account instanceof Response) return account

  const body = (await c.req.json().catch(() => null)) as { workerId?: unknown; expectedUpdatedAt?: unknown } | null
  if (!body || typeof body !== 'object') return c.json({ error: 'Expected a round' }, 400)
  const workerId = typeof body.workerId === 'string' ? body.workerId.trim() : ''
  if (!workerId) return c.json({ error: 'Name the worker this round belongs to' }, 400)

  const roster = await listClinicRoster(c.env, account.clinicId)
  const worker = roster.find((row) => row.role === 'worker' && row.workerId === workerId)
  if (!worker) return c.json({ error: 'That worker is not at this clinic' }, 404)

  const expected = body.expectedUpdatedAt
  if (expected != null && (typeof expected !== 'string' || !Number.isFinite(Date.parse(expected)))) {
    return c.json({ error: 'Invalid round revision' }, 400)
  }
  const round = validateRound(body)
  if (!round.ok) return c.json({ error: round.error }, 400)

  const stored = await writeRound(
    c.env,
    account.clinicId,
    workerId,
    { households: round.households, schedule: round.schedule },
    account.name,
    expected,
  )
  if (!stored) return c.json({ error: 'The round changed at another desk. Copy any edits and reload before saving.' }, 409)
  return c.json({
    ok: true,
    workerId,
    households: stored.households.length,
    schedule: stored.schedule.length,
    updatedAt: stored.updatedAt,
  })
}

/* ------------------------------------------------- district round surfaces */

/**
 * A district administrator covers several clinics. Everything below resolves a
 * worker only inside that scope, so one district cannot read another's rounds.
 */
async function districtWorker(
  c: Context<{ Bindings: DistrictEnv }>,
  clinicIds: string[],
  workerId: string,
): Promise<{ workerId: string; clinicId: string; name: string } | Response> {
  const roster = await listDistrictAccounts(c.env)
  const worker = roster.find((row) =>
    row.role === 'worker' && row.workerId === workerId && clinicIds.includes(row.clinicId))
  if (!worker || worker.role !== 'worker') {
    return c.json({ error: 'That worker is outside your clinics' }, 404)
  }
  return { workerId: worker.workerId, clinicId: worker.clinicId, name: worker.name }
}

async function districtRounds(c: Context<{ Bindings: DistrictEnv }>, verify: IdentityVerifier) {
  const account = await districtAdmin(c, verify)
  if (account instanceof Response) return account

  const roster = await listDistrictAccounts(c.env)
  const workers = []
  for (const row of roster) {
    if (row.role !== 'worker' || !account.clinicIds.includes(row.clinicId)) continue
    const round = await readRound(c.env, row.clinicId, row.workerId)
    const download = await readRoundDownload(c.env, row.clinicId, row.workerId)
    workers.push({
      workerId: row.workerId,
      name: row.name,
      email: row.email,
      clinicId: row.clinicId,
      clinicName: row.clinicName,
      active: row.active,
      households: round.households.length,
      visits: round.schedule.length,
      roundUpdatedAt: round.updatedAt,
      updatedBy: round.updatedBy,
      lastDownloadAt: download?.at ?? null,
      downloadedRoundAt: download?.roundUpdatedAt ?? null,
    })
  }
  workers.sort((a, b) => a.clinicName.localeCompare(b.clinicName) || a.name.localeCompare(b.name))
  return c.json({ workers })
}

async function districtRoundGet(c: Context<{ Bindings: DistrictEnv }>, verify: IdentityVerifier) {
  const account = await districtAdmin(c, verify)
  if (account instanceof Response) return account

  const workerId = (c.req.query('workerId') ?? '').trim()
  if (!workerId) return c.json({ error: 'Name the worker whose round you want' }, 400)
  const target = await districtWorker(c, account.clinicIds, workerId)
  if (target instanceof Response) return target

  const round = await readRound(c.env, target.clinicId, target.workerId)
  return c.json({
    clinicId: target.clinicId,
    workerId: target.workerId,
    workerName: target.name,
    households: round.households,
    schedule: round.schedule,
    updatedAt: round.updatedAt,
    updatedBy: round.updatedBy,
    lastDownload: await readRoundDownload(c.env, target.clinicId, target.workerId),
  })
}

async function districtRoundSave(c: Context<{ Bindings: DistrictEnv }>, verify: IdentityVerifier) {
  const account = await districtAdmin(c, verify)
  if (account instanceof Response) return account

  const body = (await c.req.json().catch(() => null)) as
    { workerId?: unknown; expectedUpdatedAt?: unknown } | null
  if (!body || typeof body !== 'object') return c.json({ error: 'Expected a round' }, 400)
  const workerId = typeof body.workerId === 'string' ? body.workerId.trim() : ''
  if (!workerId) return c.json({ error: 'Name the worker this round belongs to' }, 400)
  const target = await districtWorker(c, account.clinicIds, workerId)
  if (target instanceof Response) return target

  const expected = body.expectedUpdatedAt
  if (expected != null && (typeof expected !== 'string' || !Number.isFinite(Date.parse(expected)))) {
    return c.json({ error: 'Invalid round revision' }, 400)
  }
  const round = validateRound(body)
  if (!round.ok) return c.json({ error: round.error }, 400)

  const stored = await writeRound(
    c.env,
    target.clinicId,
    target.workerId,
    { households: round.households, schedule: round.schedule },
    `${account.name} (district)`,
    expected,
  )
  if (!stored) return c.json({ error: 'The round changed at another desk. Copy any edits and reload before saving.' }, 409)
  return c.json({
    ok: true,
    workerId: target.workerId,
    households: stored.households.length,
    schedule: stored.schedule.length,
    updatedAt: stored.updatedAt,
  })
}

async function districtRoundHistory(c: Context<{ Bindings: DistrictEnv }>, verify: IdentityVerifier) {
  const account = await districtAdmin(c, verify)
  if (account instanceof Response) return account

  const workerId = (c.req.query('workerId') ?? '').trim()
  if (!workerId) return c.json({ error: 'Name the worker whose rounds you want' }, 400)
  const target = await districtWorker(c, account.clinicIds, workerId)
  if (target instanceof Response) return target

  return c.json({ revisions: await listRoundRevisions(c.env, target.clinicId, target.workerId) })
}

async function districtRoundRestore(c: Context<{ Bindings: DistrictEnv }>, verify: IdentityVerifier) {
  const account = await districtAdmin(c, verify)
  if (account instanceof Response) return account

  const body = (await c.req.json().catch(() => null)) as
    { workerId?: unknown; revision?: unknown; expectedUpdatedAt?: unknown } | null
  if (!body) return c.json({ error: 'Expected a round revision' }, 400)
  const workerId = typeof body.workerId === 'string' ? body.workerId.trim() : ''
  if (!workerId) return c.json({ error: 'Name the worker whose round you want to restore' }, 400)
  const target = await districtWorker(c, account.clinicIds, workerId)
  if (target instanceof Response) return target

  return restoreRound(c, target.clinicId, target.workerId, `${account.name} (district)`, body)
}

/** Every round push across the administrator's clinics: the round audit trail. */
async function adminRounds(c: Context<{ Bindings: DistrictEnv }>, verify: IdentityVerifier) {
  const account = await districtAdmin(c, verify)
  if (account instanceof Response) return account
  return c.json({ pushes: await listRoundPushes(c.env, account.clinicIds) })
}

export function registerClinicRoutes(
  instance: Hono<{ Bindings: DistrictEnv }>,
  verify: IdentityVerifier,
) {
  instance.get('/api/clinic/queue', (c) => clinicQueue(c, verify))
  instance.get('/api/clinic/team', (c) => clinicTeam(c, verify))
  instance.post('/api/clinic/team', (c) => clinicTeamMember(c, verify))
  instance.post('/api/clinic/devices/:workerId/wipe', (c) => clinicDeviceWipe(c, verify))
  instance.get('/api/device/wipe', (c) => deviceWipeStatus(c, verify))
  instance.post('/api/device/wipe-ack', (c) => deviceWipeAck(c, verify))
  instance.get('/api/clinic/round', (c) => clinicRound(c, verify))
  instance.put('/api/clinic/round', (c) => saveClinicRound(c, verify))
  instance.get('/api/clinic/round/history', (c) => clinicRoundHistory(c, verify))
  instance.post('/api/clinic/round/restore', (c) => clinicRoundRestore(c, verify))
  instance.get('/api/district/rounds', (c) => districtRounds(c, verify))
  instance.get('/api/district/round', (c) => districtRoundGet(c, verify))
  instance.put('/api/district/round', (c) => districtRoundSave(c, verify))
  instance.get('/api/district/round/history', (c) => districtRoundHistory(c, verify))
  instance.post('/api/district/round/restore', (c) => districtRoundRestore(c, verify))
  instance.get('/api/admin/rounds', (c) => adminRounds(c, verify))
  instance.post('/api/clinic/referrals/:id/claim', (c) =>
    inboxAction(c, verify, 'referral', 'claim'),
  )
  instance.post('/api/clinic/referrals/:id/acknowledge', (c) =>
    inboxAction(c, verify, 'referral', 'acknowledge'),
  )
  instance.post('/api/clinic/referrals/:id/arrive', (c) =>
    inboxAction(c, verify, 'referral', 'arrive'),
  )
  instance.post('/api/clinic/referrals/:id/outcome', (c) =>
    inboxAction(c, verify, 'referral', 'outcome'),
  )
  instance.post('/api/clinic/escalations/:id/claim', (c) =>
    inboxAction(c, verify, 'escalation', 'claim'),
  )
  instance.post('/api/clinic/escalations/:id/assign', (c) =>
    inboxAction(c, verify, 'escalation', 'assign'),
  )
  instance.post('/api/clinic/escalations/:id/answer', (c) =>
    inboxAction(c, verify, 'escalation', 'answer'),
  )
}

/**
 * App Check gate for the routes that write into the district: the sync batch and
 * the desk's escalation actions. Off unless `APP_CHECK_REQUIRED` is set; when
 * on, a missing or invalid token is refused before identity is even read.
 */
async function requireAppCheck(
  c: Context<{ Bindings: DistrictEnv }>,
  next: Next,
): Promise<Response | void> {
  if (!appCheckRequired(c.env)) return next()
  const token = c.req.header('x-firebase-appcheck') ?? ''
  if (!(await verifyAppCheckToken(token, c.env))) {
    return c.json({ error: 'App Check verification failed' }, 401)
  }
  return next()
}

/**
 * The API with its identity verifier attached. Tests pass their own verifier so
 * the auth contract can be exercised without reaching Google's key server.
 */
export function createApp(verify: IdentityVerifier = verifyFirebaseToken, assistantProxy?: AssistantProxy) {
  const instance = new Hono<{ Bindings: DistrictEnv }>()
  instance.use('/api/*', rateLimit)
  instance.route('/', app)
  instance.use('/api/sync', requireAppCheck)
  instance.use('/api/clinic/escalations/*', requireAppCheck)
  instance.get('/api/session', (c) => sessionInfo(c, verify))
  instance.get('/api/admin/roster', (c) => adminRoster(c, verify))
  instance.get('/api/admin/records', (c) => adminRecords(c, verify))
  instance.post('/api/admin/access', (c) => adminAccess(c, verify))
  instance.post('/api/admin/accounts', (c) => adminAccounts(c, verify))
  instance.post('/api/admin/clinics', (c) => adminClinic(c, verify))
  instance.get('/api/admin/audit', (c) => adminAudit(c, verify))
  for (const role of Object.keys(ASSISTANT_PATHS) as SignInRole[]) {
    const path = ASSISTANT_PATHS[role]
    instance.get(`${path}/status`, (c) => assistant(c, verify, role, 'status', assistantProxy))
    instance.post(`${path}/connection`, (c) => assistant(c, verify, role, 'chat', assistantProxy))
    instance.post(`${path}/video`, (c) => assistant(c, verify, role, 'video', assistantProxy))
  }
  instance.get('/api/admin/assistant/sessions', (c) => adminAssistantSessions(c, verify))
  instance.post('/api/assistant/tools/:name', (c) => assistantTool(c, verify))
  instance.get('/api/clinic/assistant/proposals', (c) => clinicProposals(c, verify))
  instance.post('/api/clinic/assistant/proposals/:id/approve', (c) => clinicProposalDecision(c, verify, 'approve'))
  instance.post('/api/clinic/assistant/proposals/:id/reject', (c) => clinicProposalDecision(c, verify, 'reject'))
  instance.get('/api/languages/reviewed', (c) => reviewedPacks(c))
  instance.get('/api/admin/languages', (c) => adminLanguageReview(c, verify))
  instance.post('/api/admin/languages', (c) => setLanguageReview(c, verify))
  instance.get('/api/schedule', (c) => handleSchedule(c, verify))
  instance.get('/api/referrals/progress', async (c) => {
    const access = await districtAccess(c, verify)
    if (access instanceof Response) return access
    const { account } = access
    if (account.role !== 'worker') return c.json({ error: 'Field worker access is required' }, 403)
    try {
      const token = firestoreMode(c.env) === 'only'
        ? await firestoreAccessToken(c.env.FIRESTORE_SERVICE_ACCOUNT)
        : undefined
      return c.json(await listFieldProgress(c.env, account.clinicId, account.workerId, token))
    } catch {
      return c.json({ error: 'Referral progress is temporarily unavailable' }, 503)
    }
  })
  instance.post('/api/sync', (c) => handleSync(c, verify))
  registerClinicRoutes(instance, verify)
  return instance
}

/**
 * A small in-isolate limiter for the two write surfaces. It is not a district
 * quota — Cloudflare sits in front of that — but it stops one device or one
 * script from hammering sign-in-adjacent endpoints in a loop.
 */
const buckets = new Map<string, { count: number; resetAt: number }>()
const LIMITS: Array<{ prefix: string; max: number; scope?: string }> = [
  ...Object.values(ASSISTANT_PATHS).flatMap((path) => ['connection', 'video'].map((channel) => ({
    prefix: `${path}/${channel}`, max: 10, scope: 'napster:',
  }))),
  { prefix: '/api/sync', max: 300 },
  { prefix: '/api/clinic', max: 600 },
  { prefix: '/api/languages', max: 120 },
  { prefix: '/api/admin', max: 300 },
]
const WINDOW_MS = 60_000

async function rateLimit(c: Context<{ Bindings: DistrictEnv }>, next: Next) {
  const path = c.req.path
  const limit = LIMITS.find((entry) => path.startsWith(entry.prefix))
  if (!limit) return next()

  const token = bearerToken(c)
  const key = `${limit.scope ?? ''}${c.req.header('cf-connecting-ip') ?? 'local'}:${token.slice(-32) || 'anonymous'}`
  const now = Date.now()
  const bucket = buckets.get(key)
  if (!bucket || bucket.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + WINDOW_MS })
    if (buckets.size > 5000) {
      for (const [entry, value] of buckets) if (value.resetAt <= now) buckets.delete(entry)
    }
    return next()
  }
  if (bucket.count >= limit.max) {
    c.header('retry-after', String(Math.max(1, Math.ceil((bucket.resetAt - now) / 1000))))
    return c.json({ error: 'Too many requests — wait a moment and try again' }, 429)
  }
  bucket.count += 1
  return next()
}

export default createApp()
