import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type FormEvent } from 'react'
import { Icon } from './Icon'
import { AccessError } from '../lib/access'
import { districtUrl } from '../lib/api'
import { ASSISTANT_PATHS } from '../lib/assistant'
import { requestDistrictJson } from '../lib/districtRequest'
import { currentIdToken } from '../lib/firebase'
import { AssistantVideo } from './AssistantVideo'
import type { AssistantBrief } from '../lib/assistantBrief'
import {
  appendNote,
  isDraftTool,
  planToolCall,
  readToolCall,
  visitFor,
  type AssistDraft,
  type AssistantToolCall,
} from '../lib/assistantTools'
import { runDistrictTool } from '../lib/assistantToolBridge'
import { useApp } from '../store'
import { LATEST_PACK } from '../data/protocol'
import './assistant-chat.css'

type Message = { id: string; role: 'user' | 'assistant'; text: string }
type Setup = 'checking' | 'configured' | 'unconfigured' | 'unavailable' | 'sign-in' | 'denied'
const setupText: Record<Setup, string> = {
  checking: 'Checking Napster setup…',
  configured: 'Napster is available.',
  unconfigured: 'Napster isn’t configured for this workspace.',
  unavailable: 'Couldn’t check Napster setup.',
  'sign-in': 'Sign in again to use Munda help.',
  denied: 'Munda help is unavailable for this account.',
}

const fallbackBySurface = {
  field: { text: 'Review queued work in Sync, or ask your clinic desk for help with your round.', label: 'Review sync queue' },
  clinic: { text: 'Open Team & round for clinic setup, or contact your district administrator for help.', label: 'Open Team & round' },
  admin: { text: 'Use People for account access and Clinics for activity. Contact your Munda deployment administrator for help setting up chat.', label: 'Review staff access' },
}

type Session = { id: string; request: AbortController; turn: number; socket?: WebSocket; timer?: number; waiting?: boolean }
type NapsterEvent = {
  event?: string
  data?: {
    state?: string
    message?: { role?: string; action?: string; content?: string; item_id?: string; response_id?: string }
  }
}

function closeSession(session: Session) {
  session.request.abort()
  window.clearTimeout(session.timer)
  session.socket?.close()
}

/**
 * The tools this device answers itself.
 *
 * A draft never leaves the vault, and the round here is the copy the worker is
 * working from — including a visit finished a minute ago that the district has
 * not been told about yet. Everything else is answered by the district.
 */
function answeredOnDevice(name: string): boolean {
  return isDraftTool(name) || name === 'list_today_visits'
}

function subscribeToSignal(listener: () => void) {
  window.addEventListener('online', listener)
  window.addEventListener('offline', listener)
  return () => {
    window.removeEventListener('online', listener)
    window.removeEventListener('offline', listener)
  }
}

