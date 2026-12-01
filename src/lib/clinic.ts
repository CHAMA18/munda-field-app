import type { Household, ScheduledVisit, SecondOpinion } from '../types'

/**
 * Shapes shared by the district Worker and the clinic inbox screen.
 *
 * The inbox is the receiving half of the handoff: the queue the device syncs
 * into, plus what the triage desk has done about each item.
 */

export type ClinicItemKind = 'referral' | 'escalation'
export type ClinicActionName = 'claim' | 'acknowledge' | 'arrive' | 'outcome' | 'assign' | 'answer'

/**
 * What happened to the mother or baby after arrival. Recorded by the clinic,
 * so the referral is a closed care record and not just a delivered message.
 */
export type ReferralOutcome = 'seen' | 'treated' | 'referred_on' | 'other'

export const REFERRAL_OUTCOMES: { code: ReferralOutcome; label: string }[] = [
  { code: 'seen', label: 'Seen at the clinic' },
  { code: 'treated', label: 'Treatment started' },
  { code: 'referred_on', label: 'Referred on to a higher level' },
  { code: 'other', label: 'Other' },
]

export type ReferralStage = 'new' | 'claimed' | 'acknowledged' | 'arrived'
export type EscalationStage = 'new' | 'claimed' | 'answered'

export interface ClinicReferralItem {
  kind: 'referral'
  id: string
  visitId: string | null
  householdLabel: string
  village: string
  distanceKm: number | null
  location: string
  dangerSign: string
  urgency: 'same-day' | 'immediate' | string
  note: string
  createdAt: string | null
  receivedAt: string | null
  stage: ReferralStage
  nurse: string | null
  claimedAt: string | null
  acknowledgedAt: string | null
  ackNote: string | null
  arrivedAt: string | null
  outcome: ReferralOutcome | null
  outcomeNote: string | null
  outcomeAt: string | null
}

export interface ClinicEscalationItem {
  kind: 'escalation'
  id: string
  visitId: string | null
  summary: string
  flags: string[]
  createdAt: string | null
  receivedAt: string | null
  stage: EscalationStage
  nurse: string | null
  claimedAt: string | null
  answeredAt: string | null
  answerNote: string | null
  reviewer: { email: string; name: string } | null
  /** The provisional reply the district desk generated at sync time. */
  simulated: SecondOpinion | null
}

export interface ClinicQueue {
  clinicId: string
  clinicName: string
  nurse: string
  deskEmail: string
  reviewers: { email: string; name: string }[]
  generatedAt: string
  referrals: ClinicReferralItem[]
  escalations: ClinicEscalationItem[]
}

export interface ClinicActionRequest {
  kind: ClinicItemKind
  id: string
  action: ClinicActionName
  /** Set by the Worker from the verified account, never by the browser. */
  nurse: string
  note?: string
  actorEmail?: string
  reviewer?: { email: string; name: string }
  outcome?: ReferralOutcome
}

/** What the desk's browser is allowed to say: the action and its note. */
export type ClinicActionInput = Pick<ClinicActionRequest, 'kind' | 'id' | 'action' | 'note' | 'outcome'> & { reviewerEmail?: string }

/** The desk's Firebase ID token; the server derives the nurse from it. */
const bearer = (idToken: string) => ({ authorization: `Bearer ${idToken}` })

/** Identity plus App Check: the escalation routes require both when enforced. */
async function deskHeaders(
  idToken: string,
  extra: Record<string, string> = {},
): Promise<Record<string, string>> {
  const headers: Record<string, string> = { ...extra, ...bearer(idToken) }
  const { appCheckToken } = await import('./appcheck')
  const appCheck = await appCheckToken()
  if (appCheck) headers['x-firebase-appcheck'] = appCheck
  return headers
}

/** A refused desk call, with the status so an expired session can be told apart. */
export class ClinicRequestError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
    this.name = 'ClinicRequestError'
  }
}

