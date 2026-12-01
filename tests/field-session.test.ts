import { afterEach, describe, expect, test } from 'bun:test'
import { DistrictRequestError, isSessionExpired, syncRequest } from '../src/lib/client'

/**
 * A field device whose token expired overnight must not sit on "no signal"
 * and keep retrying work that needs a fresh sign-in. A 401 ends the session
 * (the store signs out on it); every other failure — no signal, a district
 * outage, a roster refusal — stays exactly where it was.
 */

const realFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = realFetch
})

function respond(status: number, body: unknown) {
  globalThis.fetch = (async () =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    })) as typeof fetch
}

const failureOf = async (call: Promise<unknown>): Promise<unknown> =>
  call.then(
    () => null,
    (cause) => cause,
  )

describe('the field app and an expired session', () => {
  test('a refused sync call reports the 401 and the district message', async () => {
    respond(401, { error: 'Session expired — sign in again' })

    const cause = await failureOf(
      syncRequest('/api/sync', { headers: { authorization: 'Bearer stale-token' } }),
    )
    expect(cause).toBeInstanceOf(DistrictRequestError)
    expect((cause as DistrictRequestError).status).toBe(401)
    expect((cause as DistrictRequestError).message).toBe('Session expired — sign in again')
    expect(isSessionExpired(cause)).toBe(true)
  })

  test('a missing token is a session problem too', async () => {
    respond(401, { error: 'Sign in to use the district' })

    const cause = await failureOf(syncRequest('/api/schedule'))
    expect(isSessionExpired(cause)).toBe(true)
  })

  test('no signal is not mistaken for an expired session', async () => {
    globalThis.fetch = (async () => {
      throw new Error('network down')
    }) as typeof fetch

    const cause = await failureOf(syncRequest('/api/sync'))
    expect(isSessionExpired(cause)).toBe(false)
  })

  test('a district outage keeps the district words and stays signed in', async () => {
    respond(503, { error: 'District store unavailable' })

    const cause = await failureOf(syncRequest('/api/sync'))
    expect(cause).toBeInstanceOf(DistrictRequestError)
    expect((cause as DistrictRequestError).message).toBe('District store unavailable')
    expect(isSessionExpired(cause)).toBe(false)
  })

  test('a role refusal is not mistaken for an expired session', async () => {
    respond(403, { error: 'Only a field worker account can load a round' })

    const cause = await failureOf(syncRequest('/api/schedule'))
    expect(isSessionExpired(cause)).toBe(false)
  })
})
