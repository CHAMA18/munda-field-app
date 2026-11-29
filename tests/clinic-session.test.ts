import { afterEach, describe, expect, test } from 'bun:test'
import {
  ClinicRequestError,
  clinicErrorMessage,
  fetchClinicQueue,
  isSessionExpired,
  sendClinicAction,
} from '../src/lib/clinic'

/**
 * A desk left open overnight must not sit on "Session expired" and keep polling.
 * A refused token has to end the session and return the desk to sign-in; every
 * other failure stays on the board as an error.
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

describe('the clinic desk and an expired session', () => {
  test('a refused queue call reports the 401 and its message', async () => {
    respond(401, { error: 'Session expired — sign in again' })

    const cause = await failureOf(fetchClinicQueue('stale-token'))
    expect(cause).toBeInstanceOf(ClinicRequestError)
    expect((cause as ClinicRequestError).status).toBe(401)
    expect((cause as ClinicRequestError).message).toBe('Session expired — sign in again')
    expect(isSessionExpired(cause)).toBe(true)
  })

  test('a 401 signs the desk out instead of showing an error', async () => {
    respond(401, { error: 'Session expired — sign in again' })
    let signedOut = 0

    const cause = await failureOf(fetchClinicQueue('stale-token'))
    const shown = clinicErrorMessage(cause, () => {
      signedOut += 1
    })

    expect(shown).toBeNull()
    expect(signedOut).toBe(1)
  })

  test('a refused action signs the desk out too', async () => {
    respond(401, { error: 'Session expired — sign in again' })
    let signedOut = 0

    const cause = await failureOf(
      sendClinicAction('stale-token', { kind: 'referral', id: 'ref-1', action: 'claim' }),
    )
    const shown = clinicErrorMessage(cause, () => {
      signedOut += 1
    })

    expect(shown).toBeNull()
    expect(signedOut).toBe(1)
  })

  test('an ordinary failure keeps the desk signed in and shows its message', async () => {
    respond(503, { error: 'District store unavailable' })
    let signedOut = 0

    const cause = await failureOf(fetchClinicQueue('good-token'))
    const shown = clinicErrorMessage(cause, () => {
      signedOut += 1
    })

    expect(isSessionExpired(cause)).toBe(false)
    expect(shown).toBe('District store unavailable')
    expect(signedOut).toBe(0)
  })

  test('a role refusal is not mistaken for an expired session', async () => {
    respond(403, { error: 'This account is not clinic staff' })
    let signedOut = 0

    const cause = await failureOf(fetchClinicQueue('worker-token'))
    const shown = clinicErrorMessage(cause, () => {
      signedOut += 1
    })

    expect(shown).toBe('This account is not clinic staff')
    expect(signedOut).toBe(0)
  })
})
