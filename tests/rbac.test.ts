import { Database } from 'bun:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { d1Adapter } from './roster'
import { expect, test } from 'bun:test'
import { createApp } from '../src/server/app'
import type { DistrictEnv } from '../src/server/store'

const worker = (id: string, clinicId: string) => ({
  role: 'worker', workerId: id, clinicId, clinicName: clinicId, district: 'District', name: id,
})
const clinic = (id: string) => ({ role: 'clinic', clinicId: id, clinicName: id, name: 'Desk' })
const roster = {
  'field@example.test': worker('field-1', 'rbac-clinic-1'),
  'other-field@example.test': worker('field-2', 'rbac-clinic-1'),
  'desk@example.test': clinic('rbac-clinic-1'),
  'peer@example.test': clinic('rbac-clinic-1'),
  'outside@example.test': clinic('rbac-clinic-2'),
  'admin@example.test': { role: 'admin', name: 'District admin', clinicIds: ['rbac-clinic-1'] },
}
const env: DistrictEnv = { MUNDA_ROSTER: JSON.stringify(roster) }
const app = createApp(async (token) => ({
  uid: token, email: `${token}@example.test`, emailVerified: true, authTime: 1,
}))

function request(path: string, token?: string, body?: unknown, bindings = env) {
  return app.fetch(new Request(`http://local.test/api/${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  }), bindings)
}

test('session reports the roster role and refuses people without district access', async () => {
  expect((await request('session')).status).toBe(401)
  expect((await request('session', 'unknown')).status).toBe(403)
  const field = await request('session', 'field')
  expect(field.headers.get('cache-control')).toBe('no-store')
  expect(await field.json()).toMatchObject({ role: 'worker', uid: 'field', workerId: 'field-1' })
  expect(await (await request('session', 'desk')).json()).toMatchObject({ role: 'clinic', clinicId: 'rbac-clinic-1' })
  expect((await request('clinic/team', 'field')).status).toBe(403)
  expect((await request('schedule', 'desk')).status).toBe(403)
})


for (const durable of [false, true]) {
  test(`clinic and worker isolation with ${durable ? 'SQLite-backed D1 statements' : 'in-process storage'}`, async () => {
    const db = durable ? new Database(':memory:') : null
    const bindings = db ? { ...env, DB: d1Adapter(db) } : env
    try {
      const id = `ref-rbac-${durable}`
      const body = { visits: [], escalations: [], referrals: [{
        id, visitId: 'visit-rbac', householdId: 'home-rbac', distanceKm: 2,
        dangerSign: 'Fixture', urgency: 'same-day', note: 'Fixture note', createdAt: new Date().toISOString(),
      }] }
      const sync = await request('sync', 'field', body, bindings)
      expect(sync.status).toBe(200)
      expect(await sync.json()).toMatchObject({ referrals: [{ id, status: 'accepted' }] })

      const replay = await request('sync', 'other-field', body, bindings)
      expect((await replay.json()).referrals).toEqual([{ id, status: 'rejected', reason: 'This item id is already in use' }])
      const retry = await request('sync', 'field', body, bindings)
      expect(await retry.json()).toMatchObject({ referrals: [{ id, status: 'duplicate' }] })
      expect((await request('sync', 'field', {
        ...body, actorUid: 'field', clinicId: 'rbac-clinic-2', workerId: 'field-1',
      }, bindings)).status).toBe(403)

      const outside = await request('clinic/queue', 'outside', undefined, bindings)
      expect(await outside.json()).toMatchObject({ referrals: [] })
      expect((await request(`clinic/referrals/${id}/claim`, 'outside', {}, bindings)).status).toBe(404)
      expect((await request(`clinic/referrals/${id}/claim`, 'desk', {}, bindings)).status).toBe(200)
      const own = await request('clinic/queue', 'desk', undefined, bindings)
      expect((await own.json()).referrals).toContainEqual(expect.objectContaining({ id, stage: 'claimed' }))
    } finally {
      db?.close()
    }
  })
}

test('staff can revoke their own workers and reactivation still requires a fresh sign-in', async () => {
  const toggle = (email: string, active: boolean) => request('clinic/team', 'desk', { email, active })
  expect((await toggle('peer@example.test', false)).status).toBe(403)
  expect((await toggle('outside@example.test', false)).status).toBe(404)
  expect((await toggle('field@example.test', false)).status).toBe(200)
  expect((await request('session', 'field')).status).toBe(403)
  expect((await toggle('field@example.test', true)).status).toBe(200)
  expect((await request('session', 'field')).status).toBe(403)
  const recentApp = createApp(async () => ({
    uid: 'field', email: 'field@example.test', emailVerified: true,
    authTime: Math.ceil(Date.now() / 1000) + 1,
  }))
  const fresh = await recentApp.fetch(new Request('http://local.test/api/session', {
    headers: { authorization: 'Bearer freshly-signed-in' },
  }), env)
  expect(fresh.status).toBe(200)
})

test('a configured override store failure cannot restore seeded permissions', async () => {
  const DB = { prepare() { throw new Error('D1 offline') } }
  const unavailable = await request('session', 'field', undefined, { ...env, DB })
  expect(unavailable.status).toBe(503)
})

test('a deployment without durable overrides exposes a read-only team', async () => {
  const bindings = { ...env, ROSTER_READ_ONLY: true }
  expect(await (await request('clinic/team', 'desk', undefined, bindings)).json())
    .toMatchObject({ canManageAccess: false })
  expect((await request('clinic/team', 'desk', {
    email: 'other-field@example.test', active: false,
  }, bindings)).status).toBe(403)
})

test('district administrators only see and manage staff in their configured clinics', async () => {
  expect((await request('admin/roster')).status).toBe(401)
  expect((await request('admin/roster', 'desk')).status).toBe(403)
  expect((await request('admin/roster', 'field')).status).toBe(403)
  expect((await request('clinic/queue', 'admin')).status).toBe(403)

  const roster = await (await request('admin/roster', 'admin')).json()
  expect(roster.clinics.map((entry: { id: string }) => entry.id)).toEqual(['rbac-clinic-1'])
  expect(roster.clinics[0].people.map((person: { email: string }) => person.email)).toEqual([
    'desk@example.test', 'field@example.test', 'other-field@example.test', 'peer@example.test',
  ])

  const change = (clinicId: string, email: string, active: boolean) =>
    request('admin/access', 'admin', { clinicId, email, active })
  expect((await change('rbac-clinic-2', 'outside@example.test', false)).status).toBe(404)
  expect((await change('rbac-clinic-1', 'admin@example.test', false)).status).toBe(404)
  const off = await change('rbac-clinic-1', 'peer@example.test', false)
  expect(off.status).toBe(200)
  expect(await off.json()).toMatchObject({ role: 'clinic', active: false, updatedAt: expect.any(String) })
  expect((await request('session', 'peer')).status).toBe(403)
  expect(await (await change('rbac-clinic-1', 'peer@example.test', true)).json()).toMatchObject({ active: true })
  expect((await request('session', 'peer')).status).toBe(403)
})

test('admin record totals require administrator access and count only the selected clinic', async () => {
  const path = 'admin/records?clinicId=rbac-clinic-1'
  expect((await request(path)).status).toBe(401)
  expect((await request(path, 'desk')).status).toBe(403)
  expect((await request('admin/records?clinicId=rbac-clinic-2', 'admin')).status).toBe(404)
  expect((await request(path, 'admin')).status).toBe(503)

  const db = new Database(':memory:')
  const bindings = { ...env, DB: d1Adapter(db) }
  try {
    expect((await request(path, 'admin', undefined, bindings)).status).toBe(200)
    db.query('INSERT INTO visits (id, clinic_id, worker_id, household_id, received_at) VALUES (?, ?, ?, ?, ?)')
      .run('local-visit', 'rbac-clinic-1', 'field-1', 'home-1', '2026-11-26T23:59:59.999Z')
    db.query('INSERT INTO visits (id, clinic_id, worker_id, household_id, received_at) VALUES (?, ?, ?, ?, ?)')
      .run('outside-visit', 'rbac-clinic-2', 'field-2', 'home-2', '2026-11-26T23:59:59.999Z')
    const response = await request(path, 'admin', undefined, bindings)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.json()).toMatchObject({ source: 'district', visits: 1, referrals: 0, escalations: 0 })
    const period = await request(path + '&from=2026-11-26&through=2026-11-26', 'admin', undefined, bindings)
    expect(await period.json()).toMatchObject({ visits: 1 })
    const before = await request(path + '&through=2026-11-25', 'admin', undefined, bindings)
    expect(await before.json()).toMatchObject({ visits: 0, stores: [{ lastAcceptedAt: '2026-11-26T23:59:59.999Z' }] })
    expect((await request(path + '&from=2026-02-30', 'admin', undefined, bindings)).status).toBe(400)
  } finally {
    db.close()
  }
})

test('onboarding, transfers, offboarding and audit survive reopening the district database', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'munda-roster-'))
  const path = join(folder, 'district.sqlite')
  const email = 'new-worker@example.test'
  const admin = { role: 'admin', name: 'District admin', clinicIds: ['rbac-clinic-1', 'rbac-clinic-2'] }
  const config = {
    MUNDA_ROSTER: JSON.stringify({ ...roster, 'admin@example.test': admin, 'local-admin@example.test': {
      ...admin, clinicIds: ['rbac-clinic-1'],
    } }),
  }
  let db = new Database(path)
  let bindings: DistrictEnv = { ...config, DB: d1Adapter(db) }
  const send = (body: unknown, token = 'admin') => request('admin/accounts', token, body, bindings)
  const session = (token: string) => request('session', token, undefined, bindings)
  const audit = (token = 'admin') => request('admin/audit', token, undefined, bindings)
  const save = { operation: 'save', role: 'worker', email, name: 'New Worker', clinicIds: ['rbac-clinic-1'], expectedRevision: null }
  try {
    expect((await send(save, 'desk')).status).toBe(403)
    expect((await send({ ...save, clinicIds: ['rbac-clinic-2'] }, 'local-admin')).status).toBe(404)
    expect((await send(save)).status).toBe(200)
    expect((await send(save)).status).toBe(409)
    const initialSession = await (await session('new-worker')).json()
    expect(initialSession).toMatchObject({ role: 'worker', clinicId: 'rbac-clinic-1', workerId: expect.any(String) })

    db.close()
    db = new Database(path)
    bindings = { ...config, DB: d1Adapter(db) }
    expect(await (await session('new-worker')).json()).toEqual(initialSession)
    const [onboard] = (await (await audit()).json()).events
    expect(onboard).toMatchObject({ before: null, after: { clinicIds: ['rbac-clinic-1'], active: true }, actor: { email: 'admin@example.test' } })
    const transfer = { ...save, clinicIds: ['rbac-clinic-2'], expectedRevision: onboard.id }
    expect((await send(transfer, 'local-admin')).status).toBe(404)
    expect((await send(transfer)).status).toBe(200)
    expect((await session('new-worker')).status).toBe(403)
    const [moved] = (await (await audit()).json()).events
    expect(moved).toMatchObject({ before: { clinicIds: ['rbac-clinic-1'] }, after: { clinicIds: ['rbac-clinic-2'] } })
    expect((await (await audit('local-admin')).json()).events.map((event: { id: number }) => event.id)).toEqual([onboard.id])

    const freshApp = createApp(async () => ({ uid: 'new-worker', email, emailVerified: true, authTime: Math.ceil(Date.now() / 1000) + 1 }))
    const freshSession = () => freshApp.fetch(new Request('http://local.test/api/session', { headers: { authorization: 'Bearer worker-fresh' } }), bindings)
    const fresh = await (await freshSession()).json()
    expect(fresh.clinicId).toBe('rbac-clinic-2')
    expect(fresh.workerId).not.toBe(initialSession.workerId)
    expect((await send({ operation: 'access', email, active: false, expectedRevision: onboard.id })).status).toBe(409)
    expect((await send({ operation: 'access', email, active: false, expectedRevision: moved.id })).status).toBe(200)

    db.close()
    db = new Database(path)
    bindings = { ...config, DB: d1Adapter(db) }
    expect((await freshSession()).status).toBe(403)
    const entries = (await (await audit()).json()).events
    expect(entries).toHaveLength(3)
    expect(entries[0]).toMatchObject({ before: { active: true }, after: { active: false } })
  } finally {
    db.close()
    rmSync(folder, { recursive: true, force: true })
  }
})

test('concurrent offboarding keeps an active administrator in each clinic', async () => {
  const db = new Database(':memory:')
  const admin = { role: 'admin', name: 'District admin', clinicIds: ['rbac-clinic-1', 'rbac-clinic-2'] }
  const bindings = { DB: d1Adapter(db), MUNDA_ROSTER: JSON.stringify({ ...roster, 'admin@example.test': admin }) }
  const send = (token: string, body: unknown) => request('admin/accounts', token, body, bindings)
  const off = (email: string, expectedRevision: number) => ({ operation: 'access', email, active: false, expectedRevision })
  try {
    expect((await send('admin', off('admin@example.test', 0))).status).toBe(409)
    expect((await send('admin', {
      operation: 'save', role: 'admin', email: 'admin@example.test', name: 'District admin',
      clinicIds: ['rbac-clinic-1'], expectedRevision: 0,
    })).status).toBe(409)
    expect((await send('admin', { operation: 'save', ...admin, email: 'successor@example.test', expectedRevision: null })).status).toBe(200)
    const [successor] = (await (await request('admin/audit', 'admin', undefined, bindings)).json()).events
    const responses = await Promise.all([
      send('admin', off('admin@example.test', 0)),
      send('successor', off('successor@example.test', successor.id)),
    ])
    expect(responses.map(({ status }) => status).filter((status) => status === 200)).toHaveLength(1)
    const sessions = await Promise.all(['admin', 'successor'].map((token) => request('session', token, undefined, bindings)))
    expect(sessions.map(({ status }) => status).sort()).toEqual([200, 403])
  } finally {
    db.close()
  }
})

test('the assigned reviewer owns the reply and only the originating worker sees progress', async () => {
  const db = new Database(':memory:')
  try {
    const bindings = { ...env, DB: d1Adapter(db) }
    const id = 'esc-reviewer-test'
    const referralId = 'ref-progress-test'
    const expectAction = async (item: string, action: string, actor: string, body: unknown, status: number) => {
      expect((await request(`clinic/${item}/${action}`, actor, body, bindings)).status).toBe(status)
    }
    const createdAt = new Date().toISOString()
    const sync = await request('sync', 'other-field', {
      visits: [],
      referrals: [{ id: referralId, householdId: 'test-home', dangerSign: 'Fixture', urgency: 'same-day', createdAt }],
      escalations: [{ id, householdId: 'test-home', summary: 'Fixture', flags: [], createdAt }],
    }, bindings)
    expect(sync.status).toBe(200)
    expect(await sync.json()).toMatchObject({
      referrals: [{ status: 'accepted' }], escalations: [{ status: 'accepted' }],
    })

    const item = `escalations/${id}`
    const reply = { note: 'Fixture reply' }
    await expectAction(item, 'assign', 'desk', { reviewerEmail: 'outside@example.test' }, 400)
    await expectAction(item, 'assign', 'outside', { reviewerEmail: 'outside@example.test' }, 404)
    await expectAction(item, 'answer', 'desk', reply, 409)
    await expectAction(item, 'assign', 'desk', { reviewerEmail: 'peer@example.test' }, 200)
    await expectAction(item, 'answer', 'desk', reply, 409)
    const outcomes = await Promise.all([
      request(`clinic/${item}/answer`, 'peer', reply, bindings),
      request(`clinic/${item}/answer`, 'peer', { note: 'Other fixture reply' }, bindings),
    ])
    expect(outcomes.map((response) => response.status).sort()).toEqual([200, 409])
    await expectAction(item, 'assign', 'desk', { reviewerEmail: 'desk@example.test' }, 409)
    const answered = await outcomes.find((response) => response.status === 200)!.json()

    const referral = `referrals/${referralId}`
    await expectAction(referral, 'claim', 'desk', {}, 200)
    await expectAction(referral, 'acknowledge', 'desk', { note: 'Fixture acknowledgement' }, 200)
    await expectAction(referral, 'arrive', 'desk', {}, 200)

    const progress = await request('referrals/progress', 'other-field', undefined, bindings)
    expect(progress.headers.get('cache-control')).toBe('no-store')
    expect(await progress.json()).toMatchObject({
      referrals: [{ id: referralId, arrivedAt: expect.any(String), ackNote: 'Fixture acknowledgement' }],
      opinions: [{ id, reviewer: 'Desk', reply: { note: answered.note, by: 'Desk' } }],
    })
    expect(await (await request('referrals/progress', 'field', undefined, bindings)).json())
      .toEqual({ referrals: [], opinions: [] })
    expect((await request('referrals/progress', 'desk', undefined, bindings)).status).toBe(403)
  } finally {
    db.close()
  }
})

test('a stale round editor cannot overwrite a newer D1 assignment', async () => {
  const db = new Database(':memory:')
  try {
    const bindings = { ...env, DB: d1Adapter(db) }
    const save = (expectedUpdatedAt: string | null) => app.fetch(new Request('http://local.test/api/clinic/round', {
      method: 'PUT',
      headers: { authorization: 'Bearer desk', 'content-type': 'application/json' },
      body: JSON.stringify({ workerId: 'field-1', households: [], schedule: [], expectedUpdatedAt }),
    }), bindings)
    const initial = await save(null)
    expect(initial.status).toBe(200)
    expect((await save(null)).status).toBe(409)
    const { updatedAt } = await initial.json()
    expect((await save(updatedAt)).status).toBe(200)
    expect((await save(updatedAt)).status).toBe(409)
  } finally {
    db.close()
  }
})
