import { describe, expect, test } from 'bun:test'
import { createApp } from '../src/server/app'
import type { Identity } from '../src/server/auth'
import { TEST_CLINIC_EMAIL, TEST_ENV, TEST_WORKER_EMAIL } from './roster'

/**
 * A referral is a closed care record when the clinic says what happened after
 * arrival. These tests pin the order (outcome only after arrival), the code
 * vocabulary, and that the outcome reaches both the desk queue and the
 * worker's progress read.
 */

const WORKER: Identity = { uid: 'uid-worker', email: TEST_WORKER_EMAIL }
const CLINIC: Identity = { uid: 'uid-desk', email: TEST_CLINIC_EMAIL }

const app = createApp(async (token) => {
  if (token === 'worker-token') return WORKER
  if (token === 'clinic-token') return CLINIC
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

async function setupArrivedReferral() {
  const id = `ref-${uid()}`
  const sync = await request('/api/sync', 'worker-token', {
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
  })
  expect(sync.status).toBe(200)
  const act = (action: string, body: unknown = {}) =>
    request(`/api/clinic/referrals/${id}/${action}`, 'clinic-token', body)
  expect((await act('claim')).status).toBe(200)
  expect((await act('acknowledge', { note: 'Bring her to the antenatal bay.' })).status).toBe(200)
  expect((await act('arrive')).status).toBe(200)
  return { id, act }
}

describe('referral outcomes', () => {
  test('an outcome before arrival is refused', async () => {
    const id = `ref-${uid()}`
    await request('/api/sync', 'worker-token', {
      clientTime: '2026-11-26T09:40:00.000Z',
      batchId: `batch-${uid()}`,
      visits: [],
      referrals: [
        {
          id,
          visitId: `visit-${id}`,
          householdId: 'H-104',
          dangerSign: 'Not feeding',
          urgency: 'immediate',
          note: '',
          createdAt: '2026-11-26T09:42:00.000Z',
        },
      ],
      escalations: [],
    })

    const early = await request(`/api/clinic/referrals/${id}/outcome`, 'clinic-token', {
      outcome: 'seen',
      note: 'Too soon.',
    })
    expect(early.status).toBe(409)
  })

  test('an unknown outcome code is refused', async () => {
    const { id } = await setupArrivedReferral()
    const bad = await request(`/api/clinic/referrals/${id}/outcome`, 'clinic-token', {
      outcome: 'teleported',
      note: '',
    })
    expect(bad.status).toBe(400)
  })

  test('the outcome lands on the desk queue and the worker progress read', async () => {
    const { id } = await setupArrivedReferral()

    const recorded = await request(`/api/clinic/referrals/${id}/outcome`, 'clinic-token', {
      outcome: 'treated',
      note: 'Admitted; newborn volume feeds started.',
    })
    expect(recorded.status).toBe(200)

    const queue = (await (await request('/api/clinic/queue', 'clinic-token')).json()) as {
      referrals: {
        id: string
        stage: string
        outcome: string | null
        outcomeNote: string | null
        outcomeAt: string | null
      }[]
    }
    const item = queue.referrals.find((row) => row.id === id)
    expect(item?.stage).toBe('arrived')
    expect(item?.outcome).toBe('treated')
    expect(item?.outcomeNote).toBe('Admitted; newborn volume feeds started.')
    expect(item?.outcomeAt).toBeTruthy()

    const progress = (await (await request('/api/referrals/progress', 'worker-token')).json()) as {
      referrals: { id: string; outcome: string | null; outcomeNote: string | null }[]
    }
    const row = progress.referrals.find((entry) => entry.id === id)
    expect(row?.outcome).toBe('treated')
    expect(row?.outcomeNote).toBe('Admitted; newborn volume feeds started.')
  })

  test('a newer outcome corrects the first one', async () => {
    const { id } = await setupArrivedReferral()
    await request(`/api/clinic/referrals/${id}/outcome`, 'clinic-token', { outcome: 'seen', note: '' })
    await request(`/api/clinic/referrals/${id}/outcome`, 'clinic-token', {
      outcome: 'referred_on',
      note: 'Sent up for preterm care.',
    })

    const queue = (await (await request('/api/clinic/queue', 'clinic-token')).json()) as {
      referrals: { id: string; outcome: string | null; outcomeNote: string | null }[]
    }
    const item = queue.referrals.find((row) => row.id === id)
    expect(item?.outcome).toBe('referred_on')
    expect(item?.outcomeNote).toBe('Sent up for preterm care.')
  })
})
