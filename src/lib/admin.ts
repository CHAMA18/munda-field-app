import { requestDistrictJson } from './districtRequest'
import type { Household, ScheduledVisit } from '../types'

export interface AdminPerson {
  email: string
  name: string
  role: 'worker' | 'clinic'
  clinicId: string
  clinicName: string
  active: boolean
  updatedAt: string | null
  revision: number
}

export interface AdminClinic {
  id: string
  name: string
  people: AdminPerson[]
}

export interface AdminRoster {
  administrator: { name: string; email: string }
  clinics: AdminClinic[]
  canManageAccess: boolean
  canEditRoster: boolean
  administrators: AdminManager[]
  generatedAt: string
}

export interface AdminManager {
  email: string
  name: string
  clinicIds: string[]
  active: boolean
  revision: number
}

export type AdminChange =
  | { operation: 'save'; email: string; name: string; role: 'admin' | AdminPerson['role']; clinicIds: string[]; expectedRevision: number | null }
  | { operation: 'access'; email: string; active: boolean; expectedRevision: number }

type AuditState = Pick<AdminManager, 'name' | 'clinicIds' | 'active'> & { role: 'admin' | AdminPerson['role'] }
export interface AdminAuditEvent {
  id: number
  at: string
  email: string
  actor: { email: string; name: string }
  before: AuditState | null
  after: AuditState
}

export interface RoundDownloadState {
  at: string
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

export interface DistrictWorkerRound {
  workerId: string
  name: string
  email: string
  clinicId: string
  clinicName: string
  active: boolean
  households: number
  visits: number
  roundUpdatedAt: string | null
  updatedBy: string | null
  lastDownloadAt: string | null
  downloadedRoundAt: string | null
}

export interface DistrictRound {
  clinicId: string
  workerId: string
  workerName: string
  households: Household[]
  schedule: ScheduledVisit[]
  updatedAt: string | null
  updatedBy: string | null
  lastDownload: RoundDownloadState | null
}

export interface RoundPush extends RoundRevisionSummary {
  clinicId: string
  workerId: string
}

export interface AssistantSessionRow {
  email: string
  name: string
  role: 'admin' | AdminPerson['role']
  used: number
  lastAt: string | null
}

/** Today's Napster session spend, as the district records it per account. */
export interface AssistantSessionUsage {
  day: string
  limit: number
  total: number
  accounts: AssistantSessionRow[]
}

export interface RecordCounts {
  visits: number
  referrals: number
  escalations: number
}

export type RecordSource = 'firestore' | 'district'
export interface ReportingPeriod { from?: string; through?: string }
export type StoreActivity = { source: RecordSource } & (
  | { status: 'ok'; counts: RecordCounts; lastAcceptedAt: string | null }
  | { status: 'unavailable' }
)
export interface AdminRecords extends RecordCounts {
  source: RecordSource
  stores: StoreActivity[]
  countsDiffer: boolean
  checkedAt: string
}

export function fetchAdminRoster(token: string, signal?: AbortSignal): Promise<AdminRoster> {
  return requestDistrictJson('/api/admin/roster', token, { signal })
}

export function fetchAdminRecords(token: string, clinicId: string, signal: AbortSignal, period: ReportingPeriod = {}): Promise<AdminRecords> {
  const query = new URLSearchParams({ clinicId })
  if (period.from) query.set('from', period.from)
  if (period.through) query.set('through', period.through)
  return requestDistrictJson(`/api/admin/records?${query}`, token, { signal })
}

export function updateAdminAccess(token: string, person: Pick<AdminPerson, 'clinicId' | 'email' | 'revision'>, active: boolean): Promise<AdminPerson> {
  return requestDistrictJson('/api/admin/access', token, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ clinicId: person.clinicId, email: person.email, active, expectedRevision: person.revision }),
  })
}

export function saveAdminAccount(token: string, change: AdminChange): Promise<{ ok: true }> {
  return requestDistrictJson('/api/admin/accounts', token, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(change),
  })
}

/** Opens a clinic in the district directory, before it has any staff. */
export function createAdminClinic(token: string, input: { name: string; id?: string; district?: string }): Promise<{ clinic: { id: string; name: string } }> {
  return requestDistrictJson('/api/admin/clinics', token, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input),
  })
}

export function fetchAssistantSessionUsage(token: string, signal?: AbortSignal): Promise<AssistantSessionUsage> {
  return requestDistrictJson('/api/admin/assistant/sessions', token, { signal })
}

export function fetchAdminAudit(token: string, before: number | undefined, signal: AbortSignal): Promise<{ events: AdminAuditEvent[] }> {
  return requestDistrictJson(`/api/admin/audit${before === undefined ? '' : `?before=${before}`}`, token, { signal })
}

/** Every round push across the administrator's clinics. */
export function fetchAdminRounds(token: string, signal: AbortSignal): Promise<{ pushes: RoundPush[] }> {
  return requestDistrictJson('/api/admin/rounds', token, { signal })
}

export function fetchDistrictRounds(token: string, signal: AbortSignal): Promise<{ workers: DistrictWorkerRound[] }> {
  return requestDistrictJson('/api/district/rounds', token, { signal })
}

export function fetchDistrictRound(token: string, workerId: string, signal?: AbortSignal): Promise<DistrictRound> {
  return requestDistrictJson(`/api/district/round?workerId=${encodeURIComponent(workerId)}`, token, { signal })
}

export function fetchDistrictRoundHistory(
  token: string,
  workerId: string,
  signal?: AbortSignal,
): Promise<{ revisions: RoundRevisionSummary[] }> {
  return requestDistrictJson(`/api/district/round/history?workerId=${encodeURIComponent(workerId)}`, token, { signal })
}

export function saveDistrictRound(
  token: string,
  workerId: string,
  round: { households: Household[]; schedule: ScheduledVisit[]; expectedUpdatedAt: string | null },
): Promise<{ updatedAt: string }> {
  return requestDistrictJson('/api/district/round', token, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ workerId, ...round }),
  })
}

export function restoreDistrictRound(
  token: string,
  workerId: string,
  revision: number,
  expectedUpdatedAt: string | null,
): Promise<{ updatedAt: string }> {
  return requestDistrictJson('/api/district/round/restore', token, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ workerId, revision, expectedUpdatedAt }),
  })
}
