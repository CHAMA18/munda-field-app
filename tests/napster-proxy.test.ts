import { Database } from 'bun:sqlite'
import { afterAll, afterEach, describe, expect, test } from 'bun:test'
import { forwardDistrict } from '../netlify/functions/api'
import { d1Adapter } from './roster'
import { createDistrictWorker } from '../worker/index'
import { DISTRICT_WORKER_PREFIX } from '../src/lib/api'
import { lookupAccount, setAccountActive } from '../src/server/rosterStore'
import { createApp } from '../src/server/app'
import { DISTRICT_CLINIC_CHAT_PATH, districtVideoPath } from '../src/server/napster'
import { createNapsterProxy, type NapsterProxyEnv } from '../worker/napster-proxy'

const roster = {
  'worker@example.test': {
    role: 'worker', workerId: 'proxy-worker', clinicId: 'proxy-clinic',
    clinicName: 'Proxy Clinic', district: 'Proxy District', name: 'Proxy Worker',
  },
  'desk@example.test': { role: 'clinic', clinicId: 'proxy-clinic', clinicName: 'Proxy Clinic', name: 'Desk' },
  'admin@example.test': { role: 'admin', name: 'Admin', clinicIds: ['proxy-clinic'] },
}

const rosterDb = new Database(':memory:')
afterAll(() => rosterDb.close())

const baseEnv: NapsterProxyEnv = {
  DB: d1Adapter(rosterDb),
  MUNDA_ROSTER: JSON.stringify(roster),
  NAPSTER_API_KEY: 'test-key',
  NAPSTER_AGENT_ID: 'agent-chat',
  NAPSTER_FIELD_AGENT_ID: 'agent-field',
  NAPSTER_VIDEO_AGENT_ID: 'agent-video',
}

/**
 * Tokens carry their own sign-in time (`worker@1700000000`) so a test can place
 * a session before or after a revocation cutoff.
 */
const verify = async (token: string) => {
  const [who, at] = token.split('@')
  const email = `${who}@example.test`
  if (!['worker', 'desk', 'admin', 'outsider'].includes(who)) return null
  return {
    uid: `uid-${who}`,
    email,
    emailVerified: true,
    authTime: at ? Number(at) : Math.floor(Date.now() / 1000),
  }
}

const proxy = createNapsterProxy(verify)

const call = (path: string, init: RequestInit = {}, env: NapsterProxyEnv = baseEnv) =>
  proxy.request(path, init, env)

const as = (token: string): RequestInit => ({ headers: { authorization: `Bearer ${token}` } })
const status = (token?: string, env: NapsterProxyEnv = baseEnv) =>
  call('/api/assistant/status', token ? as(token) : {}, env)
const post = (path: string, token?: string, env: NapsterProxyEnv = baseEnv) =>
  call(path, { method: 'POST', ...(token ? as(token) : {}) }, env)

describe('authentication', () => {
  test('401 without a token on every session route', async () => {
    for (const path of [
      '/api/assistant/status',
      '/api/assistant/connection',
      '/api/assistant/video',
      '/api/admin/assistant/status',
      '/api/admin/assistant/video',
      '/api/clinic/assistant/status',
      '/api/clinic/assistant/connection',
      '/api/clinic/assistant/video',
      DISTRICT_CLINIC_CHAT_PATH,
    ]) {
      const response = await call(path, path.endsWith('status') ? {} : { method: 'POST' })
      expect(response.status).toBe(401)
      expect(await response.json()).toMatchObject({ error: expect.stringContaining('Sign in') })
    }
  })

  test('401 when the token does not verify', async () => {
    const response = await post('/api/assistant/video', 'forged-token')
    expect(response.status).toBe(401)
    expect(await response.json()).toMatchObject({ error: expect.stringContaining('Session expired') })
  })
})

