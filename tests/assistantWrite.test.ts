import { expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { createApp } from '../src/server/app'
import type { DistrictEnv } from '../src/server/store'
import { d1Adapter, withTurnId } from './roster'

/**
 * The desk's first assistant write: `acknowledge_referral`.
 *
 * It is a proposal, not a write. The district files it with the call id that
 * produced it, and a person at the desk approves it; only then does the desk's
 * own acknowledge path run, leaving the audit row the button would have left.
 *
 * Each test gets its own clinic: the demo fallbacks behind these stores are
 * module memory, so sharing a clinic would let one test decide another's card.
 */

function harness(clinicId: string, extra: Partial<DistrictEnv> = {}) {
  const roster = {
    [`${clinicId}-field@example.test`]: {
      role: 'worker', workerId: 'field-1', clinicId, clinicName: clinicId, district: 'District', name: 'Field',
    },
    [`${clinicId}-desk@example.test`]: { role: 'clinic', clinicId, clinicName: clinicId, name: 'Desk nurse' },
    [`${clinicId}-other@example.test`]: { role: 'clinic', clinicId: `${clinicId}-2`, clinicName: 'Other', name: 'Other desk' },
    [`${clinicId}-admin@example.test`]: { role: 'admin', name: 'District admin', clinicIds: [clinicId] },
  }
  const env: DistrictEnv = { MUNDA_ROSTER: JSON.stringify(roster), ...extra }
  const app = createApp(async (token) => ({
    uid: token, email: `${token}@example.test`, emailVerified: true, authTime: 1,
  }))
  function request(path: string, token?: string, body?: unknown) {
    return app.fetch(new Request(`http://local.test/api/${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(withTurnId(body)),
    }), env)
  }
  /** A referral the field worker sent, as the app would send it. */
  async function seedReferral(id: string) {
    const sync = await request('sync', `${clinicId}-field`, {
      visits: [],
      escalations: [],
      referrals: [{
        id, visitId: `visit-${id}`, householdId: 'home-1', distanceKm: 2,
        dangerSign: 'Bleeding', urgency: 'same-day', note: 'Sent from the field',
        createdAt: new Date().toISOString(),
      }],
    })
    expect(sync.status).toBe(200)
    expect(await sync.json()).toMatchObject({ referrals: [{ id, status: 'accepted' }] })
  }
  const propose = (token: string, callId: string, args: unknown) =>
    request('assistant/tools/acknowledge_referral', token, { callId, arguments: args })
  const queue = async (token = `${clinicId}-desk`) =>
    (await (await request('clinic/queue', token)).json()) as
      { referrals: { id: string; stage: string }[] }
  const proposals = async () =>
    (await (await request('clinic/assistant/proposals', `${clinicId}-desk`)).json()) as
      { proposals: { id: string; status: string; targetId: string; note: string }[] }
  return { request, seedReferral, propose, queue, proposals, ref: `ref-${clinicId}` }
}

test('a worker session cannot call the desk tool', async () => {
  const h = harness('write-worker')
  // Item ids are reserved across clinics in the demo store, so each clinic names its own.
  const ref = h.ref
  await h.seedReferral(ref)
  const call = await h.propose('write-worker-field', 'call-worker', { referralId: ref, note: 'All fine' })
  expect(call.status).toBe(403)
  expect(await call.json()).toEqual({ ok: false, error: 'The worker role cannot call acknowledge_referral.' })
  expect((await h.proposals()).proposals).toEqual([])
})

test('an admin cannot call it either', async () => {
  const h = harness('write-admin')
  // Item ids are reserved across clinics in the demo store, so each clinic names its own.
  const ref = h.ref
  await h.seedReferral(ref)
  const call = await h.propose('write-admin-admin', 'call-admin', { referralId: ref, note: 'All fine' })
  expect(call.status).toBe(403)
  expect(await call.json()).toEqual({ ok: false, error: 'The admin role cannot call acknowledge_referral.' })
})

test('the desk gets a proposal, and the queue is untouched until it is approved', async () => {
  const h = harness('write-propose')
  // Item ids are reserved across clinics in the demo store, so each clinic names its own.
  const ref = h.ref
  await h.seedReferral(ref)
  const call = await h.propose('write-propose-desk', 'call-1', { referralId: ref, note: 'Seen, mother is resting well' })
  expect(call.status).toBe(200)
  const body = await call.json() as { ok: boolean; result: string; proposalId: string }
  expect(body.ok).toBe(true)
  expect(body.result).toBe(
    `Proposed: acknowledge ${ref} with the note "Seen, mother is resting well". ` +
    'It waits for the desk to approve it, so nothing is on the record yet. ' +
    'Tell the nurse it is ready to approve, and do not say it is saved.',
  )
  expect(body.proposalId).toBeTruthy()

  const queued = await h.queue()
  expect(queued.referrals).toContainEqual(expect.objectContaining({ id: ref, stage: 'new' }))
  const pending = await h.proposals()
  expect(pending.proposals).toEqual([
    expect.objectContaining({ id: body.proposalId, status: 'proposed', targetId: ref, note: 'Seen, mother is resting well' }),
  ])
})

test('the same call id proposes once and replays its answer', async () => {
  const h = harness('write-replay')
  // Item ids are reserved across clinics in the demo store, so each clinic names its own.
  const ref = h.ref
  await h.seedReferral(ref)
  const first = await h.propose('write-replay-desk', 'call-dup', { referralId: ref, note: 'First wording' })
  const firstBody = await first.json() as { proposalId: string }
  // A reconnect, then the same call with different words: it is the same call.
  const again = await h.propose('write-replay-desk', 'call-dup', { referralId: ref, note: 'Second wording' })
  expect(again.status).toBe(200)
  expect(await again.json()).toMatchObject({ ok: true, proposalId: firstBody.proposalId, replay: true })
  expect((await h.proposals()).proposals).toHaveLength(1)
})

test('another account cannot reuse a call id', async () => {
  const h = harness('write-callowner')
  // Item ids are reserved across clinics in the demo store, so each clinic names its own.
  const ref = h.ref
  await h.seedReferral(ref)
  await h.propose('write-callowner-desk', 'call-owned', { referralId: ref, note: 'From the first desk' })
  const stolen = await h.propose('write-callowner-other', 'call-owned', { referralId: ref, note: 'Not mine' })
  expect(stolen.status).toBe(409)
  expect(await stolen.json()).toEqual({ error: 'That call id belongs to another account' })
})

test('approving runs the desk action once, and the queue records it', async () => {
  const h = harness('write-approve')
  // Item ids are reserved across clinics in the demo store, so each clinic names its own.
  const ref = h.ref
  await h.seedReferral(ref)
  const proposed = await h.propose('write-approve-desk', 'call-a', { referralId: ref, note: 'Called the family' })
  const { proposalId } = await proposed.json() as { proposalId: string }

  const approved = await h.request(`clinic/assistant/proposals/${proposalId}/approve`, 'write-approve-desk', {})
  expect(approved.status).toBe(200)
  expect(await approved.json()).toMatchObject({
    ok: true,
    proposal: { id: proposalId, status: 'applied', targetId: ref, note: 'Called the family', decidedBy: 'write-approve-desk@example.test' },
  })

  // The stage comes from the same `clinic_actions` row the button writes.
  expect((await h.queue()).referrals).toContainEqual(expect.objectContaining({ id: ref, stage: 'acknowledged' }))
  expect((await h.proposals()).proposals).toEqual([])

  const twice = await h.request(`clinic/assistant/proposals/${proposalId}/approve`, 'write-approve-desk', {})
  expect(twice.status).toBe(409)
  expect(await twice.json()).toEqual({ error: 'That proposal was already decided.' })
})

test('a proposal from one clinic is invisible to another', async () => {
  const h = harness('write-scope')
  // Item ids are reserved across clinics in the demo store, so each clinic names its own.
  const ref = h.ref
  await h.seedReferral(ref)
  const proposed = await h.propose('write-scope-desk', 'call-scope', { referralId: ref, note: 'Mine to approve' })
  const { proposalId } = await proposed.json() as { proposalId: string }
  expect((await h.request(`clinic/assistant/proposals/${proposalId}/approve`, 'write-scope-other', {})).status).toBe(404)
  expect((await h.request('clinic/assistant/proposals/not-a-proposal/approve', 'write-scope-desk', {})).status).toBe(404)
  expect((await h.request(`clinic/assistant/proposals/${proposalId}/approve`, 'write-scope-field', {})).status).toBe(403)
})

test('a referral outside the queue is refused, and nothing is filed', async () => {
  const h = harness('write-missing')
  // Item ids are reserved across clinics in the demo store, so each clinic names its own.
  const ref = h.ref
  const missing = await h.propose('write-missing-desk', 'call-missing', { referralId: 'ref-nope', note: 'Never sent' })
  expect(missing.status).toBe(404)
  expect(await missing.json()).toEqual({ ok: false, error: "That referral is not in this clinic's queue." })
  expect((await h.proposals()).proposals).toEqual([])
})

test('a note, and a referral to note, are both required', async () => {
  const h = harness('write-args')
  // Item ids are reserved across clinics in the demo store, so each clinic names its own.
  const ref = h.ref
  await h.seedReferral(ref)
  const noNote = await h.propose('write-args-desk', 'call-no-note', { referralId: ref, note: '  ' })
  expect(noNote.status).toBe(400)
  expect(await noNote.json()).toEqual({
    ok: false,
    error: "An acknowledgement needs a short note on the record, in the nurse's words.",
  })
  const noTarget = await h.propose('write-args-desk', 'call-no-target', { note: 'A note with no referral' })
  expect(noTarget.status).toBe(400)
  expect(await noTarget.json()).toEqual({
    ok: false,
    error: 'Name the referral to acknowledge, such as R-1234.',
  })
  expect((await h.proposals()).proposals).toEqual([])
})

test('an already acknowledged referral is not proposed again', async () => {
  const h = harness('write-acked')
  // Item ids are reserved across clinics in the demo store, so each clinic names its own.
  const ref = h.ref
  await h.seedReferral(ref)
  const first = await h.propose('write-acked-desk', 'call-first', { referralId: ref, note: 'First acknowledgement' })
  const { proposalId } = await first.json() as { proposalId: string }
  await h.request(`clinic/assistant/proposals/${proposalId}/approve`, 'write-acked-desk', {})

  const second = await h.propose('write-acked-desk', 'call-second', { referralId: ref, note: 'Second attempt' })
  expect(second.status).toBe(409)
  expect(await second.json()).toEqual({
    ok: false,
    error: 'That referral already has an acknowledgement on the record.',
  })
})

test('rejecting leaves the queue alone', async () => {
  const h = harness('write-reject')
  // Item ids are reserved across clinics in the demo store, so each clinic names its own.
  const ref = h.ref
  await h.seedReferral(ref)
  const proposed = await h.propose('write-reject-desk', 'call-reject', { referralId: ref, note: 'No, not this one' })
  const { proposalId } = await proposed.json() as { proposalId: string }
  const rejected = await h.request(`clinic/assistant/proposals/${proposalId}/reject`, 'write-reject-desk', {})
  expect(rejected.status).toBe(200)
  expect(await rejected.json()).toMatchObject({ ok: true, proposal: { id: proposalId, status: 'rejected' } })
  expect((await h.queue()).referrals).toContainEqual(expect.objectContaining({ id: ref, stage: 'new' }))
  expect((await h.request(`clinic/assistant/proposals/${proposalId}/approve`, 'write-reject-desk', {})).status).toBe(409)
})

test('the proposal and the call id live in the district database', async () => {
  const db = new Database(':memory:')
  try {
    const h = harness('write-d1', { DB: d1Adapter(db) })
    const ref = h.ref
    await h.seedReferral(ref)
    const first = await h.propose('write-d1-desk', 'call-d1', { referralId: ref, note: 'Stored in the district' })
    const { proposalId } = await first.json() as { proposalId: string }
    await h.propose('write-d1-desk', 'call-d1', { referralId: ref, note: 'Stored in the district' })

    const count = (sql: string) => (db.query(sql).get() as { n: number }).n
    expect(count('SELECT count(*) AS n FROM assistant_tool_calls')).toBe(1)
    expect(count('SELECT count(*) AS n FROM assistant_proposals')).toBe(1)
    expect((db.query('SELECT status, note FROM assistant_proposals').get() as { status: string; note: string }))
      .toEqual({ status: 'proposed', note: 'Stored in the district' })

    await h.request(`clinic/assistant/proposals/${proposalId}/approve`, 'write-d1-desk', {})
    expect((db.query('SELECT status FROM assistant_proposals').get() as { status: string }).status).toBe('applied')
    // The audit row is the desk's own action, written by the same function.
    expect(count("SELECT count(*) AS n FROM clinic_actions WHERE action = 'acknowledge'")).toBe(1)
  } finally {
    db.close()
  }
})

test('a write with no call id is refused before anything is filed', async () => {
  const h = harness('write-nocall')
  // Item ids are reserved across clinics in the demo store, so each clinic names its own.
  const ref = h.ref
  await h.seedReferral(ref)
  const call = await h.request('assistant/tools/acknowledge_referral', 'write-nocall-desk', {
    arguments: { referralId: ref, note: 'A note' },
  })
  expect(call.status).toBe(400)
  expect(await call.json()).toEqual({ ok: false, error: 'acknowledge_referral needs a call id.' })
  expect((await h.proposals()).proposals).toEqual([])
})
