import { OfflineError } from './api'

export class DistrictRequestError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
  }
}

/**
 * The district refused the token itself, not the request: only a fresh
 * sign-in helps. Telling this apart from a dropped connection is what stops
 * the field app from promising "queued — it will go when you reach signal"
 * for work that needs a new session first. (The clinic desk's
 * `isSessionExpired` in `../lib/clinic` is the same test for its own error.)
 */
export const isSessionExpired = (cause: unknown): boolean =>
  cause instanceof DistrictRequestError && cause.status === 401

/**
 * All district calls go through here so there is one place that knows what
 * "no signal" looks like. The store follows the device's own connection state,
 * and a failed fetch is treated exactly like a missing one.
 */
export async function syncRequest<T>(url: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers)
  // Loaded on first call: the App Check SDK (and Firebase itself) must not sit
  // in the first-paint path, and tests can import this module without a browser.
  const { appCheckToken } = await import('./appcheck')
  const appCheck = await appCheckToken()
  if (appCheck) headers.set('x-firebase-appcheck', appCheck)

  let response: Response
  try {
    response = await fetch(url, { ...init, headers })
  } catch {
    throw new OfflineError()
  }

  if (!response.ok) {
    // The district explains refusals (not on the roster, App Check failed,
    // store unavailable). Showing that reason is the difference between
    // "something broke" and the worker knowing who to ask.
    const body = (await response.json().catch(() => null)) as { error?: unknown } | null
    const detail = typeof body?.error === 'string' ? body.error.trim() : ''
    // An edge or proxy outage answers 503 with no district words to show, so
    // the queued work simply waits for signal. A 503 the district did explain
    // keeps its own reason: "no signal" would be untrue and unhelpful.
    if (response.status === 503 && !detail) {
      throw new OfflineError('No signal — the district could not be reached.')
    }
    throw new DistrictRequestError(response.status, detail || `Request failed: ${response.status}`)
  }

  try {
    return (await response.json()) as T
  } catch {
    // A captive portal or proxy answers 200 with its own page, not the district's
    // reply. "Unexpected token <" is not something a worker can act on.
    throw new Error('The district sent a reply this app could not read. Try again.')
  }
}

export type { SyncRequest, SyncResponse } from './api'
