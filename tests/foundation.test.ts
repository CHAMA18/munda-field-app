import { describe, expect, test } from 'bun:test'
import { createApp } from '../src/server/app'
import type { DistrictEnv } from '../src/server/store'
import type { Identity } from '../src/server/auth'

/**
 * The foundation batch: an unconfirmed address cannot use the district, a clinic
 * can switch an account off (including sessions minted before the switch), and a
 * round written at the desk is what the worker's phone loads.
 */

const WORKER_EMAIL = 'rev@foundation.test'
const CLINIC_EMAIL = 'desk@foundation.test'
const ROUND_EMAIL = 'round@foundation.test'

const env: DistrictEnv = {
  MUNDA_ROSTER: JSON.stringify({
    [WORKER_EMAIL]: {
      role: 'worker',
      workerId: 'chw-rev',
      clinicId: 'clinic-foundation',
      clinicName: 'Foundation Clinic',
      district: 'Foundation District',
      name: 'Revoked Worker',
    },
    [ROUND_EMAIL]: {
      role: 'worker',
      workerId: 'chw-round',
      clinicId: 'clinic-foundation',
      clinicName: 'Foundation Clinic',
      district: 'Foundation District',
      name: 'Round Worker',
    },
    [CLINIC_EMAIL]: {
      role: 'clinic',
      clinicId: 'clinic-foundation',
      clinicName: 'Foundation Clinic',
      name: 'Desk Nurse',
    },
  }),
}

const pastAuth = Math.floor(Date.now() / 1000) - 3600
const WORKER: Identity = { uid: 'uid-rev', email: WORKER_EMAIL, authTime: pastAuth }
const CLINIC: Identity = { uid: 'uid-desk', email: CLINIC_EMAIL }
const ROUND_WORKER: Identity = { uid: 'uid-round', email: ROUND_EMAIL }

const app = createApp(async (token) => {
  if (token === 'worker-token') return WORKER
  if (token === 'clinic-token') return CLINIC
  if (token === 'round-token') return ROUND_WORKER
  if (token === 'unverified-token') return { ...WORKER, emailVerified: false }
  return null
})

const request = (path: string, token: string, options: { method?: string; body?: unknown } = {}) =>
  app.fetch(
    new Request(`http://local.test${path}`, {
      method: options.method ?? 'GET',
      headers: {
        ...(options.body === undefined ? {} : { 'content-type': 'application/json' }),
        authorization: `Bearer ${token}`,
      },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    }),
    env,
  )

const household = {
  id: 'H-1',
  label: 'Moyo household',
  head: 'T. Moyo',
  village: 'Nyamhunga',
  houseNo: '14',
  distanceKm: 3.4,
  lat: -17.9,
  lng: 31.1,
  phoneTail: '4821',
  summary: 'Postnatal check',
  landmark: 'behind the borehole',
}

describe('email verification', () => {
  test('a token without a confirmed address is refused', async () => {
    const response = await request('/api/schedule', 'unverified-token')
    expect(response.status).toBe(403)
    expect(await response.json()).toMatchObject({ error: expect.stringContaining('Confirm') })
  })
})

describe('roster revocation', () => {
  test('the desk can switch an account off and its old session stops working', async () => {
    const before = await request('/api/schedule', 'worker-token')
    expect(before.status).toBe(200)

    const team = await request('/api/clinic/team', 'clinic-token')
    const roster = (await team.json()) as { accounts: Array<{ email: string; active: boolean }> }
    expect(roster.accounts.find((row) => row.email === WORKER_EMAIL)?.active).toBe(true)

    const off = await request('/api/clinic/team', 'clinic-token', {
      method: 'POST',
      body: { email: WORKER_EMAIL, active: false },
    })
    expect(off.status).toBe(200)

    const after = await request('/api/schedule', 'worker-token')
    expect(after.status).toBe(403)
    expect(await after.json()).toMatchObject({ error: expect.stringContaining('switched off') })
  })

  test('a clinic cannot switch off its own account', async () => {
    const response = await request('/api/clinic/team', 'clinic-token', {
      method: 'POST',
      body: { email: CLINIC_EMAIL, active: false },
    })
    expect(response.status).toBe(400)
  })
})

describe('round assignment', () => {
  test('a written round is what the worker loads, and a broken one is refused', async () => {
    const invalid = await request('/api/clinic/round', 'clinic-token', {
      method: 'PUT',
      body: {
        workerId: 'chw-round',
        households: [household],
        schedule: [{ id: 'v-1', householdId: 'H-missing', reason: 'anc', time: '09:00', priority: 'routine' }],
      },
    })
    expect(invalid.status).toBe(400)

    const written = await request('/api/clinic/round', 'clinic-token', {
      method: 'PUT',
      body: {
        workerId: 'chw-round',
        households: [household],
        schedule: [
          { id: 'v-1', householdId: 'H-1', reason: 'anc', time: '09:00', priority: 'routine' },
        ],
      },
    })
    expect(written.status).toBe(200)

    const schedule = await request('/api/schedule', 'round-token')
    expect(schedule.status).toBe(200)
    const body = (await schedule.json()) as { households: unknown[]; schedule: unknown[] }
    expect(body.households).toHaveLength(1)
    expect(body.schedule).toHaveLength(1)
  })
})
