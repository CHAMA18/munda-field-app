import { describe, expect, test } from 'bun:test'
import { createApp } from '../src/server/app'
import { referralAge } from '../src/server/assistantTools'
import type { DistrictEnv } from '../src/server/store'
import { withTurnId } from './roster'

/**
 * The desk's read: what is still waiting in this clinic's queue.
 *
 * A referral is open until the woman arrives, so the tool reports the stage
 * rather than filtering to one. Each row carries the queue's own id — the
 * reference `acknowledge_referral` takes — and never a patient name.
 *
 * Each test gets its own clinic: the demo fallbacks behind these stores are
 * module memory, so a shared clinic would let one test read another's queue.
 */

function harness(clinicId: string) {
  const roster = {
    [`${clinicId}-field@example.test`]: {
      role: 'worker', workerId: 'field-1', clinicId, clinicName: clinicId, district: 'District', name: 'Field',
    },
    [`${clinicId}-desk@example.test`]: { role: 'clinic', clinicId, clinicName: clinicId, name: 'Desk nurse' },
    [`${clinicId}-admin@example.test`]: { role: 'admin', name: 'District admin', clinicIds: [clinicId] },
  }
  const env: DistrictEnv = { MUNDA_ROSTER: JSON.stringify(roster) }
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
  /** A referral the field worker sent, as the app sends it. */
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
  const read = (token: string) =>
    request('assistant/tools/list_open_referrals', token, { callId: `call-${token}`, arguments: {} })
  const deskAction = (id: string, action: 'claim' | 'acknowledge' | 'arrive', note = '') =>
    request(`clinic/referrals/${id}/${action}`, `${clinicId}-desk`, { note })
  return { request, seedReferral, read, deskAction, ref: `ref-${clinicId}` }
}

test('the desk reads what is open, with stage, urgency, reference, village and age', async () => {
  const h = harness('read-open')
  await h.seedReferral(h.ref)
  const call = await h.read('read-open-desk')
  expect(call.status).toBe(200)
  expect(call.headers.get('cache-control')).toBe('no-store')
  const body = await call.json() as { ok: boolean; result: string }
  expect(body.ok).toBe(true)
  expect(body.result).toBe(
    `Open referrals — ${h.ref}: new, same-day, village not recorded, just now. ` +
    '1 open. The id before each colon is the reference acknowledge_referral takes.',
  )
  // The queue carries no household label through to the model.
  expect(body.result).not.toContain('home-1')
})

test('an acknowledged referral is still open, and an arrived one is not', async () => {
  const h = harness('read-stages')
  await h.seedReferral(h.ref)
  expect((await h.deskAction(h.ref, 'acknowledge', 'Called the family')).status).toBe(200)
  const acknowledged = await (await h.read('read-stages-desk')).json() as { result: string }
  expect(acknowledged.result).toContain(`${h.ref}: acknowledged, same-day`)

  expect((await h.deskAction(h.ref, 'arrive')).status).toBe(200)
  const arrived = await (await h.read('read-stages-desk')).json() as { result: string }
  expect(arrived.result).toBe('No referrals are open in this clinic\'s queue.')
})

test('a worker session cannot read the queue', async () => {
  const h = harness('read-worker')
  await h.seedReferral(h.ref)
  const call = await h.read('read-worker-field')
  expect(call.status).toBe(403)
  expect(await call.json()).toEqual({ ok: false, error: 'The worker role cannot call list_open_referrals.' })
})

test('an admin cannot read it either', async () => {
  const h = harness('read-admin')
  await h.seedReferral(h.ref)
  const call = await h.read('read-admin-admin')
  expect(call.status).toBe(403)
  expect(await call.json()).toEqual({ ok: false, error: 'The admin role cannot call list_open_referrals.' })
})

test('the queue a desk reads is its own clinic\'s', async () => {
  const mine = harness('read-mine')
  const other = harness('read-other')
  await mine.seedReferral(mine.ref)
  await other.seedReferral(other.ref)
  const body = await (await mine.read('read-mine-desk')).json() as { result: string }
  expect(body.result).toContain(mine.ref)
  expect(body.result).not.toContain(other.ref)
})

test('an empty queue is said plainly', async () => {
  const h = harness('read-empty')
  const body = await (await h.read('read-empty-desk')).json() as { ok: boolean; result: string }
  expect(body).toEqual({ ok: true, result: 'No referrals are open in this clinic\'s queue.' })
})

describe('referral age', () => {
  const now = Date.parse('2026-12-01T12:00:00Z')

  test('counts minutes, hours and days, and admits when it cannot', () => {
    expect(referralAge('2026-12-01T11:59:30Z', now)).toBe('just now')
    expect(referralAge('2026-12-01T11:20:00Z', now)).toBe('40m old')
    expect(referralAge('2026-12-01T09:00:00Z', now)).toBe('3h old')
    expect(referralAge('2026-11-29T12:00:00Z', now)).toBe('2d old')
    expect(referralAge(null, now)).toBe('age unknown')
    expect(referralAge('not a date', now)).toBe('age unknown')
  })
})
