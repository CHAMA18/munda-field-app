import { decodeJwt } from 'jose'
import type { Identity } from '../src/server/auth'

export const demoProject = 'demo-munda'
export const demoAuthOrigin = 'http://127.0.0.1:9099'
const authApi = `${demoAuthOrigin}/identitytoolkit.googleapis.com/v1`
const clinicId = 'demo-clinic'
const clinicName = 'Munda Demo Clinic'
/** The field passcode every demo phone is set up with, so it can be prefilled. */
const demoPasscode = '1470'

const accounts = {
  worker: {
    email: 'worker@munda-demo.test', password: 'DemoWorker!2026', passcode: demoPasscode,
    roster: { role: 'worker', name: 'Demo Field Worker', workerId: 'demo-worker', clinicId, clinicName, district: 'Demo District' },
  },
  clinic: {
    email: 'clinic@munda-demo.test', password: 'DemoClinic!2026',
    roster: { role: 'clinic', name: 'Demo Clinic Staff', clinicId, clinicName },
  },
  admin: {
    email: 'admin@munda-demo.test', password: 'DemoAdmin!2026',
    roster: { role: 'admin', name: 'Demo District Administrator', clinicIds: [clinicId] },
  },
  /** Unverified on purpose: signs in to the email-confirmation screens. */
  pending: {
    email: 'pending@munda-demo.test', password: 'DemoPending!2026', verified: false,
    roster: { role: 'clinic', name: 'Demo Pending Staff', clinicId, clinicName },
  },
} as const

export const demoRoster = JSON.stringify(Object.fromEntries(Object.values(accounts).map(({ email, roster }) => [email, roster])))

export function demoCredentials(role: string | null) {
  if (role !== 'worker' && role !== 'clinic' && role !== 'admin') return null
  const { email, password } = accounts[role]
  return { email, password, ...(role === 'worker' ? { passcode: demoPasscode } : {}) }
}

export async function seedDemoAccounts() {
  try {
    for (const account of Object.values(accounts)) {
      const { email, password, roster } = account
      const response = await fetch(`${authApi}/projects/${demoProject}/accounts`, {
        method: 'POST',
        headers: { authorization: 'Bearer owner', 'content-type': 'application/json' },
        body: JSON.stringify({
          email,
          password,
          emailVerified: 'verified' in account ? account.verified : true,
          displayName: roster.name,
        }),
        signal: AbortSignal.timeout(5_000),
      })
      if (response.ok) continue
      const failure = await response.json() as { error?: { message?: string } }
      if (failure.error?.message !== 'EMAIL_EXISTS') throw new Error(`Account creation failed (${response.status})`)
    }
  } catch (cause) {
    throw new Error('The demo needs the local Firebase Auth emulator. Start it with bun run dev:demo.', { cause })
  }
}

export async function verifyDemoToken(token: string): Promise<Identity | null> {
  try {
    const claims = decodeJwt(token)
    if (claims.aud !== demoProject || claims.iss !== `https://securetoken.google.com/${demoProject}`) return null
    const response = await fetch(`${authApi}/accounts:lookup?key=munda-demo`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ idToken: token }),
      signal: AbortSignal.timeout(5_000),
    })
    if (!response.ok) return null
    const { users } = await response.json() as {
      users?: { localId: string; email: string; emailVerified?: boolean; disabled?: boolean }[]
    }
    const account = users?.[0]
    if (!account || account.disabled || account.localId !== claims.sub || !account.email) return null
    return {
      uid: account.localId,
      email: account.email,
      emailVerified: account.emailVerified === true,
      authTime: typeof claims.auth_time === 'number' ? claims.auth_time : undefined,
    }
  } catch {
    return null
  }
}
