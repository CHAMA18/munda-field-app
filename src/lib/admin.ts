import { requestDistrictJson } from './districtRequest'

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

export function fetchAssistantSessionUsage(token: string, signal?: AbortSignal): Promise<AssistantSessionUsage> {
  return requestDistrictJson('/api/admin/assistant/sessions', token, { signal })
}

export function fetchAdminAudit(token: string, before: number | undefined, signal: AbortSignal): Promise<{ events: AdminAuditEvent[] }> {
  return requestDistrictJson(`/api/admin/audit${before === undefined ? '' : `?before=${before}`}`, token, { signal })
}