async function failure(response: Response, fallback: string): Promise<ClinicRequestError> {
  const body = (await response.json().catch(() => ({}))) as { error?: string }
  return new ClinicRequestError(
    response.status,
    body.error ?? `${fallback} (${response.status})`,
  )
}

/** The desk's token is the problem, not the request: only a fresh sign-in helps. */
export const isSessionExpired = (cause: unknown): boolean =>
  cause instanceof ClinicRequestError && cause.status === 401

/**
 * What the board shows for a failed desk call, or null when the session is over.
 * A 401 signs the desk out, which returns it to the sign-in screen and stops the
 * queue poll — retrying a refused token forever is not a status message.
 */
export function clinicErrorMessage(cause: unknown, onSignOut: () => void): string | null {
  if (isSessionExpired(cause)) {
    onSignOut()
    return null
  }
  return cause instanceof Error ? cause.message : 'The clinic desk is unavailable.'
}

export interface ClinicTeamMember {
  email: string
  name: string
  role: 'worker' | 'clinic'
  workerId: string | null
  active: boolean
  revokedBefore: string | null
  /** The clinic has asked this worker's device to erase itself. */
  wipePending?: boolean
}

export interface ClinicTeam {
  clinicId: string
  clinicName: string
  canManageAccess?: boolean
  generatedAt: string
  accounts: ClinicTeamMember[]
}

export interface RoundDownload {
  at: string
  /** The version of the round the device received, or null when it had none. */
  roundUpdatedAt: string | null
}

export interface RoundRevisionSummary {
  revision: number
  at: string
  by: string
  action: 'save' | 'restore'
  households: number
  visits: number
}

export interface ClinicRound {
  clinicId: string
  workerId: string
  workerName: string
  households: Household[]
  schedule: ScheduledVisit[]
  updatedAt: string | null
  updatedBy: string | null
  lastDownload: RoundDownload | null
}

/** The roster with revocation state, for the desk's setup surface. */
export async function fetchClinicTeam(idToken: string): Promise<ClinicTeam> {
  const response = await fetch('/api/clinic/team', {
    headers: await deskHeaders(idToken, { accept: 'application/json' }),
  })
  if (!response.ok) throw await failure(response, 'Team unavailable')
  return (await response.json()) as ClinicTeam
}

/** Mark a worker's device for erasure at its next contact — or cancel that. */
export async function setDeviceWipe(
  idToken: string,
  workerId: string,
  wipe: boolean,
): Promise<void> {
  const response = await fetch(`/api/clinic/devices/${encodeURIComponent(workerId)}/wipe`, {
    method: 'POST',
    headers: await deskHeaders(idToken, { 'content-type': 'application/json' }),
    body: JSON.stringify({ wipe }),
  })
  if (!response.ok) throw await failure(response, 'Wipe request failed')
}

/** Switch a roster account on or off; a revoked session dies on its next call. */
export async function setClinicAccountActive(
  idToken: string,
  email: string,
  active: boolean,
): Promise<void> {
  const response = await fetch('/api/clinic/team', {
    method: 'POST',
    headers: await deskHeaders(idToken, { 'content-type': 'application/json' }),
    body: JSON.stringify({ email, active }),
  })
  if (!response.ok) throw await failure(response, 'Team change failed')
}

export async function fetchClinicRound(idToken: string, workerId: string): Promise<ClinicRound> {
  const response = await fetch(`/api/clinic/round?workerId=${encodeURIComponent(workerId)}`, {
    headers: await deskHeaders(idToken, { accept: 'application/json' }),
  })
  if (!response.ok) throw await failure(response, 'Round unavailable')
  return (await response.json()) as ClinicRound
}

/** Replace one worker's round. The worker's device picks it up at its next sync. */
export async function saveClinicRound(
  idToken: string,
  workerId: string,
  round: { households: Household[]; schedule: ScheduledVisit[]; expectedUpdatedAt: string | null },
): Promise<{ updatedAt: string }> {
  const response = await fetch('/api/clinic/round', {
    method: 'PUT',
    headers: await deskHeaders(idToken, { 'content-type': 'application/json' }),
    body: JSON.stringify({ workerId, ...round }),
  })
  if (!response.ok) throw await failure(response, 'Round could not be saved')
  return (await response.json()) as { updatedAt: string }
}