describe('roster access', () => {
  test('403 when no roster is configured', async () => {
    const locked: NapsterProxyEnv = { ...baseEnv, MUNDA_ROSTER: undefined }
    for (const path of ['/api/assistant/status', '/api/assistant/connection', '/api/assistant/video']) {
      const response = path.endsWith('status')
        ? await status('worker', locked)
        : await post(path, 'worker', locked)
      expect(response.status).toBe(403)
      expect(await response.json()).toMatchObject({ error: expect.stringContaining('district roster') })
    }
  })

  test('403 for an email that is not on the roster', async () => {
    const response = await status('outsider')
    expect(response.status).toBe(403)
    expect(await response.json()).toMatchObject({ error: expect.stringContaining('not on the district roster') })
  })

  test('403 for clinic staff on field assistant routes', async () => {
    const response = await status('desk')
    expect(response.status).toBe(403)
    expect(await response.json()).toMatchObject({ error: expect.stringContaining('field workers and district administrators') })
    expect((await post('/api/assistant/video', 'desk')).status).toBe(403)
  })

  test('an active worker sees both channels', async () => {
    const response = await status('worker')
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ configured: true, channels: { chat: true, video: true } })
  })
})

describe('account state', () => {
  test('a switched-off account is refused on chat and video', async () => {
    const db = new Database(':memory:')
    const env: NapsterProxyEnv = { ...baseEnv, DB: d1Adapter(db) }
    try {
      const admin = await lookupAccount(env, 'admin@example.test')
      if (!admin || admin.role !== 'admin') throw new Error('roster is missing its administrator')
      expect((await setAccountActive(env, admin, 'proxy-clinic', 'worker@example.test', false)).ok).toBe(true)

      const stopped = await status('worker', env)
      expect(stopped.status).toBe(403)
      expect(await stopped.json()).toMatchObject({ error: expect.stringContaining('switched off') })

      expect((await post('/api/assistant/connection', 'worker', env)).status).toBe(403)
      expect((await post('/api/assistant/video', 'worker', env)).status).toBe(403)
      expect((await post('/api/admin/assistant/video', 'worker', env)).status).toBe(403)
    } finally {
      db.close()
    }
  })

  test('a session from before the revocation cutoff is refused after reactivation', async () => {
    const db = new Database(':memory:')
    const env: NapsterProxyEnv = { ...baseEnv, DB: d1Adapter(db) }
    const before = Math.floor(Date.now() / 1000) - 3600
    const after = Math.floor(Date.now() / 1000) + 60
    try {
      const admin = await lookupAccount(env, 'admin@example.test')
      if (!admin || admin.role !== 'admin') throw new Error('roster is missing its administrator')

      expect((await setAccountActive(env, admin, 'proxy-clinic', 'worker@example.test', false)).ok).toBe(true)
      expect((await setAccountActive(env, admin, 'proxy-clinic', 'worker@example.test', true)).ok).toBe(true)

      const stale = await status(`worker@${before}`, env)
      expect(stale.status).toBe(403)
      expect(await stale.json()).toMatchObject({ error: expect.stringContaining('fresh sign-in') })
      expect((await status(`worker@${after}`, env)).status).toBe(200)
    } finally {
      db.close()
    }
  })
})

describe('Napster configuration', () => {
  test('503 when the Napster key is missing, while status stays honest', async () => {
    const noKey: NapsterProxyEnv = { ...baseEnv, NAPSTER_API_KEY: undefined }

    const chat = await post('/api/assistant/connection', 'worker', noKey)
    expect(chat.status).toBe(503)
    expect(await chat.json()).toMatchObject({ error: expect.stringContaining('not configured') })

    const video = await post('/api/assistant/video', 'worker', noKey)
    expect(video.status).toBe(503)
    expect(await video.json()).toMatchObject({ error: expect.stringContaining('not configured') })

    const state = await status('worker', noKey)
    expect(state.status).toBe(200)
    expect(await state.json()).toEqual({ configured: false, channels: { chat: false, video: false } })
  })

  test('503 when the agent id is missing even with a key', async () => {
    const noAgent: NapsterProxyEnv = {
      ...baseEnv,
      NAPSTER_AGENT_ID: undefined,
      NAPSTER_FIELD_AGENT_ID: undefined,
      NAPSTER_VIDEO_AGENT_ID: undefined,
    }
    expect((await post('/api/assistant/video', 'worker', noAgent)).status).toBe(503)
  })

  test('video and clinic chat require a district database even for a configured account', async () => {
    const unbound: NapsterProxyEnv = { ...baseEnv, DB: undefined }
    expect(await (await status('worker', unbound)).json()).toMatchObject({ channels: { chat: true, video: false } })
    expect((await post('/api/assistant/video', 'worker', unbound)).status).toBe(503)
    for (const role of ['worker', 'admin'] as const) {
      const path = districtVideoPath(role)
      expect((await call(path, as(role), unbound)).status).toBe(503)
      expect((await post(path, role, unbound)).status).toBe(503)
    }
    expect((await call('/api/clinic/assistant/status', as('desk'), unbound)).status).toBe(503)
    expect((await post('/api/clinic/assistant/connection', 'desk', unbound)).status).toBe(503)
    expect((await post(DISTRICT_CLINIC_CHAT_PATH, 'desk', unbound)).status).toBe(503)
  })
})

