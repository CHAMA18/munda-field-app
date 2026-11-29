import { describe, expect, test } from 'bun:test'
import { createApp } from '../src/server/app'
import { PACKS } from '../src/data/protocol'
import type { DistrictEnv } from '../src/server/store'
import { TEST_ENV, TEST_WORKER_EMAIL } from './roster'

/**
 * App Check and Remote Config contracts at the Worker edge.
 *
 * A missing token is refused before identity is read, so these tests never
 * reach Google's key server. Signature verification itself is Firebase's JWKS
 * check and is exercised end to end only with a real attested client.
 */

const app = createApp(async () => ({ uid: 'uid-worker', email: TEST_WORKER_EMAIL }))
const enforced: DistrictEnv = { ...TEST_ENV, APP_CHECK_REQUIRED: '1' }

const request = (path: string, method = 'GET') =>
  new Request(`http://local.test${path}`, {
    method,
    headers: { authorization: 'Bearer test-token', 'content-type': 'application/json' },
    ...(method === 'POST' ? { body: '{}' } : {}),
  })

describe('App Check enforcement', () => {
  test('sync is refused without a token', async () => {
    const response = await app.fetch(request('/api/sync', 'POST'), enforced)
    expect(response.status).toBe(401)
    expect(await response.json()).toEqual({ error: 'App Check verification failed' })
  })

  test('an escalation action is refused without a token', async () => {
    const response = await app.fetch(
      request('/api/clinic/escalations/esc-1/answer', 'POST'),
      enforced,
    )
    expect(response.status).toBe(401)
  })

  test('enforcement is off unless the Worker opts in', async () => {
    const response = await app.fetch(request('/api/sync', 'POST'), TEST_ENV)
    // No App Check gate: the empty batch reaches the handler, which reads identity.
    expect(response.status).not.toBe(401)
  })
})

describe('Remote Config protocol version', () => {
  test('serves the pack the district names', async () => {
    const older = PACKS[0]
    const response = await app.fetch(
      new Request(`http://local.test/api/protocol/latest?version=${older.version}`),
      TEST_ENV,
    )
    const body = (await response.json()) as { version: string; requested: string | null }
    expect(response.status).toBe(200)
    expect(body.version).toBe(older.version)
    expect(body.requested).toBe(older.version)
  })

  test('falls back to the latest for an unknown version', async () => {
    const response = await app.fetch(
      new Request('http://local.test/api/protocol/latest?version=does-not-exist'),
      TEST_ENV,
    )
    const body = (await response.json()) as { version: string }
    expect(response.status).toBe(200)
    expect(body.version).toBe(PACKS[PACKS.length - 1].version)
  })
})
