import { Hono, type Context } from 'hono'
import { ASSISTANT_PATHS } from '../src/lib/assistant'
import type { SignInRole } from '../src/lib/credentials'
import { hasVerifiedEmail, verifyFirebaseToken, type IdentityVerifier } from '../src/server/auth'
import {
  isAccountCurrent,
  lookupAccount,
  type DistrictAccount,
  type RosterEnv,
} from '../src/server/rosterStore'
import { assistantSession } from '../src/lib/assistantProfile'
import { DISTRICT_CLINIC_CHAT_PATH, districtVideoPath, napsterChatAgent, NapsterError, startNapsterSession } from '../src/server/napster'

/**
 * A standalone Napster proxy: it holds the project key and exchanges a signed-in
 * district account for a short-lived session.
 *
 * Two channels come out of the same Omniagent:
 *   chat  — WebSocket, modality "text"
 *   video — WebRTC, rendered by the Napster Web SDK
 *
 * The browser never sees the key. Access is decided by the same account state
 * the district API uses: the roster, the stored access overrides, the account's
 * active flag and its revocation cutoff, so switching a worker off here is the
 * same act as switching them off in the admin panel. With no roster set, every
 * request is refused.
 */

export interface NapsterProxyEnv extends RosterEnv {
  NAPSTER_API_KEY?: string
  NAPSTER_AGENT_ID?: string
  NAPSTER_FIELD_AGENT_ID?: string
  NAPSTER_CLINIC_AGENT_ID?: string
  NAPSTER_VIDEO_AGENT_ID?: string
  /** Sessions per account per day; unset means the district default. */
  NAPSTER_DAILY_SESSIONS?: string
  /** Extra allowed browser origins, comma separated. */
  MUNDA_APP_ORIGINS?: string
  /** Implicit tool ids the chat channel may call; unset means none. */
  NAPSTER_ASSISTANT_TOOLS?: string
}

const LOCAL_ORIGINS = [
  'https://localhost',
  'capacitor://localhost',
  'http://localhost:5180',
  'http://localhost:5184',
]

type Result =
  | { account: DistrictAccount; uid: string }
  | { error: string; status: 401 | 403 | 503 }
const roleLabels: Record<SignInRole, string> = { worker: 'Field worker', clinic: 'Clinic staff', admin: 'District administrator' }

/** `null` means no Origin header (same-origin); `''` means the origin is refused. */
function allowedOrigin(request: Request, env: NapsterProxyEnv): string | null {
  const origin = request.headers.get('origin')
  if (!origin) return null
  const configured = (env.MUNDA_APP_ORIGINS ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean)
  return [...configured, ...LOCAL_ORIGINS].includes(origin) ? origin : ''
}

/** The agent behind each channel; video falls back to the chat agent. */
function sessionAgents(env: NapsterProxyEnv, account: DistrictAccount) {
  const chat = napsterChatAgent(env, account.role) ||
    (account.role === 'worker' ? env.NAPSTER_AGENT_ID?.trim() : undefined)
  return { chat, video: env.NAPSTER_VIDEO_AGENT_ID?.trim() || chat }
}

/** Reports a session failure without echoing anything the key touched. */
function sessionFailure(c: Context<{ Bindings: NapsterProxyEnv }>, error: unknown) {
  if (error instanceof NapsterError) return c.json({ error: error.message }, error.status)
  return c.json({ error: 'Napster could not start this session. Try again.' }, 502)
}

async function districtAccount(
  request: Request,
  env: NapsterProxyEnv,
  verify: IdentityVerifier,
  role?: SignInRole,
  requireDatabase = false,
): Promise<Result> {
  const header = request.headers.get('authorization') ?? ''
  const token = header.startsWith('Bearer ') ? header.slice('Bearer '.length).trim() : ''
  if (!token) return { error: 'Sign in to use the assistant.', status: 401 }
  const identity = await verify(token)
  if (!identity) return { error: 'Session expired — sign in again.', status: 401 }
  if (!hasVerifiedEmail(identity)) {
    return { error: 'Confirm your email address before using the assistant.', status: 403 }
  }
  if ((requireDatabase || role === 'clinic') && !env.DB) return { error: 'District access is temporarily unavailable.', status: 503 }

  let account: DistrictAccount | null
  try {
    account = await lookupAccount(env, identity.email)
  } catch {
    return { error: 'District access is temporarily unavailable.', status: 503 }
  }
  if (!account) return { error: 'This account is not on the district roster.', status: 403 }
  // Switched off, or signed in before the last revocation: same rule as the API.
  if (!isAccountCurrent(account, identity)) {
    return { error: 'This account has been switched off or needs a fresh sign-in.', status: 403 }
  }
  if (role && account.role !== role) {
    return { error: `${roleLabels[role]} access is required.`, status: 403 }
  }
  if (!role && account.role === 'clinic') {
    return { error: 'The assistant is available to field workers and district administrators.', status: 403 }
  }
  return { account, uid: identity.uid }
}

