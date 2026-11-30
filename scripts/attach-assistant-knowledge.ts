#!/usr/bin/env bun
/**
 * Attach Munda's product knowledge to the district's Napster agents.
 *
 * The app briefs every session with the short session facts (see
 * src/lib/assistantProfile.ts). This script adds the prose: it publishes
 * public/knowledge/munda-assistant.md to a Napster knowledge base and attaches
 * that collection to the agents' channels, so retrieval can reach the full
 * product manual during a conversation.
 *
 * Usage:
 *   NAPSTER_API_KEY=... bun scripts/attach-assistant-knowledge.ts \
 *     --origin https://munda.example.org \
 *     --agent agent_video --agent agent_chat
 *
 * The markdown has to be reachable by Napster, so `--origin` must be the public
 * deployment that serves /knowledge/munda-assistant.md. A loopback dev server
 * will not work: Napster downloads the file from its own network.
 *
 * Options:
 *   --origin <url>     Public origin serving the knowledge file (required unless --url)
 *   --url <url>        Full public URL of the markdown file
 *   --name <label>     Knowledge base name (default: "Munda assistant knowledge")
 *   --kb <id>          Reuse an existing knowledge base instead of creating one
 *   --agent <id>       Agent to attach (repeatable; defaults to the NAPSTER_*_AGENT_ID env)
 *   --channel <type>   Channel to attach (repeatable; default: webrtc and websocket)
 *   --skip-upload      Re-attach an existing collection without uploading again
 *   --dry-run          Print what would happen, change nothing
 *
 * Set NAPSTER_KNOWLEDGE_BASE_ID afterwards so the next run updates the same
 * collection instead of creating another one.
 *
 * Never pass the key on the command line where it lands in shell history; put it
 * in .env or the deployment's secret store.
 */

export const NAPSTER_BASE = 'https://napster-api.napster.com/public'

export interface AttachConfig {
  key: string
  sourceUrl: string
  name: string
  knowledgeBaseId: string | null
  agents: string[]
  channels: string[]
  dryRun: boolean
  skipUpload: boolean
}

export type ParsedArgs =
  | { ok: true; config: AttachConfig }
  | { ok: false; error: string }

export interface AttachReport {
  ok: boolean
  knowledgeBaseId: string | null
  /** Present when something failed; never contains the API key. */
  error?: string
}

export type FetchLike = (input: string, init: RequestInit) => Promise<Response>

/** A message the operator can act on; never includes the key or request headers. */
export class AttachError extends Error {}

const flagValue = (argv: string[], name: string): string | undefined => {
  const index = argv.indexOf(`--${name}`)
  return index >= 0 ? argv[index + 1] : undefined
}
const flagValues = (argv: string[], name: string): string[] =>
  argv.flatMap((value, index) => (value === `--${name}` && argv[index + 1] ? [argv[index + 1]] : []))

