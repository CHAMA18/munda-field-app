import { expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { createApp } from '../src/server/app'
import type { DistrictEnv } from '../src/server/store'
import { d1Adapter, withTurnId } from './roster'

/**
 * Phase one of the agentic plan: `list_today_visits` can be answered by the
 * district as well as by the browser.
 *
 * The browser path is untouched — these tests only exercise the new route, and
 * they exist to pin two properties: a tool reads only the caller's own data,
 * and every refusal is a sentence the agent can repeat.
 */

const worker = (id: string, clinicId: string) => ({
  role: 'worker', workerId: id, clinicId, clinicName: clinicId, district: 'District', name: id,
})

/** Each harness gets its own roster, so one test cannot switch off another's account. */
function harness(extra: Record<string, unknown> = {}) {
  const roster = {
    'field@example.test': worker('field-1', 'tools-clinic'),
    'peer@example.test': worker('field-2', 'tools-clinic'),
    'desk@example.test': { role: 'clinic', clinicId: 'tools-clinic', clinicName: 'Tools Clinic', name: 'Desk' },
    'admin@example.test': { role: 'admin', name: 'District admin', clinicIds: ['tools-clinic'] },
    ...extra,
  }
  const env: DistrictEnv = { MUNDA_ROSTER: JSON.stringify(roster) }
  const app = createApp(async (token) => ({
    uid: token, email: `${token}@example.test`, emailVerified: true, authTime: 1,
  }))
  function request(path: string, token?: string, body?: unknown, bindings: DistrictEnv = env, method?: 'PUT') {
    return app.fetch(new Request(`http://local.test/api/${path}`, {
      method: method ?? (body === undefined ? 'GET' : 'POST'),
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(withTurnId(body)),
    }), bindings)
  }
  return { env, request }
}

const round = {
  households: [
    {
      id: 'h-1', label: 'Amara Bello', head: 'Bello household', village: 'Testville', houseNo: 'H-1',
      distanceKm: 2.4, lat: -18.15, lng: 30.62, phoneTail: '0001', summary: '32 weeks pregnant',
    },
    {
      id: 'h-2', label: 'Tarisai Moyo', head: 'Moyo household', village: 'Kariba', houseNo: 'H-2',
      distanceKm: 5.1, lat: -18.2, lng: 30.7, phoneTail: '0002', summary: 'Newborn check',
    },
  ],
  schedule: [
    { id: 's-1', householdId: 'h-1', reason: 'anc', time: '10:30', priority: 'routine' },
    { id: 's-2', householdId: 'h-2', reason: 'newborn', time: '11:15', priority: 'newborn' },
  ],
}

/** A round is written by the desk, exactly as the clinic would write it. */
async function seedRound(request: ReturnType<typeof harness>['request'], bindings?: DistrictEnv) {
  const written = await request('clinic/round', 'desk', { workerId: 'field-1', ...round }, bindings, 'PUT')
  expect(written.status).toBe(200)
}

test('a field worker reads their own round, by reference, with no names', async () => {
  const { request } = harness()
  await seedRound(request)
  const call = await request('assistant/tools/list_today_visits', 'field', { callId: 'call-1', arguments: {} })
  expect(call.status).toBe(200)
  expect(call.headers.get('cache-control')).toBe('no-store')
  const body = await call.json() as { ok: boolean; result: string }
  expect(body.ok).toBe(true)
  expect(body.result).toBe(
    "Today's round — v1: Testville, anc; v2: Kariba, newborn. " +
    "Names stay on the worker's device, so refer to homes by reference.",
  )
  expect(body.result).not.toContain('Amara')
  expect(body.result).not.toContain('0001')
})

test('the round is the caller\'s own, whatever the arguments claim', async () => {
  const { request } = harness()
  await seedRound(request)
  // A model that names another worker, clinic or household changes nothing: the
  // account is resolved from the token, and the round from that account.
  const call = await request('assistant/tools/list_today_visits', 'field', {
    callId: 'call-2',
    arguments: { workerId: 'field-2', clinicId: 'somewhere-else', householdId: 'h-2' },
  })
  expect(call.status).toBe(200)
  const body = await call.json() as { result: string }
  expect(body.result).toContain('v1: Testville')
  expect(body.result).toContain('v2: Kariba')
})

test('a worker with no round is told so, not handed an empty string', async () => {
  const { request } = harness()
  const call = await request('assistant/tools/list_today_visits', 'peer', { callId: 'call-4', arguments: {} })
  expect(call.status).toBe(200)
  const body = await call.json() as { ok: boolean; result: string }
  expect(body.ok).toBe(true)
  expect(body.result).toBe(
    "Today's round — No visits are on the round today. " +
    "Names stay on the worker's device, so refer to homes by reference.",
  )
})

test('only the field worker role may call the round reader', async () => {
  const { request } = harness()
  await seedRound(request)
  for (const [token, role] of [['desk', 'clinic'], ['admin', 'admin']] as const) {
    const call = await request('assistant/tools/list_today_visits', token, { callId: `call-${token}`, arguments: {} })
    expect(call.status).toBe(403)
    expect(await call.json()).toEqual({ ok: false, error: `The ${role} role cannot call list_today_visits.` })
  }
})

test('a switched-off account is refused before the tool runs', async () => {
  // Its own clinic: switching an account off is held in module memory, so this
  // test must not share a clinic id with the harnesses above.
  const { request } = harness({
    'field@example.test': undefined,
    'peer@example.test': undefined,
    'desk@example.test': undefined,
    'admin@example.test': undefined,
    'offdesk@example.test': { role: 'clinic', clinicId: 'off-clinic', clinicName: 'Off Clinic', name: 'Desk' },
    'off@example.test': worker('field-off', 'off-clinic'),
  })
  expect((await request('clinic/round', 'offdesk', { workerId: 'field-off', ...round }, undefined, 'PUT')).status).toBe(200)
  expect((await request('clinic/team', 'offdesk', { email: 'off@example.test', active: false })).status).toBe(200)
  const call = await request('assistant/tools/list_today_visits', 'off', { callId: 'call-off', arguments: {} })
  expect(call.status).toBe(403)
  expect(await call.json()).toEqual({ error: 'This account has been switched off or needs a fresh sign-in' })
})

test('an unknown tool and a write tool are both refused as sentences', async () => {
  const { request } = harness()
  const unknown = await request('assistant/tools/delete_everything', 'field', { callId: 'call-5', arguments: {} })
  expect(unknown.status).toBe(404)
  expect(await unknown.json()).toEqual({ ok: false, error: 'There is no tool called delete_everything.' })

  // The write tools still run in the browser; the district does not execute them.
  for (const name of ['draft_visit_note', 'create_follow_up']) {
    const call = await request(`assistant/tools/${name}`, 'field', { callId: 'call-6', arguments: {} })
    expect(call.status).toBe(404)
    expect(await call.json()).toEqual({ ok: false, error: `There is no tool called ${name}.` })
  }
})

test('the route needs a signed-in district account', async () => {
  const { request } = harness()
  expect((await request('assistant/tools/list_today_visits', undefined, { callId: 'call-7', arguments: {} })).status).toBe(401)
  expect((await request('assistant/tools/list_today_visits', 'stranger', { callId: 'call-8', arguments: {} })).status).toBe(403)
})

test('a non-string call id is refused rather than coerced', async () => {
  const { request } = harness()
  await seedRound(request)
  const call = await request('assistant/tools/list_today_visits', 'field', { callId: 42 })
  expect(call.status).toBe(400)
  expect(await call.json()).toEqual({ error: 'The call id must be a string' })
})

test('a district database marks completed homes, and a demo deployment does not', async () => {
  const { env, request } = harness()
  const db = new Database(':memory:')
  const bindings: DistrictEnv = { ...env, DB: d1Adapter(db) }
  try {
    await seedRound(request, bindings)
    const before = await request('assistant/tools/list_today_visits', 'field', { callId: 'c1', arguments: {} }, bindings)
    const beforeBody = await before.json() as { result: string }
    expect(beforeBody.result).toContain('v1: Testville, anc, not done')
    expect(beforeBody.result).toContain('v2: Kariba, newborn, not done')

    const sync = await request('sync', 'field', {
      visits: [{
        id: 'visit-1', householdId: 'h-1', householdLabel: 'Amara Bello', village: 'Testville',
        reason: 'anc', completedAt: new Date().toISOString(), summary: 'Checked',
      }],
      referrals: [], escalations: [],
    }, bindings)
    expect(sync.status).toBe(200)

    const after = await request('assistant/tools/list_today_visits', 'field', { callId: 'c2', arguments: {} }, bindings)
    const afterBody = await after.json() as { result: string }
    expect(afterBody.result).toContain('v1: Testville, anc, done')
    expect(afterBody.result).toContain('v2: Kariba, newborn, not done')
  } finally {
    db.close()
  }
})

test('without a database the district says nothing about completion', async () => {
  const { request } = harness()
  await seedRound(request)
  const call = await request('assistant/tools/list_today_visits', 'field', { callId: 'c3', arguments: {} })
  const body = await call.json() as { result: string }
  expect(body.result).not.toContain('done')
})