describe('CORS', () => {
  const preflight = (origin: string) =>
    call('/api/assistant/video', {
      method: 'OPTIONS',
      headers: { origin, 'access-control-request-method': 'POST' },
    })

  test('preflight from an allowed origin is answered with the origin echoed', async () => {
    for (const origin of ['capacitor://localhost', 'https://localhost', 'http://localhost:5184']) {
      const response = await preflight(origin)
      expect(response.status).toBe(204)
      expect(response.headers.get('access-control-allow-origin')).toBe(origin)
      expect(response.headers.get('access-control-allow-methods')).toContain('POST')
      expect(response.headers.get('access-control-allow-headers')).toContain('authorization')
      expect(response.headers.get('vary')).toBe('origin')
    }
  })

  test('preflight from an unlisted origin is refused without an allow-origin header', async () => {
    const response = await preflight('https://evil.example')
    expect(response.status).toBe(403)
    expect(response.headers.get('access-control-allow-origin')).toBeNull()
  })

  test('an origin listed in MUNDA_APP_ORIGINS is allowed', async () => {
    const env: NapsterProxyEnv = { ...baseEnv, MUNDA_APP_ORIGINS: 'https://munda.example, https://admin.example' }
    const response = await call('/api/assistant/video', {
      method: 'OPTIONS',
      headers: { origin: 'https://admin.example', 'access-control-request-method': 'POST' },
    }, env)
    expect(response.status).toBe(204)
    expect(response.headers.get('access-control-allow-origin')).toBe('https://admin.example')
  })

  test('an ordinary response carries the allow-origin header for an allowed caller', async () => {
    const response = await call('/health', { headers: { origin: 'capacitor://localhost' } })
    expect(response.status).toBe(200)
    expect(response.headers.get('access-control-allow-origin')).toBe('capacitor://localhost')
    expect(response.headers.get('vary')).toBe('origin')
  })

  test('same-origin requests need no CORS headers', async () => {
    const response = await call('/health')
    expect(response.status).toBe(200)
    expect(response.headers.get('access-control-allow-origin')).toBeNull()
  })
})