/** Past rounds, newest first, so a bad push can be undone. */
export async function fetchClinicRoundHistory(
  idToken: string,
  workerId: string,
): Promise<{ revisions: RoundRevisionSummary[] }> {
  const response = await fetch(`/api/clinic/round/history?workerId=${encodeURIComponent(workerId)}`, {
    headers: await deskHeaders(idToken, { accept: 'application/json' }),
  })
  if (!response.ok) throw await failure(response, 'Round history unavailable')
  return (await response.json()) as { revisions: RoundRevisionSummary[] }
}

/** Write an earlier revision back as the current round. */
export async function restoreClinicRound(
  idToken: string,
  workerId: string,
  revision: number,
  expectedUpdatedAt: string | null,
): Promise<{ updatedAt: string; households: number; schedule: number }> {
  const response = await fetch('/api/clinic/round/restore', {
    method: 'POST',
    headers: await deskHeaders(idToken, { 'content-type': 'application/json' }),
    body: JSON.stringify({ workerId, revision, expectedUpdatedAt }),
  })
  if (!response.ok) throw await failure(response, 'Round could not be restored')
  return (await response.json()) as { updatedAt: string; households: number; schedule: number }
}

/**
 * A change the assistant proposed from the desk's own conversation.
 *
 * It is a row, not a message: approving it runs the desk's acknowledge path
 * (same record, same audit), and rejecting it leaves the queue untouched.
 */
export interface ClinicProposal {
  id: string
  tool: string
  targetId: string
  note: string
  status: 'proposed' | 'applied' | 'rejected' | 'failed'
  accountName: string
  accountEmail: string
  createdAt: string
  decidedAt: string | null
  decidedBy: string | null
  error: string | null
}

/** Undecided proposals for this desk, oldest first. */
export async function fetchClinicProposals(idToken: string): Promise<ClinicProposal[]> {
  const response = await fetch('/api/clinic/assistant/proposals', {
    headers: await deskHeaders(idToken, { accept: 'application/json' }),
  })
  if (!response.ok) throw await failure(response, 'Proposals unavailable')
  const body = (await response.json()) as { proposals?: ClinicProposal[] }
  return body.proposals ?? []
}

/** One person decides; the district applies it once, whoever presses first. */
export async function decideClinicProposal(
  idToken: string,
  id: string,
  decision: 'approve' | 'reject',
): Promise<void> {
  const response = await fetch(`/api/clinic/assistant/proposals/${encodeURIComponent(id)}/${decision}`, {
    method: 'POST',
    headers: await deskHeaders(idToken, { 'content-type': 'application/json' }),
  })
  if (!response.ok) throw await failure(response, 'Proposal could not be decided')
}

export async function fetchClinicQueue(idToken: string): Promise<ClinicQueue> {
  const response = await fetch('/api/clinic/queue', {
    headers: await deskHeaders(idToken, { accept: 'application/json' }),
  })
  if (!response.ok) throw await failure(response, 'Queue unavailable')
  return (await response.json()) as ClinicQueue
}

export async function sendClinicAction(
  idToken: string,
  input: ClinicActionInput,
): Promise<void> {
  const collection = input.kind === 'referral' ? 'referrals' : 'escalations'
  const response = await fetch(`/api/clinic/${collection}/${encodeURIComponent(input.id)}/${input.action}`, {
    method: 'POST',
    headers: await deskHeaders(idToken, { 'content-type': 'application/json' }),
    body: JSON.stringify({ note: input.note ?? '', reviewerEmail: input.reviewerEmail, outcome: input.outcome }),
  })
  if (!response.ok) throw await failure(response, 'Action failed')
}
