/**
 * Who this district lets in. The district keeps this roster; no request body is
 * ever trusted for an identity. A verified Firebase email decides which worker,
 * which clinic, and which role.
 *
 * The roster is configuration, not demo content: it is read from the
 * `MUNDA_ROSTER` environment variable, a JSON object keyed by email. With no
 * roster set, every account is refused — the app ships with nobody's identity
 * built in.
 *
 *   MUNDA_ROSTER='{
 *     "worker@example.org": {
 *       "role": "worker", "workerId": "chw-001",
 *       "clinicId": "clinic-1", "clinicName": "Example Clinic",
 *       "district": "Example District", "name": "A. Worker"
 *     },
 *     "desk@example.org": {
 *       "role": "clinic", "clinicId": "clinic-1",
 *       "clinicName": "Example Clinic", "name": "Sr. B. Nurse"
 *     }
 *   }'
 *
 * The email must also exist in the Firebase project's Authentication users:
 * that is the account the device signs in with. A deployment would store the
 * same rows in D1 and read them by email, so a new worker is added without a
 * deploy.
 */
export type ClinicRosterAccount =
  | {
      role: 'worker'
      workerId: string
      clinicId: string
      clinicName: string
      district: string
      name: string
    }

  | {
      role: 'clinic'
      clinicId: string
      clinicName: string
      name: string
    }

export type RosterAccount = ClinicRosterAccount | { role: 'admin'; name: string; clinicIds: string[] }

export interface RosterEnv {
  MUNDA_ROSTER?: string
}

const isText = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0
const isClinicId = (value: unknown): value is string =>
  isText(value) && value !== '.' && value !== '..' && !value.includes('/')

/** Parses and validates the roster. A malformed entry is not an account. */
function parseRoster(raw: string | undefined): Record<string, RosterAccount> {
  if (!raw?.trim()) return {}

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return {}
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}

  const accounts: Record<string, RosterAccount> = Object.create(null)
  for (const [email, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (!value || typeof value !== 'object') continue
    const row = value as Record<string, unknown>
    if (!isText(row.name)) continue
    if (row.role === 'admin') {
      if (!Array.isArray(row.clinicIds) || !row.clinicIds.length || !row.clinicIds.every(isClinicId)) continue
      accounts[email.trim().toLowerCase()] = { role: 'admin', name: row.name, clinicIds: [...new Set(row.clinicIds)] }
      continue
    }
    if (!isClinicId(row.clinicId) || !isText(row.clinicName)) continue

    if (row.role === 'worker' && isText(row.workerId)) {
      accounts[email.trim().toLowerCase()] = {
        role: 'worker',
        workerId: row.workerId,
        clinicId: row.clinicId,
        clinicName: row.clinicName,
        district: isText(row.district) ? row.district : '',
        name: row.name,
      }
    } else if (row.role === 'clinic') {
      accounts[email.trim().toLowerCase()] = {
        role: 'clinic',
        clinicId: row.clinicId,
        clinicName: row.clinicName,
        name: row.name,
      }
    }
  }
  return accounts
}

/** Every configured account, for clinic staffing views and the roster store. */
export function rosterEntries(
  env: RosterEnv | undefined,
): Array<{ email: string; account: RosterAccount }> {
  return Object.entries(parseRoster(env?.MUNDA_ROSTER)).map(([email, account]) => ({
    email,
    account,
  }))
}

/** The account behind a verified email, or null when the district does not know it. */
export function accountForEmail(
  email: string,
  env: RosterEnv | undefined,
): RosterAccount | null {
  const accounts = parseRoster(env?.MUNDA_ROSTER)
  const key = email.trim().toLowerCase()
  return Object.hasOwn(accounts, key) ? accounts[key] : null
}
