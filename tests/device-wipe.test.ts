import { describe, expect, test } from 'bun:test'
import { createApp } from '../src/server/app'
import type { Identity } from '../src/server/auth'
import { TEST_CLINIC_EMAIL, TEST_ENV, TEST_WORKER_EMAIL } from './roster'

/**
 * The lost-device kill switch. Revoking the login (switching the account off)
 * already stops the session; this is the phone half — a pending wipe flag the
 * clinic sets, the device answers by erasing itself, and the district refuses
 * syncs in between.
 */

const WORKER: Identity = { uid: 'uid-worker', email: TEST_WORKER_EMAIL }
const CLINIC: Identity = { uid: 'uid-desk', email: TEST_CLINIC_EMAIL }

const app = createApp(async (token) => {
  if (token === 'worker-token') return WORKER
  if (token === 'clinic-token') return CLINIC
  return null
})

const env = TEST_ENV
const WORKER_ID = 'chw-test'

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

const setWipe = (wipe: boolean, token = 'clinic-token', workerId = WORKER_ID) =>
  request(`/api/clinic/devices/${workerId}/wipe`, token, { wipe })

const wipeStatus = () => request('/api/device/wipe', 'worker-token')

async function syncBatch() {
  return request('/api/sync', 'worker-token', {
    workerId: 'chw-test',
    clinicId: 'clinic-test',
    clientTime: '2026-11-26T12:30:00.000Z',
    batchId: 'batch-wipe-test',
    visits: [],
    referrals: [],
    escalations: [],
  })
}

describe('the lost-device kill switch', () => {
  test('the clinic sets the flag and the device sees it', async () => {
    const set = await setWipe(true)
    expect(set.status).toBe(200)
    expect(await set.json()).toMatchObject({ ok: true, workerId: WORKER_ID, wipePending: true })

    const status = await wipeStatus()
    expect(status.status).toBe(200)
    expect(await status.json()).toMatchObject({ wipePending: true })

    const team = (await (await request('/api/clinic/team', 'clinic-token')).json()) as {
      accounts: { email: string; wipePending?: boolean }[]
    }
    expect(team.accounts.find((row) => row.email === TEST_WORKER_EMAIL)?.wipePending).toBe(true)
  })

  test('a pending wipe refuses the sync', async () => {
    await setWipe(true)
    const refused = await syncBatch()
    expect(refused.status).toBe(403)
    expect(await refused.json()).toMatchObject({ error: expect.stringContaining('erasure') })
  })

  test('the device acknowledges, and the sync goes through again', async () => {
    await setWipe(true)
    const ack = await request('/api/device/wipe-ack', 'worker-token', {})
    expect(ack.status).toBe(200)

    expect(await wipeStatus().then((response) => response.json())).toMatchObject({
      wipePending: false,
    })
    expect((await syncBatch()).status).toBe(200)
  })

  test('the clinic cancels a wipe before the device ever sees it', async () => {
    await setWipe(true)
    await setWipe(false)
    expect(await wipeStatus().then((response) => response.json())).toMatchObject({
      wipePending: false,
    })
    expect((await syncBatch()).status).toBe(200)
  })

  test('only the clinic can set it, and only for its own workers', async () => {
    expect((await setWipe(true, 'worker-token')).status).toBe(403)
    expect((await setWipe(true, 'clinic-token', 'chw-someone-else')).status).toBe(404)
    expect((await setWipe('yes' as unknown as boolean)).status).toBe(400)
  })

  test('a clinic account cannot check a device wipe', async () => {
    expect((await request('/api/device/wipe', 'clinic-token')).status).toBe(403)
  })
})
