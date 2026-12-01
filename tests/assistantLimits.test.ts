import { expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { createApp } from '../src/server/app'
import { DAILY_TOOL_LIMIT, TURN_TOOL_LIMIT } from '../src/server/assistantTools'
import type { DistrictEnv } from '../src/server/store'
import { d1Adapter } from './roster'

/**
 * The executor's budget: four calls per turn, and a daily ceiling per account.
 *
 * Failing closed means two things here. A call over budget is not run — the
 * write that would have filed a proposal files nothing — and the agent is handed
 * a sentence it can say out loud, so the model is told it is out of budget
 * rather than left to guess or retry.
 *
 * A turn is one user message, named by the client; the day is UTC.
 */

function harness(clinicId: string) {
  const roster = {
    [`${clinicId}-field@example.test`]: {
      role: 'worker', workerId: 'field-1', clinicId, clinicName: clinicId, district: 'District', name: 'Field',
    },
    [`${clinicId}-desk@example.test`]: { role: 'clinic', clinicId, clinicName: clinicId, name: 'Desk nurse' },
  }
  const env: DistrictEnv = { MUNDA_ROSTER: JSON.stringify(roster) }
  const app = createApp(async (token) => ({
    uid: token, email: `${token}@example.test`, emailVerified: true, authTime: 1,
  }))
  function request(path: string, token: string, body?: unknown, bindings: DistrictEnv = env) {
    return app.fetch(new Request(`http://local.test/api/${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    }), bindings)
  }
  /** A referral the field worker sent, as the app sends it. */
  async function seedReferral(id: string, bindings: DistrictEnv = env) {
    const sync = await request('sync', `${clinicId}-field`, {
      visits: [],
      escalations: [],
      referrals: [{
        id, visitId: `visit-${id}`, householdId: 'home-1', distanceKm: 2,
        dangerSign: 'Bleeding', urgency: 'same-day', note: 'Sent from the field',
        createdAt: new Date().toISOString(),
      }],
    }, bindings)
    expect(sync.status).toBe(200)
  }
  // Call ids are reserved across the whole process in the demo store, so each
  // harness prefixes its own: a collision would be answered as another account's
  // call rather than run.
  const read = (turnId: string, callId = `${clinicId}-${turnId}`, bindings: DistrictEnv = env) =>
    request('assistant/tools/list_open_referrals', `${clinicId}-desk`, { callId, turnId, arguments: {} }, bindings)
  const propose = (turnId: string, callId = `${clinicId}-${turnId}`) =>
    request('assistant/tools/acknowledge_referral', `${clinicId}-desk`, {
      callId, turnId, arguments: { referralId: `ref-${clinicId}`, note: 'Called the family' },
    })
  const proposals = async () =>
    (await (await request('clinic/assistant/proposals', `${clinicId}-desk`)).json()) as { proposals: unknown[] }
  return { env, request, seedReferral, read, propose, proposals, ref: `ref-${clinicId}` }
}

test('a turn may run four tool calls, and the fifth is refused without running', async () => {
  const h = harness('limit-turn')
  await h.seedReferral(h.ref)
  for (let call = 1; call <= TURN_TOOL_LIMIT; call += 1) {
    expect((await h.read('turn-1', `limit-turn-${call}`)).status).toBe(200)
  }
  const refused = await h.propose('turn-1', 'limit-turn-5')
  expect(refused.status).toBe(429)
  expect(await refused.json()).toEqual({
    ok: false,
    error: 'This turn has used its 4 tool calls, so the district did not run another. ' +
      'Answer with what you already have, and ask the worker to send a new message if they need more.',
  })
  // The fifth call never ran, so it filed nothing.
  expect((await h.proposals()).proposals).toEqual([])
})

test('the next turn starts with a fresh four', async () => {
  const h = harness('limit-next-turn')
  for (let call = 1; call <= TURN_TOOL_LIMIT; call += 1) {
    expect((await h.read('turn-a', `limit-next-a-${call}`)).status).toBe(200)
  }
  expect((await h.read('turn-a', 'limit-next-a-5')).status).toBe(429)
  expect((await h.read('turn-b', 'limit-next-b-1')).status).toBe(200)
})

test('the daily ceiling stops the account however many turns it opens', async () => {
  const h = harness('limit-day')
  for (let call = 1; call <= DAILY_TOOL_LIMIT; call += 1) {
    expect((await h.read(`turn-${call}`, `limit-day-${call}`)).status).toBe(200)
  }
  const refused = await h.read('turn-last', 'limit-day-last')
  expect(refused.status).toBe(429)
  expect(await refused.json()).toEqual({
    ok: false,
    error: `This account has used its ${DAILY_TOOL_LIMIT} tool calls for today, so the district did not run another. ` +
      'Answer with what you already have, and tell the worker the limit resets tomorrow.',
  })
})

test('a call that names no turn is refused rather than run', async () => {
  const h = harness('limit-noturn')
  await h.seedReferral(h.ref)
  const call = await h.request('assistant/tools/acknowledge_referral', 'limit-noturn-desk', {
    callId: 'limit-noturn-1',
    arguments: { referralId: h.ref, note: 'Called the family' },
  })
  expect(call.status).toBe(400)
  expect(await call.json()).toEqual({
    ok: false,
    error: 'A tool call needs the turn it belongs to, so the district did not run it.',
  })
  expect((await h.proposals()).proposals).toEqual([])
})

test('the count lives in the district database', async () => {
  const h = harness('limit-d1')
  const db = new Database(':memory:')
  const bindings: DistrictEnv = { ...h.env, DB: d1Adapter(db) }
  try {
    await h.seedReferral(h.ref, bindings)
    for (let call = 1; call <= TURN_TOOL_LIMIT; call += 1) {
      expect((await h.read('turn-d1', `d1-${call}`, bindings)).status).toBe(200)
    }
    expect((await h.read('turn-d1', 'd1-5', bindings)).status).toBe(429)
    const row = db.query('SELECT count(*) AS n FROM assistant_tool_events').get() as { n: number }
    expect(row.n).toBe(TURN_TOOL_LIMIT)
  } finally {
    db.close()
  }
})