/** Reads flags and environment into one configuration, before any request. */
export function parseAttachArgs(argv: string[], env: Record<string, string | undefined>): ParsedArgs {
  const key = env.NAPSTER_API_KEY?.trim()
  if (!key) return { ok: false, error: 'NAPSTER_API_KEY is not set. Put it in .env or export it for this command only.' }

  const origin = flagValue(argv, 'origin')?.replace(/\/+$/, '')
  const explicitUrl = flagValue(argv, 'url')?.trim()
  if (!origin && !explicitUrl) {
    return { ok: false, error: 'Give --origin https://your-deployment or --url https://.../knowledge/munda-assistant.md.' }
  }
  const sourceUrl = explicitUrl ?? `${origin}/knowledge/munda-assistant.md`
  let parsedUrl: URL
  try {
    parsedUrl = new URL(sourceUrl)
  } catch {
    return { ok: false, error: `That knowledge URL is not a valid URL: ${sourceUrl}` }
  }
  if (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') {
    return { ok: false, error: 'The knowledge URL must be http(s); Napster downloads the file over the public web.' }
  }

  const agents = [...new Set([
    ...flagValues(argv, 'agent'),
    env.NAPSTER_VIDEO_AGENT_ID,
    env.NAPSTER_FIELD_AGENT_ID,
    env.NAPSTER_CLINIC_AGENT_ID,
    env.NAPSTER_AGENT_ID,
  ].map((value) => value?.trim()).filter((value): value is string => Boolean(value)))]
  if (!agents.length) {
    return {
      ok: false,
      error: 'Give at least one --agent, or set NAPSTER_VIDEO_AGENT_ID / NAPSTER_FIELD_AGENT_ID / NAPSTER_CLINIC_AGENT_ID / NAPSTER_AGENT_ID.',
    }
  }

  const selected = flagValues(argv, 'channel')
  const channels = [...new Set(selected.length ? selected : ['webrtc', 'websocket'])]
  const knowledgeBaseId = flagValue(argv, 'kb') ?? env.NAPSTER_KNOWLEDGE_BASE_ID?.trim() ?? null
  const skipUpload = argv.includes('--skip-upload')
  // Skipping the upload into a brand-new collection would attach an empty one.
  if (skipUpload && !knowledgeBaseId) {
    return { ok: false, error: '--skip-upload needs an existing collection: pass --kb or set NAPSTER_KNOWLEDGE_BASE_ID.' }
  }

  return {
    ok: true,
    config: {
      key,
      sourceUrl: parsedUrl.href,
      name: flagValue(argv, 'name') ?? 'Munda assistant knowledge',
      knowledgeBaseId,
      agents,
      channels,
      dryRun: argv.includes('--dry-run'),
      skipUpload,
    },
  }
}

const describe = (body: unknown): string => {
  if (!body || typeof body !== 'object') return 'no detail'
  const record = body as { detail?: unknown; error?: unknown; message?: unknown }
  const detail = record.detail ?? record.error ?? record.message
  return typeof detail === 'string' ? detail.slice(0, 300) : 'no detail'
}

interface CallResult {
  status: number
  ok: boolean
  body: unknown
}

/** One Napster request. The key travels in a header and is never echoed. */
async function call(
  fetchImpl: FetchLike,
  config: AttachConfig,
  path: string,
  init: { method?: string; body?: unknown },
): Promise<CallResult> {
  const response = await fetchImpl(`${NAPSTER_BASE}${path}`, {
    method: init.method ?? 'GET',
    headers: { 'X-Api-Key': config.key, 'content-type': 'application/json' },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    signal: AbortSignal.timeout(20_000),
  })
  const body = await response.json().catch(() => null)
  return { status: response.status, ok: response.ok, body }
}

/**
 * Create the collection, upload the manual, attach it to every agent channel.
 *
 * Order matters: an upload that fails stops the run before any channel is
 * pointed at a collection without the document, and the message says which URL
 * Napster could not fetch.
 */
