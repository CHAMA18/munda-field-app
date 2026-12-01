import { describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { createApp } from '../src/server/app'
import type { DistrictEnv } from '../src/server/store'
import type { Identity } from '../src/server/auth'
import { d1Adapter, TEST_CLINIC_EMAIL, TEST_ENV, TEST_WORKER_EMAIL } from './roster'

/**
 * The district sync endpoint, exercised through the same Hono app the Worker
 * serves. With no D1 binding it uses the in-process store, so these tests cover
 * the per-item idempotency that stops a retry from duplicating a referral or
 * answering the same case twice.
 */

const FIELD: Identity = { uid: 'uid-worker', email: TEST_WORKER_EMAIL }
const CLINIC: Identity = { uid: 'uid-desk', email: TEST_CLINIC_EMAIL }

/** The real verifier checks JWTs; tests substitute identities instead. */
const appWith = (identity: Identity | null = FIELD) =>
  createApp(async (token) => (token === 'clinic-token' ? CLINIC : identity))

const app = appWith()

const post = async (body: unknown, token: string | null = 'test-token') =>
  app.fetch(
    new Request('http://local.test/api/sync', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(body),
    }),
    TEST_ENV,
  )

const uid = () => Math.random().toString(36).slice(2, 12)

const referral = (id: string, patch: Record<string, unknown> = {}) => ({
  id,
  visitId: `visit-${id}`,
  householdId: 'H-104',
  householdLabel: 'Household',
  village: 'Nyamhunga',
  distanceKm: 4.2,
  location: 'behind the borehole',
  dangerSign: 'Not feeding',
  urgency: 'immediate',
  note: 'note',
  createdAt: '2026-11-26T09:42:00.000Z',
  ...patch,
})

const escalation = (id: string, patch: Record<string, unknown> = {}) => ({
  id,
  visitId: `visit-${id}`,
  householdId: 'H-231',
  summary: 'Growth visit, 18 months old, fever for two days.',
  flags: [],
  createdAt: '2026-11-26T12:22:00.000Z',
  ...patch,
})

const batch = (overrides: Record<string, unknown> = {}) => ({
  workerId: 'chw-014',
  clinicId: 'clinic-chikwanda',
  clientTime: '2026-11-26T12:30:00.000Z',
  batchId: `batch-${uid()}`,
  visits: [],
  referrals: [],
  escalations: [],
  ...overrides,
})

const json = async (response: Response) => (await response.json()) as Record<string, any>

describe('idempotent sync', () => {
  test('a resent item returns its first receipt instead of a second record', async () => {
    const id = `ref-${uid()}`
    const payload = batch({ referrals: [referral(id)] })

    const first = await json(await post(payload))
    expect(first.referrals[0].status).toBe('accepted')
    expect(first.visitsAccepted).toBe(0)

    const second = await json(await post({ ...payload, batchId: `batch-${uid()}` }))
    expect(second.referrals[0].status).toBe('duplicate')
    expect(second.referrals[0].clinicAck).toBe(first.referrals[0].clinicAck)
    expect(second.referrals[0].receivedAt).toBe(first.referrals[0].receivedAt)
  })

  test('a resent escalation stays open and is never answered by the transport', async () => {
    const id = `esc-${uid()}`
    const payload = batch({ escalations: [escalation(id)] })

    const first = await json(await post(payload))
    expect(first.escalations[0].status).toBe('accepted')
    expect(first.escalations[0].answer).toBeUndefined()
    expect(first.escalations[0].answeredAt).toBeUndefined()

    const second = await json(await post(payload))
    expect(second.escalations[0].status).toBe('duplicate')
    expect(second.escalations[0].answer).toBeUndefined()
  })

  test('one bad item is refused without blocking the items beside it', async () => {
    const good = `ref-${uid()}`
    const bad = `ref-${uid()}`
    const response = await json(
      await post(
        batch({
          referrals: [referral(good), referral(bad, { dangerSign: '' })],
        }),
      ),
    )

    expect(response.referrals.map((row: { status: string }) => row.status)).toEqual([
      'accepted',
      'rejected',
    ])
    expect(response.referrals[1].reason).toContain('danger sign')
  })

  test('separate batches resume independently with their own receipts', async () => {
    const a = `ref-${uid()}`
    const b = `ref-${uid()}`

    const first = await json(await post(batch({ referrals: [referral(a)] })))
    const second = await json(await post(batch({ referrals: [referral(b)] })))

    expect(first.referrals[0].status).toBe('accepted')
    expect(second.referrals[0].status).toBe('accepted')
    expect(second.referrals[0].clinicAck).toBeDefined()

    const retried = await json(await post(batch({ referrals: [referral(a)] })))
    expect(retried.referrals[0].status).toBe('duplicate')
    expect(retried.referrals[0].clinicAck).toBe(first.referrals[0].clinicAck)
  })

  test('a visit is stored once, even when the batch is replayed', async () => {
    const id = `visit-${uid()}`
    const visit = {
      id,
      householdId: 'H-147',
      householdLabel: 'Baby of Grace Sibanda',
      village: 'Chikwanda',
      reason: 'growth',
      completedAt: '2026-11-26T08:21:00.000Z',
      answers: { ageMonths: 3 },
      guidance: ['ch-routine'],
      summary: 'Growth monitoring visit.',
    }

    const first = await json(await post(batch({ visits: [visit] })))
    expect(first.visitsAccepted).toBe(1)
    expect(first.visits[0].status).toBe('accepted')

    const replay = await json(await post(batch({ visits: [visit] })))
    expect(replay.visitsAccepted).toBe(0)
    expect(replay.visits[0].status).toBe('duplicate')
  })

  test('a malformed batch is still rejected up front', async () => {
    const response = await post({ workerId: 'chw-014' })
    expect(response.status).toBe(400)
  })

  test('the same id twice in one batch is stored once', async () => {
    const id = `ref-${uid()}`
    const response = await json(await post(batch({ referrals: [referral(id), referral(id)] })))
    expect(response.referrals.map((row: { status: string }) => row.status)).toEqual([
      'accepted',
      'duplicate',
    ])

    const visitId = `visit-${uid()}`
    const visit = {
      id: visitId,
      householdId: 'H-147',
      householdLabel: 'Baby of Grace Sibanda',
      village: 'Chikwanda',
      reason: 'growth',
      completedAt: '2026-11-26T08:21:00.000Z',
      answers: { ageMonths: 3 },
      guidance: ['ch-routine'],
      summary: 'Growth monitoring visit.',
    }
    const visits = await json(await post(batch({ visits: [visit, visit] })))
    expect(visits.visitsAccepted).toBe(1)
    expect(visits.visits.map((row: { status: string }) => row.status)).toEqual([
      'accepted',
      'duplicate',
    ])
  })

  test('another worker cannot claim an item id that is already on file', async () => {
    const id = `ref-${uid()}`
    const first = await json(await post(batch({ referrals: [referral(id)] })))
    expect(first.referrals[0].status).toBe('accepted')

    const otherEnv = {
      ...TEST_ENV,
      MUNDA_ROSTER: JSON.stringify({
        [TEST_WORKER_EMAIL]: { role: 'worker', workerId: 'chw-test', clinicId: 'clinic-test', clinicName: 'Test Clinic', district: 'Test District', name: 'Test Worker' },
        'other@munda.test': { role: 'worker', workerId: 'chw-other', clinicId: 'clinic-test', clinicName: 'Test Clinic', district: 'Test District', name: 'Other Worker' },
      }),
    }
    const otherApp = createApp(async (token) =>
      (token === 'other-token' ? { uid: 'uid-other', email: 'other@munda.test' } : FIELD),
    )
    const response = await json(
      await otherApp.fetch(
        new Request('http://local.test/api/sync', {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: 'Bearer other-token' },
          body: JSON.stringify(batch({ referrals: [referral(id)] })),
        }),
        otherEnv,
      ),
    )
    expect(response.referrals[0].status).toBe('rejected')
    expect(response.referrals[0].reason).toContain('already in use')
  })
})