/** The product context every session starts from: role, clinic, shell, pack. */
function sessionContext(account: DistrictAccount, uid: string) {
  return assistantSession({
    role: account.role,
    clinicName: 'clinicName' in account ? account.clinicName : undefined,
    district: account.role === 'worker' ? account.district : undefined,
  }, uid)
}

export function createNapsterProxy(verify: IdentityVerifier = verifyFirebaseToken) {
  const app = new Hono<{ Bindings: NapsterProxyEnv }>()

  app.use('*', async (c, next) => {
    c.header('cache-control', 'no-store')
    const origin = allowedOrigin(c.req.raw, c.env)
    if (origin === '') return c.json({ error: 'This origin is not allowed to use the assistant.' }, 403)
    await next()
    if (origin) {
      c.header('access-control-allow-origin', origin)
      c.header('vary', 'origin')
    }
  })

  app.options('*', (c) => {
    const origin = allowedOrigin(c.req.raw, c.env)
    if (origin === '') return c.body(null, 403)
    if (origin) c.header('access-control-allow-origin', origin)
    c.header('vary', 'origin')
    c.header('access-control-allow-methods', 'GET, POST, OPTIONS')
    c.header('access-control-allow-headers', 'authorization, content-type')
    c.header('access-control-max-age', '600')
    return c.body(null, 204)
  })

  app.get('/health', (c) => c.json({ ok: true, service: 'munda-napster', channels: ['chat', 'video'] }))

  const statusHandler = (role: SignInRole) => async (c: Context<{ Bindings: NapsterProxyEnv }>) => {
    const access = await districtAccount(c.req.raw, c.env, verify, role === 'clinic' ? role : undefined)
    if ('error' in access) return c.json({ error: access.error }, access.status)
    const key = c.env.NAPSTER_API_KEY?.trim()
    const agents = sessionAgents(c.env, access.account)
    return c.json({
      configured: Boolean(key && agents.chat),
      channels: { chat: Boolean(key && agents.chat), video: Boolean(c.env.DB && access.account.role === role && key && agents.video) },
    })
  }

  const videoStatusHandler = (role: SignInRole) => async (c: Context<{ Bindings: NapsterProxyEnv }>) => {
    const access = await districtAccount(c.req.raw, c.env, verify, role, true)
    if ('error' in access) return c.json({ error: access.error }, access.status)
    const key = c.env.NAPSTER_API_KEY?.trim()
    const agents = sessionAgents(c.env, access.account)
    const video = Boolean(key && agents.video)
    const channels = role === 'clinic' ? { video, chat: Boolean(key && agents.chat) } : { video }
    return c.json({ channels })
  }

  const sessionHandler = (channel: 'chat' | 'video', role?: SignInRole) => async (c: Context<{ Bindings: NapsterProxyEnv }>) => {
    const access = await districtAccount(c.req.raw, c.env, verify, role, channel === 'video')
    if ('error' in access) return c.json({ error: access.error }, access.status)
    const key = c.env.NAPSTER_API_KEY?.trim()
    const agent = sessionAgents(c.env, access.account)[channel]
    if (!key || !agent) {
      return c.json({ error: `The Napster ${channel} channel is not configured for this workspace.` }, 503)
    }
    try {
      const context = await sessionContext(access.account, access.uid)
      // Tools are chat-only for now: the video surface hands its session to the
      // Napster Web SDK, which this app does not yet listen to for tool calls.
      const tools = channel === 'chat' ? c.env.NAPSTER_ASSISTANT_TOOLS : undefined
      return c.json({ channel, ...await startNapsterSession(c.env, access.account.email, channel, key, agent, context, tools) })
    } catch (error) {
      return sessionFailure(c, error)
    }
  }

  const clinicChat = sessionHandler('chat', 'clinic')
  const chat = sessionHandler('chat')
  app.post(DISTRICT_CLINIC_CHAT_PATH, clinicChat)
  for (const role of Object.keys(ASSISTANT_PATHS) as SignInRole[]) {
    const path = ASSISTANT_PATHS[role]
    const session = sessionHandler('video', role)
    app.get(`${path}/status`, statusHandler(role))
    app.post(`${path}/connection`, role === 'clinic' ? clinicChat : chat)
    app.post(`${path}/video`, session)
    app.get(districtVideoPath(role), videoStatusHandler(role))
    app.post(districtVideoPath(role), session)
  }

  return app
}

export default createNapsterProxy()
