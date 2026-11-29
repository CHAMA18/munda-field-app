import { describe, expect, test } from 'bun:test'
import { createApp } from '../src/server/app'
import type { DistrictEnv } from '../src/server/store'
import type { Identity } from '../src/server/auth'
import { TEST_CLINIC_EMAIL, TEST_ENV, TEST_WORKER_EMAIL } from './roster'

/**
 * The clinic desk holds named households and can acknowledge cases, so the API
 * behind it is staff-only: a verified Firebase token whose roster account has the
 * clinic role. These tests pin the gate and the fact that the nurse's name comes
 * from that account, not from the request body.
 */

const WORKER: Identity = { uid: 'uid-worker', email: TEST_WORKER_EMAIL }
const CLINIC: Identity = { uid: 'uid-desk', email: TEST_CLINIC_EMAIL }
const STRANGER: Identity = { uid: 'uid-x', email: 'stranger@example.com' }

const app = createApp(async (token) => {
  if (token === 'worker-token') return WORKER
  if (token === 'clinic-token') return CLINIC
  if (token === 'stranger-token') return STRANGER
  return null
})

const env = TEST_ENV
const uid = () => Math.random().toString(36).slice(2, 10)

const request = (path: string, token: string | null, body?: unknown) =>
  app.fetch(
    new Request(`http://local.test${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    env,
  )

const queue = async (token = 'clinic-token') =>
  (await (await request('/api/clinic/queue', token)).json()) as {
    clinicId: string
    clinicName: string
    nurse: string
    referrals: { id: string; nurse: string | null; ackNote: string | null; stage: string }[]
  }

const syncReferral = async (id: string) =>
  app.fetch(
    new Request('http://local.test/api/sync', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer worker-token' },
      body: JSON.stringify({
        clientTime: '2026-11-26T09:40:00.000Z',
        batchId: `batch-${uid()}`,
        visits: [],
        referrals: [
          {
            id,
            visitId: `visit-${id}`,
            householdId: 'H-104',
            distanceKm: 4.2,
            dangerSign: 'Not feeding',
            urgency: 'immediate',
            note: 'Offer expressed breast milk by cup.',
            createdAt: '2026-11-26T09:42:00.000Z',
          },
        ],
        escalations: [],
      }),
    }),
    env,
  )

describe('clinic desk authentication', () => {
  test('the queue needs a token', async () => {
    const response = await request('/api/clinic/queue', null)
    expect(response.status).toBe(401)
    expect(((await response.json()) as { error: string }).error).toContain('Sign in')
  })

  test('a token the verifier rejects is refused', async () => {
    const response = await request('/api/clinic/queue', 'forged-token')
    expect(response.status).toBe(401)
  })

  test('a field worker account cannot open the desk', async () => {
    const response = await request('/api/clinic/queue', 'worker-token')
    expect(response.status).toBe(403)
    expect(((await response.json()) as { error: string }).error).toContain('clinic staff')
  })

  test('an account off the roster is refused', async () => {
    const response = await request('/api/clinic/queue', 'stranger-token')
    expect(response.status).toBe(403)
  })

  test('clinic staff get their own clinic and name from the roster', async () => {
    const body = await queue()
    expect(body.clinicId).toBe('clinic-test')
    expect(body.clinicName).toBe('Test Clinic')
    expect(body.nurse).toBe('Test Nurse')
  })

  test('an action needs a token and the clinic role', async () => {
    const id = `ref-${uid()}`
    await syncReferral(id)
    expect((await request(`/api/clinic/referrals/${id}/claim`, null, {})).status).toBe(401)
    expect((await request(`/api/clinic/referrals/${id}/claim`, 'worker-token', {})).status).toBe(403)
  })

  test('the nurse is taken from the token, not from the body', async () => {
    const id = `ref-${uid()}`
    expect((await syncReferral(id)).status).toBe(200)

    const response = await request(`/api/clinic/referrals/${id}/acknowledge`, 'clinic-token', {
      nurse: 'Impostor',
      note: 'Seen at triage, coming by ambulance.',
    })
    expect(response.status).toBe(200)
    expect(((await response.json()) as { nurse: string }).nurse).toBe('Test Nurse')

    const item = (await queue()).referrals.find((row) => row.id === id)
    expect(item?.nurse).toBe('Test Nurse')
    expect(item?.ackNote).toBe('Seen at triage, coming by ambulance.')
  })

  test('a clinic account cannot push field visits', async () => {
    const response = await app.fetch(
      new Request('http://local.test/api/sync', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer clinic-token' },
        body: JSON.stringify({
          clientTime: '2026-11-26T09:40:00.000Z',
          batchId: `batch-${uid()}`,
          visits: [],
          referrals: [],
          escalations: [],
        }),
      }),
      env,
    )
    expect(response.status).toBe(403)
  })
})