describe('a visit for a household that was not on the round', () => {
  const walkIn = (id: string) => ({
    id,
    householdId: 'walk-in-home-1',
    reason: 'growth',
    completedAt: '2026-11-26T12:10:00.000Z',
    answers: { ageMonths: 24 },
    guidance: [],
    summary: 'Growth visit, 24 months old.',
    walkIn: true,
  })

  test('is accepted without an assignment behind it', async () => {
    const id = `visit-walkin-${uid()}`
    const result = await json(await post(batch({ visits: [walkIn(id)] })))
    expect(result.visits[0]).toEqual({ id, status: 'accepted' })
    expect(result.visitsAccepted).toBe(1)
  })

  test('keeps its flag in D1, including a database created before the flag existed', async () => {
    const db = new Database(':memory:')
    // The visits table as it shipped before unassigned visits existed.
    db.query(`CREATE TABLE visits (
      id TEXT PRIMARY KEY, clinic_id TEXT NOT NULL, worker_id TEXT NOT NULL,
      household_id TEXT NOT NULL, household_label TEXT, village TEXT, reason TEXT,
      completed_at TEXT, summary TEXT, payload TEXT, received_at TEXT NOT NULL
    )`).run()

    const id = `visit-walkin-${uid()}`
    const env: DistrictEnv = { ...TEST_ENV, DB: d1Adapter(db) }
    const response = await app.fetch(
      new Request('http://local.test/api/sync', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer test-token' },
        body: JSON.stringify(batch({ visits: [walkIn(id)] })),
      }),
      env,
    )
    expect(response.status).toBe(200)

    const stored = db.query('SELECT walk_in FROM visits WHERE id = ?').get(id) as { walk_in: number } | null
    expect(stored?.walk_in).toBe(1)
  })
})

describe('who the batch belongs to', () => {
  test('a batch with no ID token is refused', async () => {
    const response = await post(batch({ referrals: [referral(`ref-${uid()}`)] }), null)
    expect(response.status).toBe(401)
  })

  test('a token the verifier does not accept is refused', async () => {
    const strict = createApp(async () => null)
    const response = await strict.fetch(
      new Request('http://local.test/api/sync', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer forged' },
        body: JSON.stringify(batch()),
      }),
      {} as DistrictEnv,
    )
    expect(response.status).toBe(401)
  })

  test('an account that is not on the roster is refused', async () => {
    const stranger = appWith({ uid: 'uid-stranger', email: 'stranger@example.com' })
    const response = await stranger.fetch(
      new Request('http://local.test/api/sync', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer test-token' },
        body: JSON.stringify(batch()),
      }),
      {} as DistrictEnv,
    )
    expect(response.status).toBe(403)
  })

  test('the clinic named in the body is ignored — the roster decides', async () => {
    const id = `ref-${uid()}`
    const accepted = await json(await post(batch({ clinicId: 'clinic-elsewhere', referrals: [referral(id)] })))
    expect(accepted.referrals[0].status).toBe('accepted')

    const queue = await json(
      await app.fetch(
        new Request('http://local.test/api/clinic/queue', {
          headers: { authorization: 'Bearer clinic-token' },
        }),
        TEST_ENV,
      ),
    )
    expect(queue.clinicId).toBe('clinic-test')
    expect(queue.referrals.some((row: { id: string }) => row.id === id)).toBe(true)
  })
})
