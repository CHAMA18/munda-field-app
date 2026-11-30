import { describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { createApp } from '../src/server/app'
import type { DistrictEnv } from '../src/server/store'
import type { Identity } from '../src/server/auth'
import { d1Adapter, TEST_CLINIC_EMAIL, TEST_ENV, TEST_WORKER_EMAIL } from './roster'

/**
 * Rounds across both desks: a clinic save, a district push, the download
 * receipt a phone leaves, and restoring an earlier revision. Everything that
 * needs to survive a request runs through D1 here, because revisions and
 * receipts are exactly what a restart would lose otherwise.
 */

const FIELD: Identity = { uid: 'uid-worker', email: TEST_WORKER_EMAIL }
const CLINIC: Identity = { uid: 'uid-desk', email: TEST_CLINIC_EMAIL }
const ADMIN: Identity = { uid: 'uid-admin', email: 'district@munda.test' }

const roster = {
  ...(JSON.parse(TEST_ENV.MUNDA_ROSTER ?? '{}') as Record<string, unknown>),
  'district@munda.test': { role: 'admin', name: 'District Admin', clinicIds: ['clinic-test'] },
  'other@munda.test': {
    role: 'worker', workerId: 'chw-elsewhere', clinicId: 'clinic-other',
    clinicName: 'Other Clinic', district: 'Test District', name: 'Elsewhere Worker',
  },
}

const app = createApp(async (token) => {
  if (token === 'clinic-token') return CLINIC
  if (token === 'admin-token') return ADMIN
  if (token === 'worker-token') return FIELD
  return null
})

const household = (id: string, patch: Record<string, unknown> = {}) => ({
  id, label: `Household ${id}`, head: 'Head', village: 'Chikwanda',
  distanceKm: 1.8, lat: -15.4, lng: 35.3, ...patch,
})

const visit = (id: string, householdId: string) => ({
  id, householdId, time: '08:30', reason: 'anc', priority: 'routine',
})

const call = (path: string, token: string, init: RequestInit = {}) =>
  app.fetch(new Request(`http://local.test${path}`, {
    ...init,
    headers: {
      ...(init.body ? { 'content-type': 'application/json' } : {}),
      authorization: `Bearer ${token}`,
      ...(init.headers ?? {}),
    },
  }), env)

const db = new Database(':memory:')
const env: DistrictEnv = { ...TEST_ENV, MUNDA_ROSTER: JSON.stringify(roster), DB: d1Adapter(db) }

const save = (body: unknown, token = 'clinic-token') =>
  call('/api/clinic/round', token, { method: 'PUT', body: JSON.stringify(body) })

const roundBody = (households: unknown[], schedule: unknown[], expectedUpdatedAt: string | null = null) =>
  ({ workerId: 'chw-test', households, schedule, expectedUpdatedAt })

describe('the clinic round and its history', () => {
  test('a save is kept as a revision and can be restored', async () => {
    const first = await save(roundBody([household('h-1')], [visit('v-1', 'h-1')]))
    expect(first.status).toBe(200)
    const firstBody = (await first.json()) as { updatedAt: string }

    const second = await save(roundBody(
      [household('h-1'), household('h-2')],
      [visit('v-1', 'h-1'), visit('v-2', 'h-2')],
      firstBody.updatedAt,
    ))
    expect(second.status).toBe(200)

    const history = (await (await call('/api/clinic/round/history?workerId=chw-test', 'clinic-token')).json()) as
      { revisions: { revision: number; households: number; action: string }[] }
    expect(history.revisions.map((row) => row.revision)).toEqual([2, 1])
    expect(history.revisions[0]).toMatchObject({ households: 2, action: 'save' })

    // The expected revision has to be current; a stale one is refused.
    const stale = await call('/api/clinic/round/restore', 'clinic-token', {
      method: 'POST',
      body: JSON.stringify({ workerId: 'chw-test', revision: 1, expectedUpdatedAt: '1999-01-01T00:00:00.000Z' }),
    })
    expect(stale.status).toBe(409)
  })

  test('restoring the newest earlier revision is recorded as its own revision', async () => {
    const before = (await (await call('/api/clinic/round?workerId=chw-test', 'clinic-token')).json()) as
      { updatedAt: string; households: unknown[] }

    const restored = await call('/api/clinic/round/restore', 'clinic-token', {
      method: 'POST',
      body: JSON.stringify({ workerId: 'chw-test', revision: 1, expectedUpdatedAt: before.updatedAt }),
    })
    expect(restored.status).toBe(200)
    const body = (await restored.json()) as { households: number }
    expect(body.households).toBe(1)

    const now = (await (await call('/api/clinic/round?workerId=chw-test', 'clinic-token')).json()) as
      { households: { id: string }[]; updatedAt: string }
    expect(now.households.map((row) => row.id)).toEqual(['h-1'])

    const history = (await (await call('/api/clinic/round/history?workerId=chw-test', 'clinic-token')).json()) as
      { revisions: { action: string }[] }
    expect(history.revisions[0].action).toBe('restore')
  })

  test("a phone's download leaves a receipt the desk can compare to the round", async () => {
    const round = (await (await call('/api/clinic/round?workerId=chw-test', 'clinic-token')).json()) as
      { updatedAt: string; lastDownload: { at: string; roundUpdatedAt: string } | null }

    const sync = await call('/api/schedule', 'worker-token')
    expect(sync.status).toBe(200)

    const after = (await (await call('/api/clinic/round?workerId=chw-test', 'clinic-token')).json()) as
      { updatedAt: string; lastDownload: { at: string; roundUpdatedAt: string } | null }
    expect(after.lastDownload?.roundUpdatedAt).toBe(round.updatedAt)
  })
})

describe('a district administrator pushing a round', () => {
  test('writes for a worker in scope and shows up in the round history', async () => {
    const pushed = await call('/api/district/round', 'admin-token', {
      method: 'PUT',
      body: JSON.stringify({
        workerId: 'chw-test',
        households: [household('h-9', { village: 'Liwonde' })],
        schedule: [visit('v-9', 'h-9')],
      }),
    })
    expect(pushed.status).toBe(200)

    const round = (await (await call('/api/district/round?workerId=chw-test', 'admin-token')).json()) as
      { households: { id: string }[]; updatedBy: string }
    expect(round.households.map((row) => row.id)).toEqual(['h-9'])
    expect(round.updatedBy).toContain('(district)')

    const pushes = (await (await call('/api/admin/rounds', 'admin-token')).json()) as
      { pushes: { workerId: string; by: string; households: number }[] }
    expect(pushes.pushes[0]).toMatchObject({ workerId: 'chw-test', households: 1 })
    expect(pushes.pushes[0].by).toContain('(district)')
  })

  test('a worker outside the administrator’s clinics is refused', async () => {
    const response = await call('/api/district/round?workerId=chw-elsewhere', 'admin-token')
    expect(response.status).toBe(404)
    const push = await call('/api/district/round', 'admin-token', {
      method: 'PUT',
      body: JSON.stringify({
        workerId: 'chw-elsewhere',
        households: [household('h-x')],
        schedule: [visit('v-x', 'h-x')],
      }),
    })
    expect(push.status).toBe(404)
  })

  test('a clinic account cannot use the district surface', async () => {
    const response = await call('/api/district/round?workerId=chw-test', 'clinic-token')
    expect(response.status).toBe(403)
  })

  test('the same validator rejects a broken round before anything is stored', async () => {
    const response = await call('/api/district/round', 'admin-token', {
      method: 'PUT',
      body: JSON.stringify({
        workerId: 'chw-test',
        households: [household('h-1')],
        schedule: [visit('v-2', 'missing')],
      }),
    })
    expect(response.status).toBe(400)
  })
})