describe('session creation', () => {
  const realFetch = globalThis.fetch
  afterEach(() => {
    globalThis.fetch = realFetch
  })

  const stub = (handler: (url: string, init?: RequestInit) => Response | Promise<Response>) => {
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) =>
      Promise.resolve(handler(String(input), init))) as typeof fetch
  }

  const districtWorker = createDistrictWorker(verify)
  const tokenFor = (payload: unknown) => btoa(JSON.stringify(payload))
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

  test('a chat session is decoded into a wss URL', async () => {
    stub(() => json({ token: tokenFor({ url: 'https://voice.napster.ai/ws/abc?token=xyz' }) }))
    const response = await post('/api/assistant/connection', 'worker')
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      channel: 'chat',
      url: 'wss://voice.napster.ai/ws/abc?token=xyz',
    })
  })

  test('a video session returns the token and connection id', async () => {
    stub(() => json({ token: 'video-token', connection: { id: 'conn-1' } }))
    const response = await post('/api/assistant/video', 'worker')
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ channel: 'video', token: 'video-token', connectionId: 'conn-1' })
  })

  test('the clinic assistant uses its own role check for chat and district video', async () => {
    const env = { ...baseEnv, NAPSTER_CLINIC_AGENT_ID: 'clinic-chat-agent' }
    const proxyOrigin = 'https://clinic-proxy.example.test'
    const netlify = forwardDistrict(proxyOrigin)
    const path = '/api/clinic/assistant'
    const request = (channel: string, token: string, method = 'POST') =>
      netlify(new Request(`https://munda.example.test${path}/${channel}`, { method, ...as(token) }))
    const sessions: string[] = []
    stub((url, init) => {
      const { origin, pathname } = new URL(url)
      if (origin === proxyOrigin) {
        expect(pathname).toStartWith(`${DISTRICT_WORKER_PREFIX}${path}/`)
        expect(init?.redirect).toBe('error')
        return districtWorker.fetch(new Request(url, init), env)
      }
      sessions.push(url)
      return url.endsWith('/clinic-chat-agent/connections')
        ? json({ token: tokenFor({ url: 'wss://voice.napster.ai/ws/clinic?token=xyz' }) })
        : json({ token: 'clinic-video-token', connection: { id: 'clinic-video-id' } })
    })

    expect((await request('status', 'worker', 'GET')).status).toBe(403)
    expect((await request('connection', 'worker')).status).toBe(403)
    expect((await request('video', 'admin')).status).toBe(403)
    expect((await post(`${path}/connection`, 'admin', env)).status).toBe(403)
    expect(sessions).toHaveLength(0)

    const status = await request('status', 'desk', 'GET')
    expect(await status.json()).toEqual({ configured: true, channels: { chat: true, video: true } })
    const chat = await request('connection', 'desk')
    expect(await chat.json()).toMatchObject({ url: 'wss://voice.napster.ai/ws/clinic?token=xyz' })
    const video = await request('video', 'desk')
    expect(await video.json()).toMatchObject({ token: 'clinic-video-token', connectionId: 'clinic-video-id' })
    expect(sessions).toEqual([
      'https://napster-api.napster.com/public/agents/clinic-chat-agent/connections',
      'https://napster-api.napster.com/public/agents/agent-video/connections',
    ])
  })

  test('hosted clinic chat and video reject suspended accounts and stale sign-ins', async () => {
    const db = new Database(':memory:')
    const env = { ...baseEnv, DB: d1Adapter(db), NAPSTER_CLINIC_AGENT_ID: 'clinic-chat-agent' }
    const proxyOrigin = 'https://clinic-proxy.example.test'
    const netlify = forwardDistrict(proxyOrigin)
    const request = (channel: 'status' | 'connection' | 'video', token: string) => netlify(new Request(
      `https://munda.example.test/api/clinic/assistant/${channel}`,
      { method: channel === 'status' ? 'GET' : 'POST', ...as(token) },
    ))
    const stale = `desk@${Math.floor(Date.now() / 1000) - 60}`
    let sessions = 0
    stub((url, init) => {
      if (new URL(url).origin === proxyOrigin) return districtWorker.fetch(new Request(url, init), env)
      sessions++
      return json({ token: tokenFor({ url: 'wss://voice.napster.ai/ws/clinic?token=xyz' }), connection: { id: 'clinic-video-id' } })
    })

    try {
      const admin = await lookupAccount(env, 'admin@example.test')
      if (!admin || admin.role !== 'admin') throw new Error('Missing administrator fixture')
      expect((await request('status', stale)).status).toBe(200)
      expect((await setAccountActive(env, admin, 'proxy-clinic', 'desk@example.test', false)).ok).toBe(true)
      const fresh = `desk@${Math.floor(Date.now() / 1000) + 60}`
      for (const channel of ['status', 'connection', 'video'] as const) {
        const suspended = await request(channel, fresh)
        expect(suspended.status).toBe(403)
        expect(await suspended.json()).toMatchObject({ error: expect.stringContaining('switched off') })
      }

      expect((await setAccountActive(env, admin, 'proxy-clinic', 'desk@example.test', true)).ok).toBe(true)
      for (const channel of ['connection', 'video'] as const) {
        const revoked = await request(channel, stale)
        expect(revoked.status).toBe(403)
        expect(await revoked.json()).toMatchObject({ error: expect.stringContaining('fresh sign-in') })
      }
      expect(sessions).toBe(0)
      expect((await request('connection', fresh)).status).toBe(200)
      expect((await request('video', fresh)).status).toBe(200)
      expect(sessions).toBe(2)
    } finally {
      db.close()
    }
  })

  test('hosted clinic chat and video spend the same D1 daily allowance', async () => {
    const db = new Database(':memory:')
    const env = { ...baseEnv, DB: d1Adapter(db), NAPSTER_CLINIC_AGENT_ID: 'clinic-chat-agent', NAPSTER_DAILY_SESSIONS: '2' }
    const proxyOrigin = 'https://clinic-proxy.example.test'
    const netlify = forwardDistrict(proxyOrigin)
    const request = (channel: 'connection' | 'video') => netlify(new Request(
      `https://munda.example.test/api/clinic/assistant/${channel}`,
      { method: 'POST', ...as('desk@1700000000') },
    ))
    const upstreamChannels: string[] = []
    stub((url, init) => {
      if (new URL(url).origin === proxyOrigin) return districtWorker.fetch(new Request(url, init), env)
      upstreamChannels.push(JSON.parse(String(init?.body)).channelType)
      return json({ token: tokenFor({ url: 'wss://voice.napster.ai/ws/clinic?token=xyz' }), connection: { id: 'clinic-video-id' } })
    })

    try {
      expect((await request('connection')).status).toBe(200)
      expect((await request('video')).status).toBe(200)
      for (const channel of ['connection', 'video'] as const) {
        const refused = await request(channel)
        expect(refused.status).toBe(429)
        expect(await refused.json()).toMatchObject({ error: expect.stringContaining('2 of 2') })
      }
      expect(upstreamChannels).toEqual(['websocket', 'webrtc'])
    } finally {
      db.close()
    }
  })

  test('video uses the pinned video agent, or the role agent when none is pinned', async () => {
    const district = createApp(verify)
    const authenticated = (who: string) => ({ authorization: `Bearer ${who}` })
    const fieldStatus = await district.request('/api/assistant/status', { headers: authenticated('worker') }, baseEnv)
    expect(await fieldStatus.json()).toEqual({ configured: true, channels: { chat: true, video: true } })
    const adminStatus = await district.request('/api/admin/assistant/status', { headers: authenticated('admin') }, {
      ...baseEnv, NAPSTER_VIDEO_AGENT_ID: undefined,
    })
    expect(await adminStatus.json()).toEqual({ configured: true, channels: { chat: true, video: true } })

    stub((url, init) => {
      expect(url).toEndWith('/agent-video/connections')
      expect(JSON.parse(String(init?.body))).toMatchObject({ channelType: 'webrtc' })
      return json({ token: 'video-token', connection: { id: 'conn-1' } })
    })
    for (const [prefix, who, wrongRole] of [['/api/assistant', 'worker', 'admin'], ['/api/admin/assistant', 'admin', 'worker']]) {
      const endpoint = `${prefix}/video`
      expect((await district.request(endpoint, { method: 'POST' }, baseEnv)).status).toBe(401)
      expect((await district.request(endpoint, { method: 'POST', headers: authenticated(wrongRole) }, baseEnv)).status).toBe(403)
      const response = await district.request(endpoint, { method: 'POST', headers: authenticated(who) }, baseEnv)
      expect(response.status).toBe(200)
      expect(response.headers.get('cache-control')).toBe('no-store')
      expect(await response.json()).toEqual({ token: 'video-token', connectionId: 'conn-1' })
    }
  })

  test('Netlify video follows district D1 revocation, including after reactivation', async () => {
    const db = new Database(':memory:')
    const districtEnv = { ...baseEnv, DB: d1Adapter(db), NAPSTER_FIELD_AGENT_ID: 'field-chat-agent' }
    const proxyOrigin = 'https://district-proxy.example.test'
    const netlify = forwardDistrict(proxyOrigin)
    const before = Math.floor(Date.now() / 1000) - 60
    const after = Math.floor(Date.now() / 1000) + 60
    const staleToken = `worker@${before}`
    const freshToken = `worker@${after}`
    const workerVideo = '/api/assistant/video'
    const netlifyVideo = '/.netlify/functions/api/assistant/video'
    const request = (path: string, token: string, method = 'POST') =>
      netlify(new Request(`https://munda.example.test${path}`, { method, ...as(token) }))
    let sessions = 0
    stub((url, init) => {
      if (new URL(url).origin === proxyOrigin) {
        expect(init?.redirect).toBe('error')
        const headers = new Headers(init?.headers)
        expect(headers.get('origin')).toBeNull()
        expect(headers.get('authorization')).toMatch(/^Bearer /)
        return districtWorker.fetch(new Request(url, init), districtEnv)
      }
      expect(url).toBe('https://napster-api.napster.com/public/agents/agent-video/connections')
      expect(JSON.parse(String(init?.body))).toMatchObject({ channelType: 'webrtc' })
      sessions++
      return json({ token: 'video-token', connection: { id: 'conn-1' } })
    })

    try {
      const admin = await lookupAccount(districtEnv, 'admin@example.test')
      if (!admin || admin.role !== 'admin') throw new Error('Missing administrator fixture')

      const initial = await request('/api/assistant/status', staleToken, 'GET')
      expect(await initial.json()).toMatchObject({ channels: { chat: true, video: true } })
      expect((await request('/api/admin/assistant/video', freshToken)).status).toBe(403)

      expect((await setAccountActive(districtEnv, admin, 'proxy-clinic', 'worker@example.test', false)).ok).toBe(true)
      const switchedOff = await request(workerVideo, freshToken)
      expect(switchedOff.status).toBe(403)
      expect(switchedOff.headers.get('cache-control')).toBe('no-store')
      expect(await switchedOff.json()).toEqual({ error: expect.stringContaining('switched off') })
      const status = await request('/api/assistant/status', freshToken, 'GET')
      expect(status.status).toBe(403)

      expect((await setAccountActive(districtEnv, admin, 'proxy-clinic', 'worker@example.test', true)).ok).toBe(true)
      const revoked = await request(netlifyVideo, staleToken)
      expect(revoked.status).toBe(403)
      expect(await revoked.json()).toEqual({ error: expect.stringContaining('fresh sign-in') })
      expect(sessions).toBe(0)

      const fresh = await request(netlifyVideo, freshToken)
      expect(fresh.status).toBe(200)
      expect(await fresh.json()).toMatchObject({ token: 'video-token' })
      const adminSession = await request('/api/admin/assistant/video', 'admin')
      expect(adminSession.status).toBe(200)
      expect(await adminSession.json()).toMatchObject({ token: 'video-token' })
      expect(sessions).toBe(2)
    } finally {
      db.close()
    }
  })

  test('Netlify hides video and cannot mint through an older Worker in either workspace', async () => {
    const proxyOrigin = 'https://legacy-proxy.example.test'
    const netlify = forwardDistrict(proxyOrigin)
    const outbound: string[] = []
    let legacyMints = 0
    stub((url, init) => {
      const { origin, pathname } = new URL(url)
      outbound.push(`${init?.method} ${origin}${pathname}`)
      if (['/api/assistant/status', '/api/admin/assistant/status'].includes(pathname)) {
        return json({ configured: true, channels: { chat: true, video: true } })
      }
      if (['/api/assistant/video', '/api/admin/assistant/video'].includes(pathname)) {
        legacyMints++
        return json({ channel: 'video', token: 'legacy-token', connectionId: 'legacy-connection' })
      }
      return json({ error: 'Route not found' }, 404)
    })

    for (const [role, path] of [
      ['worker', '/api/assistant'],
      ['admin', '/.netlify/functions/api/admin/assistant'],
    ]) {
      const url = `https://munda.example.test${path}`
      const status = await netlify(new Request(`${url}/status`, as(role)))
      expect(status.status).toBe(503)
      expect((await status.json()).channels?.video).toBeUndefined()
      const session = await netlify(new Request(`${url}/video`, { method: 'POST', ...as(role) }))
      expect(session.status).toBe(503)
      expect((await session.json()).token).toBeUndefined()
    }

    expect(legacyMints).toBe(0)
    expect(outbound).toEqual([
      `GET ${proxyOrigin}${DISTRICT_WORKER_PREFIX}/api/assistant/status`,
      `POST ${proxyOrigin}${DISTRICT_WORKER_PREFIX}/api/assistant/video`,
      `GET ${proxyOrigin}${DISTRICT_WORKER_PREFIX}/api/admin/assistant/status`,
      `POST ${proxyOrigin}${DISTRICT_WORKER_PREFIX}/api/admin/assistant/video`,
    ])
  })

  test('Netlify does not create a local video session when district access is unavailable', async () => {
    const proxyOrigin = 'https://district-proxy.example.test'
    const netlify = forwardDistrict(proxyOrigin)
    const outbound: string[] = []
    stub((url) => {
      outbound.push(url)
      throw new TypeError('network error')
    })
    const response = await netlify(new Request('https://munda.example.test/api/assistant/video', {
      method: 'POST', ...as('worker'),
    }))
    expect(response.status).toBe(503)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(outbound).toEqual([`${proxyOrigin}${DISTRICT_WORKER_PREFIX}/api/assistant/video`])
  })

  test('both channels go through one request shape', async () => {
    const bodies: unknown[] = []
    const headers: unknown[] = []
    stub((_url, init) => {
      bodies.push(JSON.parse(String(init?.body)))
      headers.push(init?.headers)
      return json(
        bodies.length === 1
          ? { token: tokenFor({ url: 'wss://voice.napster.ai/ws/abc?token=xyz' }) }
          : { token: 'video-token', connection: { id: 'conn-1' } },
      )
    })

    expect((await post('/api/assistant/connection', 'worker')).status).toBe(200)
    expect((await post('/api/assistant/video', 'worker')).status).toBe(200)

    expect(bodies).toMatchObject([
      { channelType: 'websocket', modality: 'text' },
      { channelType: 'webrtc' },
    ])
    // Both channels carry the same product brief, the same memory key and an
    // opening tuned to the role — that is what makes the agent useful at once.
    for (const body of bodies as Record<string, unknown>[]) {
      expect(body.externalClientId).toMatch(/^[A-Za-z0-9_-]{1,32}$/)
      expect(body.externalClientProfile).toMatchObject({ product: 'Munda', role: 'Field worker' })
      expect(body.tags).toMatchObject({ app: 'munda', role: 'worker' })
      expect(String(body.initialSpeech)).toContain('Munda help')
      expect(JSON.stringify(body)).not.toContain('worker@example.test')
    }
    expect(headers).toEqual([
      { 'X-Api-Key': 'test-key', 'content-type': 'application/json' },
      { 'X-Api-Key': 'test-key', 'content-type': 'application/json' },
    ])
  })

  test('a refused key is reported as configuration and never echoed', async () => {
    stub(() => json({ error: `invalid api key ${'test-key'}` }, 403))
    const response = await post('/api/assistant/video', 'worker')
    const body = await response.json() as { error: string }

    expect(response.status).toBe(502)
    expect(body.error).toBe('Napster refused the district key. Check the key and agent settings.')
    expect(JSON.stringify(body)).not.toContain('test-key')
    expect(JSON.stringify(body)).not.toContain('invalid api key')
  })

  test('an upstream redirect is refused without following its location', async () => {
    let calls = 0
    stub((_url, init) => {
      calls++
      expect(init?.redirect).toBe('manual')
      return Response.redirect('https://other.example.test', 307)
    })
    const response = await post('/api/assistant/video', 'worker')
    expect(response.status).toBe(502)
    expect(calls).toBe(1)
  })

  test('a missing agent is distinct from a refused key', async () => {
    stub(() => json({ error: 'agent not found' }, 404))
    const response = await post('/api/assistant/connection', 'worker')
    expect(response.status).toBe(502)
    expect(await response.json()).toEqual({ error: 'That Napster agent was not found.' })
  })

  test('a timeout is reported as 504, not as a bad agent', async () => {
    stub(() => {
      throw new DOMException('The operation timed out.', 'TimeoutError')
    })
    const response = await post('/api/assistant/video', 'worker')
    expect(response.status).toBe(504)
    expect(await response.json()).toEqual({ error: 'Napster did not respond in time. Try again.' })
  })

  test('an unreachable Napster is a 502, and rate limiting stays a 429', async () => {
    stub(() => {
      throw new TypeError('fetch failed')
    })
    expect((await post('/api/assistant/video', 'worker')).status).toBe(502)

    stub(() => json({ error: 'slow down' }, 429))
    expect((await post('/api/assistant/video', 'worker')).status).toBe(429)
  })

  test('an incomplete upstream session is a 502, not a crash', async () => {
    stub(() => json({ token: '' }))
    expect((await post('/api/assistant/video', 'worker')).status).toBe(502)

    stub(() => json({ token: 'video-token' }))
    expect((await post('/api/assistant/video', 'worker')).status).toBe(502)

    stub(() => new Response('not json', { status: 200 }))
    expect((await post('/api/assistant/video', 'worker')).status).toBe(502)
  })

  test('an insecure chat URL is refused', async () => {
    stub(() => json({ token: tokenFor({ url: 'http://voice.napster.ai/ws/abc?token=xyz' }) }))
    expect((await post('/api/assistant/connection', 'worker')).status).toBe(502)
  })

  test('the daily allowance is durable, shared by both channels and per account', async () => {
    const db = new Database(':memory:')
    const env: NapsterProxyEnv = { ...baseEnv, DB: d1Adapter(db), NAPSTER_DAILY_SESSIONS: '2' }
    stub(() => json({ token: tokenFor({ url: 'wss://voice.napster.ai/ws/abc?token=xyz' }) }))
    try {
      expect((await post('/api/assistant/connection', 'worker', env)).status).toBe(200)
      expect((await post('/api/assistant/connection', 'worker', env)).status).toBe(200)

      const refused = await post('/api/assistant/connection', 'worker', env)
      expect(refused.status).toBe(429)
      expect(await refused.json()).toMatchObject({ error: expect.stringContaining('used up') })
      // Video draws on the same allowance, and another account keeps its own.
      expect((await post('/api/assistant/video', 'worker', env)).status).toBe(429)
      expect((await post('/api/assistant/connection', 'admin', env)).status).toBe(200)
    } finally {
      db.close()
    }
  })

  test('a session that never opened gives its allowance back', async () => {
    const db = new Database(':memory:')
    const env: NapsterProxyEnv = { ...baseEnv, DB: d1Adapter(db), NAPSTER_DAILY_SESSIONS: '1' }
    try {
      stub(() => {
        throw new TypeError('fetch failed')
      })
      expect((await post('/api/assistant/connection', 'worker', env)).status).toBe(502)

      stub(() => json({ token: tokenFor({ url: 'wss://voice.napster.ai/ws/abc?token=xyz' }) }))
      expect((await post('/api/assistant/connection', 'worker', env)).status).toBe(200)
      expect((await post('/api/assistant/connection', 'worker', env)).status).toBe(429)
    } finally {
      db.close()
    }
  })

  test('the district panel reports the sessions each account used today', async () => {
    const db = new Database(':memory:')
    const district = createApp(verify)
    const env = { ...baseEnv, DB: d1Adapter(db), NAPSTER_DAILY_SESSIONS: '5' }
    stub(() => json({ token: tokenFor({ url: 'wss://voice.napster.ai/ws/abc?token=xyz' }) }))
    try {
      const opened = await district.request('/api/admin/assistant/connection', { method: 'POST', ...as('admin') }, env)
      expect(opened.status).toBe(200)

      const response = await district.request('/api/admin/assistant/sessions', as('admin'), env)
      expect(response.status).toBe(200)
      expect(response.headers.get('cache-control')).toBe('no-store')
      const body = await response.json() as {
        limit: number; total: number; accounts: { email: string; name: string; role: string; used: number }[]
      }
      expect(body.limit).toBe(5)
      expect(body.total).toBe(1)
      expect(body.accounts).toHaveLength(1)
      expect(body.accounts[0]).toMatchObject({ email: 'admin@example.test', name: 'Admin', role: 'admin', used: 1 })
    } finally {
      db.close()
    }
  })
})