export async function attachKnowledge(
  config: AttachConfig,
  fetchImpl: FetchLike = fetch,
  log: (line: string) => void = () => {},
): Promise<AttachReport> {
  // Upstream detail is quoted for the operator, but the key itself must never
  // appear even if Napster echoes it back.
  const safe = (text: string) => (config.key ? text.split(config.key).join('[redacted]') : text)
  const say = (line: string) => log(safe(line))

  say(`Munda knowledge → ${config.sourceUrl}`)
  say(`Agents: ${config.agents.join(', ')}`)
  say(`Channels: ${config.channels.join(', ')}`)

  let knowledgeBaseId = config.knowledgeBaseId
  if (config.dryRun) {
    say(knowledgeBaseId ? `• would reuse knowledge base ${knowledgeBaseId}` : '• would create a knowledge base')
    if (config.skipUpload) say('• would skip the file upload')
    else say(`• would upload ${config.sourceUrl}`)
    for (const agent of config.agents) {
      for (const channel of config.channels) say(`• would attach ${knowledgeBaseId ?? '<new>'} to ${agent}/${channel}`)
    }
    return { ok: true, knowledgeBaseId }
  }

  if (!knowledgeBaseId) {
    const created = await call(fetchImpl, config, '/knowledge-bases', {
      method: 'POST',
      body: { name: config.name, provider: 'azureOpenAI', tags: { app: 'munda' } },
    })
    if (!created.ok) {
      throw new AttachError(safe(`The knowledge base could not be created (${created.status}: ${describe(created.body)}).`))
    }
    knowledgeBaseId = (created.body as { id?: string } | null)?.id ?? null
    if (!knowledgeBaseId) throw new AttachError('Napster created a knowledge base but returned no id.')
    say(`• created knowledge base ${knowledgeBaseId}`)
  } else {
    say(`• reusing knowledge base ${knowledgeBaseId}`)
  }

  if (config.skipUpload) {
    say('• skipped the file upload (--skip-upload)')
  } else {
    const uploaded = await call(fetchImpl, config, `/knowledge-bases/${knowledgeBaseId}/files`, {
      method: 'POST',
      body: { url: config.sourceUrl },
    })
    if (!uploaded.ok) {
      throw new AttachError(safe(
        `The knowledge file could not be uploaded (${uploaded.status}: ${describe(uploaded.body)}). ` +
        `Napster fetches ${config.sourceUrl} from its own network, so check that the deployment serves it publicly, ` +
        `then rerun. Nothing was attached to the agents. Collection ${knowledgeBaseId} was not given this file. ` +
        'Use --skip-upload only when the collection already has it.',
      ))
    }
    const file = uploaded.body as { originalName?: string; id?: string } | null
    say(`• uploaded ${file?.originalName ?? 'knowledge file'}${file?.id ? ` (${file.id})` : ''}`)
  }

  const failed: string[] = []
  for (const agent of config.agents) {
    for (const channel of config.channels) {
      const result = await call(fetchImpl, config, `/agents/${encodeURIComponent(agent)}/channels/${encodeURIComponent(channel)}`, {
        method: 'PUT',
        body: { knowledgeBaseId },
      })
      if (result.ok) {
        say(`• ${agent}/${channel} now answers from ${knowledgeBaseId}`)
      } else {
        const detail = safe(describe(result.body))
        failed.push(`${agent}/${channel} (${result.status}: ${detail})`)
        say(`• ${agent}/${channel} failed (${result.status}: ${detail})`)
      }
    }
  }

  if (failed.length) {
    return {
      ok: false,
      knowledgeBaseId,
      error: safe(`${failed.length} channel(s) did not attach: ${failed.join('; ')}. Check that the agent ids belong to this key and that the channel exists.`),
    }
  }

  return { ok: true, knowledgeBaseId }
}

function nextSteps(knowledgeBaseId: string | null): string {
  return `
Next:
  1. Set NAPSTER_KNOWLEDGE_BASE_ID=${knowledgeBaseId ?? '<id>'} in the deployment so the next upload updates this collection.
  2. Start a session from the app; the agent now has both the manual and the session brief.
  3. The markdown lives in public/knowledge/munda-assistant.md — edit it there, redeploy, then rerun this script.`
}

/** CLI entry: parse, run, print, set an exit code on failure. */
export async function main(argv: string[], env: Record<string, string | undefined>, fetchImpl: FetchLike = fetch): Promise<number> {
  const parsed = parseAttachArgs(argv, env)
  if (!parsed.ok) {
    console.error(`• ${parsed.error}`)
    return 1
  }
  try {
    const report = await attachKnowledge(parsed.config, fetchImpl, (line) => console.log(line))
    if (!report.ok) {
      console.error(`\n• ${report.error}`)
      return 1
    }
    console.log(nextSteps(report.knowledgeBaseId))
    return 0
  } catch (cause) {
    console.error(`\n• ${cause instanceof Error ? cause.message : 'The knowledge base could not be attached.'}`)
    return 1
  }
}

if (import.meta.main) {
  process.exitCode = await main(process.argv.slice(2), process.env)
}
