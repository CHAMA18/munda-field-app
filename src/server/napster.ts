import { ASSISTANT_PATHS } from '../lib/assistant'
import type { AssistantSessionProfile } from '../lib/assistantProfile'
import type { SignInRole } from '../lib/credentials'
import { claimSession, releaseSession, type SessionQuotaEnv } from './sessionQuota'

const baseUrl = 'https://napster-api.napster.com/public/agents'
const TIMEOUT_MS = 10_000

/** GET checks availability and POST creates a session. Both require district D1 access. */
export function districtVideoPath(role: SignInRole): string {
  return `${ASSISTANT_PATHS[role]}/district-video/v1`
}

/** Hosted clinic chat uses this D1-only route. */
export const DISTRICT_CLINIC_CHAT_PATH = `${ASSISTANT_PATHS.clinic}/district-chat/v1`

export function napsterChatAgent(env: {
  NAPSTER_AGENT_ID?: string
  NAPSTER_FIELD_AGENT_ID?: string
  NAPSTER_CLINIC_AGENT_ID?: string
}, role: SignInRole): string | undefined {
  if (role === 'admin') return env.NAPSTER_AGENT_ID?.trim()
  const fieldAgent = env.NAPSTER_FIELD_AGENT_ID?.trim()
  return role === 'clinic' ? env.NAPSTER_CLINIC_AGENT_ID?.trim() || fieldAgent : fieldAgent
}

/**
 * The agent behind a video session: the shared video agent when one is pinned,
 * otherwise the role's own chat agent. Both the district API and the Worker
 * read video through here, so the two cannot drift apart.
 */
export function napsterVideoAgent(env: {
  NAPSTER_AGENT_ID?: string
  NAPSTER_FIELD_AGENT_ID?: string
  NAPSTER_CLINIC_AGENT_ID?: string
  NAPSTER_VIDEO_AGENT_ID?: string
}, role: SignInRole): string | undefined {
  return env.NAPSTER_VIDEO_AGENT_ID?.trim() || napsterChatAgent(env, role)
}

/** A failure the caller can report verbatim; the message never carries a key. */
export class NapsterError extends Error {
  constructor(readonly status: 429 | 502 | 503 | 504, message: string) {
    super(message)
  }
}

interface ConnectionRequest {
  channelType: 'websocket' | 'webrtc'
  modality?: 'text'
  externalClientId?: string
  externalClientProfile?: Record<string, unknown>
  tags?: Record<string, string>
  initialSpeech?: string
}

/** What a session carries beyond its channel: who it is for, and what it knows. */
export type AssistantSessionContext = AssistantSessionProfile

const CLIENT_ID = /^[A-Za-z0-9_-]{1,32}$/
const OPENING_LIMIT = 600

/** The connection body, with only the session context that is valid and useful. */
export function connectionBody(
  channelType: ConnectionRequest['channelType'],
  context?: Partial<AssistantSessionContext>,
  modality?: 'text',
): ConnectionRequest {
  const body: ConnectionRequest = { channelType }
  if (modality) body.modality = modality
  if (context?.clientId && CLIENT_ID.test(context.clientId)) body.externalClientId = context.clientId
  if (context?.profile && Object.keys(context.profile).length) body.externalClientProfile = context.profile
  if (context?.tags && Object.keys(context.tags).length) body.tags = context.tags
  const opening = context?.opening?.trim()
  if (opening) body.initialSpeech = opening.slice(0, OPENING_LIMIT)
  return body
}

interface ConnectionToken {
  token: string
  connectionId: string | null
}

const isTimeout = (error: unknown) =>
  error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')

/**
 * The one session-creation path, shared by every channel.
 *
 * Manual redirects keep the X-Api-Key at the configured upstream. Workerd
 * returns the redirect response, which the status checks below reject. Error
 * messages omit the upstream body.
 */
