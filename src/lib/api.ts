import type { Answers, GuidanceItem, SecondOpinion, VisitReason } from '../types'

/** Only the D1-backed district Worker serves this versioned entry point. */
export const DISTRICT_WORKER_PREFIX = '/district/v1'

export interface OpinionProgress {
  id: string
  reviewer: string | null
  reply: { note: string; by: string; at: string } | null
}

export interface ReferralProgress {
  id: string
  nurse: string | null
  claimedAt: string | null
  acknowledgedAt: string | null
  ackNote: string | null
  arrivedAt: string | null
  outcome: 'seen' | 'treated' | 'referred_on' | 'other' | null
  outcomeNote: string | null
  outcomeAt: string | null
}

/**
 * Build-time origins from `.env`, without a trailing slash. The optional chain
 * keeps this module importable by the unit tests, which run outside Vite where
 * `import.meta.env` does not exist.
 */
const API_BASE = (import.meta.env?.VITE_API_BASE ?? '').trim().replace(/\/+$/, '')
const APP_ORIGIN = (import.meta.env?.VITE_APP_ORIGIN ?? '').trim().replace(/\/+$/, '')

/**
 * Where the district lives.
 *
 * The web app is served by the district itself, so `/api/…` stays relative and
 * the base is empty. The installed apps are served from their own bundle
 * (`https://localhost` on Android, `capacitor://localhost` on iOS), where no API
 * exists, so `VITE_API_BASE` names the deployed district (see NATIVE.md).
 */
export function districtUrl(path: string): string {
  return `${API_BASE}${path}`
}

/**
 * A hosted-app URL for links that open outside this bundle — the Firebase
 * verification and password-reset emails. On the web that is the current
 * origin; the installed app has no useful origin of its own, so it must set
 * `VITE_APP_ORIGIN`.
 */
export function appUrl(path: string): string {
  return `${APP_ORIGIN || window.location.origin}${path}`
}

export interface SyncVisitPayload {
  /** Device-minted, reused on every retry. */
  id: string
  householdId: string
  reason: VisitReason
  completedAt: string
  answers: Answers
  guidance: string[]
  summary: string
  /** Audit: the pack in force when the worker recorded the visit. */
  protocolVersion?: string
  /** Audit: whether that pack matched its signed hash on the device. */
  packVerified?: boolean
  /** The household was not on the round the district assigned that day. */
  walkIn?: boolean
}

export interface SyncReferralPayload {
  id: string
  visitId: string
  householdId: string
  distanceKm: number
  /** Coarse estimate for transport planning. */
  dangerSign: string
  urgency: 'same-day' | 'immediate'
  note: string
  createdAt: string
}

export interface SyncEscalationPayload {
  id: string
  visitId: string
  householdId: string
  summary: string
  flags: string[]
  createdAt: string
  /** The visit's reason, used to shape the second opinion. */
  reason?: VisitReason
}

export interface SyncRequest {
  workerId: string
  clinicId: string
  /** Scope of the encrypted records on this device, checked against the verified token. */
  actorUid?: string
  clientTime: string
  /** One id per attempt, so a resend can be traced back to its first try. */
  batchId: string
  visits: SyncVisitPayload[]
  referrals: SyncReferralPayload[]
  escalations: SyncEscalationPayload[]
}

export type SyncItemStatus = 'accepted' | 'duplicate' | 'rejected'

/** One receipt per item, whether it was stored, recognised as a resend, or refused. */
export interface SyncItemResult {
  id: string
  status: SyncItemStatus
  reason?: string
}

export interface SyncReferralResult extends SyncItemResult {
  receivedAt?: string
  clinicAck?: string
}

export interface SyncEscalationResult extends SyncItemResult {
  answeredAt?: string
  answer?: SecondOpinion
}

export interface SyncResponse {
  batchId: string
  receivedAt: string
  /** Count of new visit records, not counting recognised resends. */
  visitsAccepted: number
  visits: SyncItemResult[]
  referrals: SyncReferralResult[]
  escalations: SyncEscalationResult[]
  protocol: { version: string; publishedAt: string; title: string }
}

export interface ScheduleResponse {
  workerId: string
  generatedAt: string
  households: unknown[]
  schedule: unknown[]
}

/** Raised when a network call is attempted with no signal. */
export class OfflineError extends Error {
  constructor(message = 'No signal') {
    super(message)
    this.name = 'OfflineError'
  }
}

export function guidanceIds(items: GuidanceItem[]): string[] {
  return items.map((item) => item.ruleId)
}
