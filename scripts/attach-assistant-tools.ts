/**
 * Publish the assistant's tools to Napster and print their ids.
 *
 * The tools are implicit: during a session Napster sends the call to the
 * browser, which fills a draft and asks the worker to approve it. Nothing
 * leaves the device except the de-identified round reference the tool already
 * exposes, and the tool never receives a patient name.
 *
 * Run after changing a tool definition, then put the printed ids in the worker's
 * NAPSTER_ASSISTANT_TOOLS variable (comma separated).
 *
 *   NAPSTER_API_KEY=… bun scripts/attach-assistant-tools.ts
 *   … --dry-run
 */
import { readToolIds } from '../src/lib/assistantTools'

export const NAPSTER_API = 'https://napster-api.napster.com/public'

export interface ToolDefinition {
  name: string
  description: string
  prompt: string
  parameters: {
    type: 'object'
    properties: Record<string, { type: string; description: string }>
    required: string[]
  }
}

export const TOOL_DEFINITIONS: ToolDefinition[] = [
  {
    name: 'list_today_visits',
    description: 'List the visits on the field worker\'s round today, by reference, village and visit reason.',
    prompt: 'Call this before any other tool, and whenever the worker names a home you have not resolved yet. Each row carries a reference such as v1, a village and a visit reason. Rows never contain patient names. Talk about a home by reference and village; the worker can see the name on their own screen.',
    parameters: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'draft_visit_note',
    description: 'Draft a visit note for one household on today\'s round, for the field worker to approve.',
    prompt: 'Call this when the worker describes what they saw at a home and wants it written down. Use the reference from list_today_visits. Write the note in the worker\'s own short clinical shorthand, only what they said — never add findings, doses or dates they did not mention. The note is a draft: the worker approves it before it is saved.',
    parameters: {
      type: 'object',
      properties: {
        reference: { type: 'string', description: 'The round reference, such as v1, from list_today_visits' },
        note: { type: 'string', description: 'What the worker observed, in their words, one or two sentences' },
      },
      required: ['reference', 'note'],
    },
  },
  {
    name: 'create_follow_up',
    description: 'Draft a follow-up line for one household, for the field worker to approve.',
    prompt: 'Call this when the worker says a home needs to be seen again, or when the protocol says so and they agree. Use the reference from list_today_visits and the date or period the worker gave. The draft is added to the visit note; the worker approves it before it is saved.',
    parameters: {
      type: 'object',
      properties: {
        reference: { type: 'string', description: 'The round reference, such as v1, from list_today_visits' },
        when: { type: 'string', description: 'When to return, in the worker\'s words, such as "in 14 days"' },
        reason: { type: 'string', description: 'Why, in a few words, such as "growth check"' },
      },
      required: ['reference', 'when'],
    },
  },
  {
    name: 'list_open_referrals',
    description: 'List the referrals still open in the clinic queue, by reference, stage, urgency, village and age.',
    prompt: 'Call this from the clinic desk before discussing the queue, and whenever the nurse asks what is waiting. Each row carries the queue\'s own id, the stage (new, claimed or acknowledged), the urgency, the village and how long it has waited; a referral stays open until the woman arrives. Rows never contain a patient name, so talk about a referral by its id and village, and use that id when calling acknowledge_referral.',
    parameters: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'acknowledge_referral',
    description: 'Propose acknowledging a referral in the clinic queue, with the note that goes on the record.',
    prompt: 'Call this only from the clinic desk, when the nurse asks you to acknowledge a referral. Use the referral id exactly as it appears in the queue, such as ref-1234, and the note in the nurse\'s own words — say what the clinic will do, in one or two sentences, and never add a finding, a dose or a date they did not say. The call files a proposal: nothing is on the record until the nurse approves it in the desk\'s assistant panel. Tell them it is ready to approve, and never say it is saved.',
    parameters: {
      type: 'object',
      properties: {
        referralId: { type: 'string', description: 'The referral id from the clinic queue, such as ref-1234' },
        note: {
          type: 'string',
          description: 'The acknowledgement note, in the nurse\'s words, one or two sentences',
        },
      },
      required: ['referralId', 'note'],
    },
  },
]

export class ToolError extends Error {}

interface FunctionRow {
  id?: unknown
  data?: { name?: unknown }
}

const redact = (value: string, key: string) => (key ? value.split(key).join('[redacted]') : value)

function body(definition: ToolDefinition) {
  return {
    data: {
      name: definition.name,
      description: definition.description,
      parameters: definition.parameters,
    },
    flow: 'implicit',
    prompt: definition.prompt,
    receiveMessages: false,
  }
}

/**
 * Creates a tool, or updates it in place when the name already exists, so
 * running this twice changes nothing and never leaves duplicates behind.
 */
