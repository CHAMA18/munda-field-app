import { readFileSync } from 'node:fs'

/**
 * Authenticated smoke test for the deployed Napster proxy.
 *
 * Signs in with a real district account, checks assistant configuration, and
 * requests one chat and one video session. The script verifies session creation.
 *
 *   MUNDA_SMOKE_EMAIL=you@example.org \
 *   MUNDA_SMOKE_PASSWORD='…' \
 *   bun run smoke:napster
 *
 * The web API key is read from FIREBASE_WEB_API_KEY, or from the public key
 * already registered for this app in src/lib/firebase.ts.
 *
 * A successful run spends two sessions on the owner's key. Logs contain only
 * diagnostic text generated here, including on failures.
 *
 * Exit codes: 0 all three calls answered as expected; 1 a check failed;
 * 2 configuration is missing.
 */

const email = process.env.MUNDA_SMOKE_EMAIL?.trim()
const password = process.env.MUNDA_SMOKE_PASSWORD
const apiKey =
  process.env.FIREBASE_WEB_API_KEY?.trim() ??
  process.env.VITE_FIREBASE_API_KEY?.trim() ??
  // The web app's own public key, kept in one place — src/lib/firebase.ts.
  readFileSync(new URL('../src/lib/firebase.ts', import.meta.url), 'utf8')
    .match(/apiKey:\s*'([^']+)'/)?.[1]

if (!email || !password || !apiKey) {
  console.error('Missing configuration. Check MUNDA_SMOKE_EMAIL, MUNDA_SMOKE_PASSWORD, and the Firebase web API key.')
  process.exit(2)
}

const proxy = URL.parse(process.env.NAPSTER_PROXY_URL ?? 'https://munda-napster.chungu424.workers.dev')
const loopback = proxy?.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(proxy.hostname)
if (!proxy || (!loopback && proxy.protocol !== 'https:') || proxy.username || proxy.password || /[?#]/.test(proxy.href)) {
  console.error('Set NAPSTER_PROXY_URL to an HTTPS or loopback HTTP URL without credentials, a query, or a fragment.')
  process.exit(2)
}
const proxyBase = proxy.href.replace(/\/+$/, '')

let failures = 0
const pass = (label: string, detail: string) => console.log(`ok   ${label} — ${detail}`)
const fail = (label: string, detail: string) => {
  failures += 1
  console.error(`FAIL ${label} — ${detail}`)
}

async function requestJson(label: string, url: string | URL, init: RequestInit): Promise<Record<string, unknown> | null> {
  const signal = AbortSignal.timeout(20_000)
  let response: Response
  try {
    response = await fetch(url, { ...init, redirect: 'error', signal })
  } catch {
    fail(label, signal.aborted ? 'request timed out' : 'network or redirect error')
    return null
  }
  if (!response.ok) {
    fail(label, `HTTP ${response.status}`)
    return null
  }

  const body: unknown = await response.json().catch(() => null)
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    fail(label, signal.aborted ? 'response timed out' : 'expected a JSON object')
    return null
  }
  return body as Record<string, unknown>
}

const present = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0
const signInUrl = new URL('https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword')
signInUrl.searchParams.set('key', apiKey)
const identity = await requestJson('sign-in', signInUrl, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ email, password, returnSecureToken: true }),
})
if (!present(identity?.idToken)) {
  if (identity) fail('sign-in', 'expected a Firebase ID token')
  process.exit(1)
}
pass('sign-in', 'Firebase accepted the test account')

const headers = { authorization: `Bearer ${identity.idToken}` }
const status = await requestJson('status', `${proxyBase}/api/assistant/status`, { headers })
if (status) {
  const channels = status.channels as { chat?: boolean; video?: boolean } | undefined
  const chatConfigured = (channels?.chat ?? status.configured) === true
  const detail = `chat ${chatConfigured ? 'configured' : 'missing'}, video ${channels?.video === true ? 'configured' : 'missing'}`
  if (chatConfigured) pass('status', detail)
  else fail('status', detail)
}

const chat = await requestJson('chat session', `${proxyBase}/api/assistant/connection`, { method: 'POST', headers })
if (chat) {
  const socket = typeof chat.url === 'string' ? URL.parse(chat.url) : null
  if (socket?.protocol === 'wss:') pass('chat session', 'secure socket URL received')
  else fail('chat session', 'expected a secure socket URL')
}

const video = await requestJson('video session', `${proxyBase}/api/assistant/video`, { method: 'POST', headers })
if (video) {
  if (present(video.token) && present(video.connectionId)) pass('video session', 'connection details received')
  else fail('video session', 'expected a session token and connection ID')
}

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`)
  process.exitCode = 1
} else {
  console.log('\nAll checks passed')
}