async function createConnection(
  key: string,
  agentId: string,
  body: ConnectionRequest,
): Promise<ConnectionToken> {
  let response: Response
  try {
    response = await fetch(`${baseUrl}/${encodeURIComponent(agentId)}/connections`, {
      method: 'POST',
      headers: { 'X-Api-Key': key, 'content-type': 'application/json' },
      body: JSON.stringify(body),
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
  } catch (error) {
    throw isTimeout(error)
      ? new NapsterError(504, 'Napster did not respond in time. Try again.')
      : new NapsterError(502, 'Napster could not be reached. Try again.')
  }

  if (response.status === 429) throw new NapsterError(429, 'Napster is busy. Try again in a moment.')
  // A refused key or a missing agent is our configuration, not the caller's.
  if (response.status === 401 || response.status === 403) {
    throw new NapsterError(502, 'Napster refused the district key. Check the key and agent settings.')
  }
  if (response.status === 404) throw new NapsterError(502, 'That Napster agent was not found.')
  if (!response.ok) throw new NapsterError(502, 'Napster could not start a session. Try again.')

  const parsed = await response.json().catch(() => null) as
    | { token?: unknown; connection?: { id?: unknown } }
    | null
  const token = typeof parsed?.token === 'string' ? parsed.token : ''
  if (!token) throw new NapsterError(502, 'Napster returned an incomplete session.')
  return {
    token,
    connectionId: typeof parsed?.connection?.id === 'string' ? parsed.connection.id : null,
  }
}

/** One text session: the socket URL the browser opens. */
async function openNapsterConnection(
  key: string,
  agentId: string,
  context?: AssistantSessionContext,
): Promise<string> {
  const { token } = await createConnection(key, agentId, connectionBody('websocket', context, 'text'))

  let payload: { url?: unknown }
  try {
    payload = JSON.parse(atob(token)) as { url?: unknown }
  } catch {
    throw new NapsterError(502, 'Napster returned an unreadable session.')
  }
  if (typeof payload.url !== 'string') throw new NapsterError(502, 'Napster returned an unreadable session.')

  let url: URL
  try {
    url = new URL(payload.url)
  } catch {
    throw new NapsterError(502, 'Napster returned an unreadable session.')
  }
  if (url.protocol !== 'https:' && url.protocol !== 'wss:') {
    throw new NapsterError(502, 'Napster returned an insecure session.')
  }
  if (url.username || url.password || url.hash || !url.searchParams.get('token')) {
    throw new NapsterError(502, 'Napster returned an insecure session.')
  }
  url.protocol = 'wss:'
  return url.href
}

export interface NapsterVideoSession {
  /** Opaque token the Napster Web SDK collects through its getToken callback. */
  token: string
  /** Session id, kept so transcripts and duration can be read later. */
  connectionId: string
}

/** One WebRTC session, rendered by the Web SDK. */
async function openNapsterVideoConnection(
  key: string,
  agentId: string,
  context?: AssistantSessionContext,
): Promise<NapsterVideoSession> {
  const { token, connectionId } = await createConnection(key, agentId, connectionBody('webrtc', context))
  if (!connectionId) throw new NapsterError(502, 'Napster returned an incomplete video session.')
  return { token, connectionId }
}

/** Reserve one place in the account's daily allowance and return it if the session fails to open. */
export async function startNapsterSession(
  env: SessionQuotaEnv,
  email: string,
  channel: 'chat' | 'video',
  key: string,
  agent: string,
  context?: AssistantSessionContext,
): Promise<{ url: string } | NapsterVideoSession> {
  const claim = await claimSession(env, email, channel).catch(() => {
    throw new NapsterError(503, 'The assistant session limit could not be checked. Try again shortly.')
  })
  if (!claim.ok) throw new NapsterError(429, claim.error)

  try {
    return channel === 'chat'
      ? { url: await openNapsterConnection(key, agent, context) }
      : await openNapsterVideoConnection(key, agent, context)
  } catch (error) {
    await releaseSession(env, claim.id).catch(() => {})
    throw error
  }
}