export async function publishTools(
  apiKey: string,
  log: (line: string) => void,
  fetchImpl: typeof fetch = fetch,
): Promise<{ name: string; id: string; created: boolean }[]> {
  const headers = { 'X-Api-Key': apiKey, 'content-type': 'application/json' }
  let existing: FunctionRow[] = []
  try {
    const response = await fetchImpl(`${NAPSTER_API}/functions?pageIndex=0&pageSize=100`, { headers })
    const payload = await response.json().catch(() => null) as { items?: FunctionRow[] } | null
    if (!response.ok) throw new ToolError(`Could not list tools (${response.status}).`)
    existing = Array.isArray(payload?.items) ? payload.items : []
  } catch (error) {
    if (error instanceof ToolError) throw error
    throw new ToolError('Could not reach Napster to list tools.')
  }

  const published: { name: string; id: string; created: boolean }[] = []
  for (const definition of TOOL_DEFINITIONS) {
    const found = existing.find((row) => row.data?.name === definition.name)
    const id = typeof found?.id === 'string' ? found.id : ''
    const target = id ? `${NAPSTER_API}/functions/${encodeURIComponent(id)}` : `${NAPSTER_API}/functions`
    let response: Response
    try {
      response = await fetchImpl(target, {
        method: id ? 'PUT' : 'POST',
        headers,
        body: JSON.stringify(body(definition)),
      })
    } catch {
      throw new ToolError(`Could not reach Napster to publish ${definition.name}.`)
    }
    if (!response.ok) {
      const detail = await response.text().catch(() => '')
      throw new ToolError(
        redact(`Napster refused ${definition.name} (${response.status})${detail ? `: ${detail.slice(0, 200)}` : ''}.`, apiKey),
      )
    }
    const result = await response.json().catch(() => null) as { id?: unknown } | null
    const savedId = typeof result?.id === 'string' ? result.id : id
    if (!savedId) throw new ToolError(`Napster saved ${definition.name} without an id.`)
    log(`${id ? 'updated' : 'created'} ${definition.name} → ${savedId}`)
    published.push({ name: definition.name, id: savedId, created: !id })
  }
  return published
}

export function parseArgs(argv: string[]): { dryRun: boolean; json: boolean; agents: string[] } {
  const args = { dryRun: false, json: false, agents: [] as string[] }
  for (let index = 0; index < argv.length; index += 1) {
    const entry = argv[index]
    if (entry === '--dry-run') args.dryRun = true
    else if (entry === '--json') args.json = true
    else if (entry === '--agent') {
      const id = argv[index + 1]?.trim()
      if (!id) throw new ToolError('--agent needs an agent id.')
      args.agents.push(id)
      index += 1
    } else if (entry === '--help' || entry === '-h') throw new ToolError(
      'Usage: bun scripts/attach-assistant-tools.ts [--agent <id>]... [--dry-run] [--json]\n\n' +
      'Publishes the tools, then attaches them to each agent, keeping the tools it already has.\n' +
      'Reads NAPSTER_API_KEY from the environment or .env.',
    )
    else throw new ToolError(`Unknown option ${entry}. Try --help.`)
  }
  return args
}

/**
 * Tools are exposed to the model by the agent, not by the connection: a
 * connection-level `functions` list is accepted but never reaches the LLM (a
 * probe agent with the same tools attached called them immediately, the same
 * tools passed on the connection were invisible). So the ids are merged into
 * the agent's own functions array. Agents update with PATCH, which leaves the
 * rest of the configuration — name, voice, FAQ collection — untouched.
 */
export async function attachToAgent(
  apiKey: string,
  agentId: string,
  ids: string[],
  log: (line: string) => void,
  fetchImpl: typeof fetch = fetch,
): Promise<{ added: string[]; total: number }> {
  const headers = { 'X-Api-Key': apiKey, 'content-type': 'application/json' }
  const read = await fetchImpl(`${NAPSTER_API}/agents/${encodeURIComponent(agentId)}`, { headers })
  if (!read.ok) throw new ToolError(`Could not read agent ${agentId} (${read.status}).`)
  const agent = await read.json().catch(() => null) as Record<string, unknown> | null
  if (!agent) throw new ToolError(`Napster returned an unreadable agent ${agentId}.`)
  const existing = Array.isArray(agent.functions) ? agent.functions.filter((id): id is string => typeof id === 'string') : []
  const added = ids.filter((id) => !existing.includes(id))
  if (!added.length) {
    log(`${agentId} already has every tool (${existing.join(', ')}).`)
    return { added, total: existing.length }
  }
  const write = await fetchImpl(`${NAPSTER_API}/agents/${encodeURIComponent(agentId)}`, {
    method: 'PATCH',
    headers,
    body: JSON.stringify({ functions: [...existing, ...added] }),
  })
  if (!write.ok) {
    const detail = await write.text().catch(() => '')
    throw new ToolError(redact(`Napster refused agent ${agentId} (${write.status})${detail ? `: ${detail.slice(0, 200)}` : ''}.`, apiKey))
  }
  log(`${agentId} now offers ${[...existing, ...added].join(', ')}.`)
  return { added, total: existing.length + added.length }
}

export async function main(
  argv: string[],
  env: Record<string, string | undefined>,
  fetchImpl: typeof fetch = fetch,
  log: (line: string) => void = console.log,
): Promise<number> {
  let args
  try {
    args = parseArgs(argv)
  } catch (error) {
    log((error as Error).message)
    return 1
  }
  if (args.dryRun) {
    for (const definition of TOOL_DEFINITIONS) log(`${definition.name}: ${JSON.stringify(body(definition))}`)
    return 0
  }
  const key = env.NAPSTER_API_KEY?.trim()
  if (!key) {
    log('NAPSTER_API_KEY is not set. Add it to .env or the environment.')
    return 1
  }
  try {
    const published = await publishTools(key, (line) => {
      if (!args.json) log(line)
    }, fetchImpl)
    for (const agentId of args.agents) {
      await attachToAgent(key, agentId, published.map((tool) => tool.id), (line) => {
        if (!args.json) log(line)
      }, fetchImpl)
    }
    if (args.json) log(JSON.stringify(published, null, 2))
    else {
      const ids = published.map((tool) => tool.id)
      if (readToolIds(ids.join(',')).length !== ids.length) {
        log('Warning: a returned id did not look like a Napster id; check the output above.')
      }
      log(`\nTools live on the agent. Pass --agent <id> to attach them to an agent the app signs people into.`)
    }
    return 0
  } catch (error) {
    log(error instanceof Error ? redact(error.message, key) : 'Could not publish the tools.')
    return 1
  }
}

if (import.meta.main) {
  process.exit(await main(process.argv.slice(2), process.env))
}