export function AssistantChat({ surface, uid, onOpenFallback, onDenied, startWithVideo = false, seed }: {
  surface: keyof typeof fallbackBySurface
  uid: string | null
  onOpenFallback: () => void
  onDenied?: (message: string) => void
  /** The floating launcher opens video directly when Napster offers it. */
  startWithVideo?: boolean
  /** A de-identified question from a visit, drafted for the worker to send. */
  seed?: AssistantBrief | null
}) {
  const online = useSyncExternalStore(subscribeToSignal, () => navigator.onLine)
  const current = useRef<Session | null>(null)
  const [setup, setSetup] = useState<Setup>('checking')
  const [channels, setChannels] = useState({ chat: false, video: false })
  const [videoOpen, setVideoOpen] = useState(false)
  const [check, setCheck] = useState(0)
  const [status, setStatus] = useState<'idle' | 'connecting' | 'ready'>('idle')
  const [message, setMessage] = useState(seed?.text ?? '')
  const [messages, setMessages] = useState<Message[]>([])
  const [waiting, setWaiting] = useState(false)
  const [error, setError] = useState('')
  const [draft, setDraft] = useState<AssistDraft | null>(null)
  const Heading = surface === 'field' ? 'h3' : 'h2'
  const endpoint = surface === 'field' ? districtUrl(ASSISTANT_PATHS.worker) : ASSISTANT_PATHS[surface]
  const fallback = fallbackBySurface[surface]
  useEffect(() => {
    setSetup('checking')
    setVideoOpen(false)
    if (!online || !uid) return
    const request = new AbortController()
    const timeout = window.setTimeout(() => {
      setSetup('unavailable')
      request.abort()
    }, 10_000)
    async function readSetup(accountUid: string) {
      try {
        const token = await currentIdToken(accountUid)
        if (request.signal.aborted) return
        if (!token) {
          setSetup('sign-in')
          return
        }
        const { configured, channels } = await requestDistrictJson<{
          configured: boolean
          channels?: { chat: boolean; video: boolean }
        }>(
          `${endpoint}/status`, token, { signal: request.signal },
        )
        if (typeof configured !== 'boolean') throw new Error('Invalid Napster setup response')
        if (!request.signal.aborted) {
          const chat = channels?.chat === true || configured
          const video = import.meta.env.MODE !== 'native' && channels?.video === true
          setChannels({ chat, video })
          setSetup(chat || video ? 'configured' : 'unconfigured')
        }
      } catch (cause) {
        if (request.signal.aborted) return
        setSetup(cause instanceof AccessError && cause.status === 401 ? 'sign-in'
          : cause instanceof AccessError && cause.status === 403 ? 'denied' : 'unavailable')
      } finally {
        window.clearTimeout(timeout)
      }
    }
    void readSetup(uid)
    return () => {
      window.clearTimeout(timeout)
      request.abort()
    }
  }, [online, uid, endpoint, check])

  useEffect(() => {
    if (!startWithVideo || videoOpen) return
    if (!online || !uid || setup !== 'configured' || !channels.video) return
    setError('')
    setVideoOpen(true)
  }, [startWithVideo, videoOpen, online, uid, setup, channels.video])

  useEffect(() => () => {
    if (current.current) closeSession(current.current)
    current.current = null
  }, [])

  function end(note = '') {
    const session = current.current
    current.current = null
    if (session) closeSession(session)
    setStatus('idle')
    setWaiting(false)
    setDraft(null)
    setError(note)
  }

  /**
   * Answers a tool call on the socket the session already holds.
   *
   * The output must be a string. Sending an object is accepted by the socket but
   * arrives at the model as `{}` — a live session answered a call with
   * `{ round: [...] }` and the assistant replied with the literal "{}". The same
   * call answered with a sentence produced the right summary, so everything the
   * agent reads is flattened to text here.
   */
  function answerTool(session: Session, callId: string, output: string) {
    if (session.socket?.readyState !== WebSocket.OPEN) return
    session.socket.send(JSON.stringify({ type: 'send_function_output', data: { call_id: callId, output, delay: false } }))
  }

  /**
   * Answers a call where its data lives.
   *
   * The round and the drafts are on this device; every other tool runs on the
   * district, which is the only place a tool is executed, and the sentence it
   * answers with is passed to the agent as it came.
   */
  async function handleToolCall(session: Session, call: AssistantToolCall) {
    if (answeredOnDevice(call.name)) return answerOnDevice(session, call)
    const token = uid ? await currentIdToken(uid).catch(() => null) : null
    if (current.current !== session) return
    if (!token) {
      answerTool(
        session,
        call.callId,
        'The district needs a fresh sign-in before it can run that. Ask the worker to sign in again.',
      )
      return
    }
    // The district counts calls per turn, so the session names each one: a fresh
    // session id keeps two chats from sharing a budget, and the turn number moves
    // on with every message the worker sends.
    const turnId = `${session.id}:${session.turn}`
    const run = await runDistrictTool(call, token, turnId, session.request.signal).catch(() => null)
    if (current.current !== session) return
    answerTool(
      session,
      call.callId,
      run?.kind === 'answer'
        ? run.output
        : `The district could not be reached, so ${call.name} did not run. Ask the worker to try again in a moment.`,
    )
  }

  /** The round and the drafts, answered from the vault on this device. */
  function answerOnDevice(session: Session, call: AssistantToolCall) {
    // Everything a draft needs is already here: the round, the visits and the
    // visit note. The agent only ever receives the de-identified reference it
    // is talking about.
    const state = useApp.getState()
    const plan = planToolCall(call, state.households, state.schedule, state.visits)
    if (plan.kind === 'context') {
      const rows = plan.rows.length
        ? plan.rows.map((row) => `${row.reference}: ${row.village}, ${row.reason}, ${row.done ? 'done' : 'not done'}`).join('; ')
        : 'No visits are on the round today.'
      answerTool(session, call.callId, `Today's round — ${rows}. Names stay on the worker's device, so refer to homes by reference.`)
    } else if (plan.kind === 'error') {
      answerTool(session, call.callId, plan.message)
    } else {
      setDraft(plan.draft)
      const label = plan.draft.kind === 'follow-up' ? 'Follow-up' : 'Visit note'
      answerTool(session, call.callId, `${label} drafted for ${plan.draft.reference}: "${plan.draft.text}". Awaiting the worker's approval — it is not saved yet, so say it is a draft.`)
    }
  }

  /** Tells the agent what the worker did with a draft, and waits for its reply. */
  function tellAgent(session: Session, text: string) {
    if (session.socket?.readyState !== WebSocket.OPEN) return
    session.socket.send(JSON.stringify({ type: 'send_message', data: { role: 'system', text, trigger_response: true } }))
    session.waiting = true
    session.turn += 1
    setWaiting(true)
    window.clearTimeout(session.timer)
    session.timer = window.setTimeout(() => end('Napster did not reply in time. Start a new chat to continue.'), 60_000)
  }

  function receive(session: Session, raw: unknown) {
    if (current.current !== session || typeof raw !== 'string') return
    let payload: NapsterEvent | null
    try {
      payload = JSON.parse(raw) as NapsterEvent | null
    } catch {
      return
    }
    const call = readToolCall(payload)
    if (call) {
      void handleToolCall(session, call)
      return
    }
    if (payload?.event === 'function_call_timeout') {
      const timedOut = (payload.data as { call_id?: unknown } | undefined)?.call_id
      setDraft((pending) => (pending && pending.callId === timedOut ? null : pending))
      return
    }
    if (payload?.event === 'avatar_state_changed' && payload.data?.state === 'ready') {
      if (!session.waiting) window.clearTimeout(session.timer)
      setStatus('ready')
    } else if (payload?.event === 'no_credits_left') {
      end('This Napster account has no credits left.')
    } else if (payload?.event === 'session_expired') {
      end('The session expired. Start a new chat to continue.')
    } else if (payload?.event === 'provider_connection_aborted' || payload?.event === 'error' ||
      (payload?.event === 'avatar_state_changed' && payload.data?.state === 'failed')) {
      end('Napster ended the connection. Start a new chat to try again.')
    } else if (payload?.event === 'message_received') {
      const reply = payload.data?.message
      if (reply?.role !== 'assistant') return
      if (reply.action === 'completed' || reply.action === 'cancelled' || reply.action === 'failed') {
        if (session.waiting) window.clearTimeout(session.timer)
        session.waiting = false
        setWaiting(false)
        if (reply.action === 'failed') setError('Napster could not reply. Try sending your message again.')
      }
      if ((reply.action !== 'delta' && reply.action !== 'completed') || typeof reply.content !== 'string' || !reply.content) return
      const id = 'napster:' + (reply.item_id ?? reply.response_id ?? String(session.turn))
      const text = reply.content
      setMessages((previous) => {
        const existing = previous.find((item) => item.id === id)
        if (!existing) return [...previous, { id, role: 'assistant', text }]
        return previous.map((item) => item === existing
          ? { ...item, text: reply.action === 'delta' ? item.text + text : text }
          : item)
      })
    }
  }

  /** A draft writes only after the worker approves it, and only onto a visit. */
  function approveDraft() {
    const session = current.current
    if (!draft || !session) return
    const state = useApp.getState()
    const visit = (draft.visitId ? state.visits.find((item) => item.id === draft.visitId) : undefined) ??
      visitFor(state.visits, draft.householdId)
    if (!visit) {
      setError('This household has no visit open yet. Open the visit, then ask again.')
      setDraft(null)
      tellAgent(session, `The worker could not save the draft: the visit is not open on the device. Ask them to open the visit and try again.`)
      return
    }
    state.setAnswer(visit.id, 'notes', appendNote(String(visit.answers.notes ?? ''), draft.text))
    setDraft(null)
    tellAgent(session, `The worker approved the draft and it is saved in the visit note: ${draft.text}. Confirm it in one short sentence.`)
  }

  function discardDraft() {
    const session = current.current
    if (!draft || !session) return
    const kind = draft.kind === 'follow-up' ? 'follow-up' : 'note'
    setDraft(null)
    tellAgent(session, `The worker discarded the ${kind}. Ask what they want changed and draft it again, or leave it.`)
  }

  const available = online && !!uid && setup === 'configured'
  const canStart = available && channels.chat
  const canStartVideo = available && channels.video
  const endVideo = useCallback((note = '') => {
    setVideoOpen(false)
    if (note) setError(note)
  }, [])

  function checkAgain() {
    setError('')
    setSetup('checking')
    setCheck((previous) => previous + 1)
  }

  async function start() {
    if (current.current || !uid || !canStart) return
    const session: Session = { id: crypto.randomUUID(), request: new AbortController(), turn: 0 }
    current.current = session
    setStatus('connecting')
    setMessages([])
    setError('')
    try {
      const token = await currentIdToken(uid)
      if (session.request.signal.aborted) return
      if (!token) throw new AccessError(401, 'Sign in again to use the assistant.')
      const { url } = await requestDistrictJson<{ url: string }>(`${endpoint}/connection`, token, { method: 'POST', signal: session.request.signal })
      if (current.current !== session) return
      const socket = new WebSocket(url)
      session.socket = socket
      session.timer = window.setTimeout(() => end('Napster took too long to connect. Try again.'), 20_000)
      socket.addEventListener('message', (event) => receive(session, event.data))
      socket.addEventListener('close', () => {
        if (current.current === session) end('The Napster chat disconnected. Start a new chat to continue.')
      })
      socket.addEventListener('error', () => {
        if (current.current === session) end('Napster could not connect. Try again.')
      })
    } catch (cause) {
      if (current.current !== session) return
      const note = cause instanceof Error ? cause.message : 'Napster could not connect.'
      end(note)
      if (cause instanceof AccessError && (cause.status === 401 || cause.status === 403)) {
        setSetup(cause.status === 401 ? 'sign-in' : 'denied')
        onDenied?.(note)
      }
      if (cause instanceof AccessError && cause.status === 503) setSetup('unavailable')
    }
  }

  function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const session = current.current
    const text = message.trim()
    if (!online || status !== 'ready' || !session || session.waiting || session.socket?.readyState !== WebSocket.OPEN || !text) return
    session.turn += 1
    session.socket.send(JSON.stringify({ type: 'send_message', data: { role: 'user', text, trigger_response: true } }))
    setMessages((previous) => [...previous, { id: crypto.randomUUID(), role: 'user', text }])
    setMessage('')
    setWaiting(true)
    setError('')
    session.waiting = true
    session.timer = window.setTimeout(() => end('Napster did not reply in time. Start a new chat to continue.'), 60_000)
  }

  const availability = !online ? 'Reconnect to the internet to use Munda help.' : !uid ? 'Sign in online to use Munda help.' : setupText[setup]
  const showFallback = !online || (status === 'idle' && !available) || !!error
  const canRecheck = online && !!uid && status === 'idle' && (setup === 'unconfigured' || setup === 'unavailable')
  return (
    <section className="assistant-chat" aria-label="Munda help with Napster">
      <header className="assistant-chat-head">
        <div className="assistant-chat-title">
          <span className="assistant-chat-icon"><Icon name="message" size={19} /></span>
          <div><Heading>Munda help</Heading><p role="status">{!online || !uid || status === 'idle' ? availability : waiting ? 'Waiting for a reply…' : status === 'ready' ? 'Connected to Napster' : 'Connecting…'}</p></div>
        </div>
        {status !== 'idle' ? <button className="assistant-chat-button" type="button" onClick={() => end()}>{status === 'connecting' ? 'Cancel' : 'End chat'}</button>
          : videoOpen ? <button className="assistant-chat-button" type="button" onClick={() => endVideo()}>End video</button>
          : <div className="assistant-chat-actions">
              {canStart && <button className="assistant-chat-button assistant-chat-primary" type="button" onClick={() => void start()}>Start chat</button>}
              {canStartVideo && <button className="assistant-chat-button" type="button" onClick={() => {
                setError('')
                setVideoOpen(true)
              }}>Start video</button>}
            </div>}
      </header>
      <div className="assistant-chat-body">
        {(available || status !== 'idle') && <>
          <p className="assistant-chat-note">
            {canStartVideo
              ? 'Video uses your microphone. Napster receives what you say or type. Keep patient and staff information out of the conversation.'
              : 'Napster receives the messages you send. Keep patient and staff information out of the chat.'}
          </p>
          <p className="assistant-chat-note assistant-chat-knows">
            <Icon name="shield" size={13} /> Knows the Munda product guide and Protocol {LATEST_PACK.version}.
          </p>
        </>}
        {seed && status === 'idle' && (
          <div className="assistant-chat-brief">
            <p className="assistant-chat-note">
              <Icon name="shield" size={13} /> Drafted from this visit — no names or household details.
              Grounded in {seed.groundedIn}
              {seed.citations.length ? ` (${seed.citations.slice(0, 4).join(', ')})` : ''}.
            </p>
            <blockquote className="assistant-chat-brief-text">{seed.text}</blockquote>
          </div>
        )}
        {videoOpen && online && uid && <AssistantVideo key={uid} endpoint={endpoint} uid={uid} onEnd={endVideo} />}
        {messages.length > 0 && <ol className="assistant-chat-log" role="log" aria-label="Conversation">
          {messages.map((item) => <li key={item.id} data-role={item.role}><strong>{item.role === 'user' ? 'You' : 'Napster'}</strong><p>{item.text}</p></li>)}
        </ol>}
        {draft && <div className="assistant-chat-draft" role="group" aria-label="Draft waiting for approval">
          <p className="assistant-chat-note">
            <Icon name="shield" size={13} /> {draft.kind === 'follow-up' ? 'Follow-up' : 'Visit note'} for {draft.reference} — nothing is saved until you approve it.
          </p>
          <blockquote>{draft.text}</blockquote>
          <div className="assistant-chat-actions">
            <button className="assistant-chat-button assistant-chat-primary" type="button" onClick={approveDraft}>Save to visit</button>
            <button className="assistant-chat-button" type="button" onClick={discardDraft}>Discard</button>
          </div>
        </div>}
        {error && <p className="assistant-chat-error" role="alert">{error}</p>}
        {showFallback && <div className="assistant-chat-fallback">
          <p className="assistant-chat-note">{fallback.text}</p>
          <div className="assistant-chat-actions">
            <button className="assistant-chat-button" type="button" onClick={onOpenFallback}>{fallback.label}</button>
            {canRecheck && <button className="assistant-chat-button" type="button" onClick={checkAgain}>Check again</button>}
          </div>
        </div>}
        {status === 'ready' && <form className="assistant-chat-form" onSubmit={send}>
          <label>Message<textarea value={message} onChange={(event) => setMessage(event.target.value)} maxLength={2000} rows={2} required /></label>
          <button className="assistant-chat-button assistant-chat-primary" type="submit" disabled={!online || waiting || !message.trim()}>Send <Icon name="refer" size={16} /></button>
        </form>}
      </div>
    </section>
  )
}
