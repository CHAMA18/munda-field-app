import { describe, expect, test } from 'bun:test'
import { attachToAgent, main, parseArgs, publishTools, TOOL_DEFINITIONS, ToolError } from '../scripts/attach-assistant-tools'

type Call = { url: string; method: string; body?: unknown }

function stubFetch(handlers: { list?: unknown; status?: number; body?: unknown }) {
  const calls: Call[] = []
  const impl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    calls.push({ url, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : undefined })
    const status = handlers.status ?? 200
    const payload = url.includes('/functions?') ? handlers.list ?? { items: [] } : handlers.body ?? { id: 'new-id' }
    return new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
  return { calls, impl }
}

const KEY = 'test-key'

describe('publishing tools', () => {
  test('creates each tool when none exist', async () => {
    const { calls, impl } = stubFetch({ list: { items: [] }, body: { id: 'id-1' } })
    const published = await publishTools(KEY, () => {}, impl)
    expect(published).toHaveLength(TOOL_DEFINITIONS.length)
    expect(published.every((tool) => tool.created)).toBe(true)
    const posts = calls.filter((call) => call.method === 'POST')
    expect(posts).toHaveLength(TOOL_DEFINITIONS.length)
    expect(posts[0].body).toMatchObject({ flow: 'implicit', data: { name: 'list_today_visits' } })
  })

  test('updates an existing tool in place instead of duplicating it', async () => {
    const list = { items: [{ id: 'existing-1', data: { name: 'draft_visit_note' } }] }
    const { calls, impl } = stubFetch({ list, body: { id: 'existing-1' } })
    const published = await publishTools(KEY, () => {}, impl)
    const note = published.find((tool) => tool.name === 'draft_visit_note')
    expect(note).toEqual({ name: 'draft_visit_note', id: 'existing-1', created: false })
    expect(calls.some((call) => call.method === 'PUT' && call.url.endsWith('/functions/existing-1'))).toBe(true)
    expect(calls.filter((call) => call.method === 'POST')).toHaveLength(TOOL_DEFINITIONS.length - 1)
  })

  test('a refusal stops the run and never echoes the key', async () => {
    const { impl } = stubFetch({ list: { items: [] }, status: 403, body: { detail: `bad key ${KEY}` } })
    let message = ''
    try {
      await publishTools(KEY, () => {}, impl)
    } catch (error) {
      message = (error as ToolError).message
    }
    expect(message).toContain('403')
    expect(message).not.toContain(KEY)
  })
})

describe('attaching to an agent', () => {
  const agent = {
    id: 'a1', companionId: 'c1', name: 'Munda', language: 'en', voiceId: 'v1',
    functions: ['search_approved_knowledge'], faqCollections: ['faq1'],
    providerSettings: { temperature: 0.4 }, mode: 'conversation', tags: { product: 'munda' },
  }
  function agentFetch() {
    const writes: { url: string; body: any }[] = []
    const impl = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      if (init?.method === 'PATCH') {
        writes.push({ url, body: JSON.parse(String(init.body)) })
        return new Response(JSON.stringify({ ok: true }), { status: 200 })
      }
      return new Response(JSON.stringify(agent), { status: 200 })
    }) as typeof fetch
    return { writes, impl }
  }

  test('merges the tools into the agent and touches nothing else', async () => {
    const { writes, impl } = agentFetch()
    const result = await attachToAgent(KEY, 'a1', ['draft_visit_note'], () => {}, impl)
    expect(result).toEqual({ added: ['draft_visit_note'], total: 2 })
    expect(writes[0]).toMatchObject({ url: expect.stringContaining('/agents/a1'), body: {
      functions: ['search_approved_knowledge', 'draft_visit_note'],
    } })
    expect(Object.keys(writes[0].body)).toEqual(['functions'])
  })

  test('a second run writes nothing', async () => {
    const { writes, impl } = agentFetch()
    const result = await attachToAgent(KEY, 'a1', ['search_approved_knowledge'], () => {}, impl)
    expect(result.added).toEqual([])
    expect(writes).toHaveLength(0)
  })
})

describe('the command line', () => {
  test('accepts the documented flags and refuses anything else', () => {
    expect(parseArgs(['--dry-run', '--json'])).toEqual({ dryRun: true, json: true, agents: [] })
    expect(parseArgs(['--agent', 'a1', '--agent', 'a2']).agents).toEqual(['a1', 'a2'])
    expect(() => parseArgs(['--agent'])).toThrow(ToolError)
    expect(() => parseArgs(['--nope'])).toThrow(ToolError)
  })

  test('a dry run prints the definitions and makes no request', async () => {
    const lines: string[] = []
    const code = await main(['--dry-run'], { NAPSTER_API_KEY: KEY }, (() => {
      throw new Error('should not fetch')
    }) as unknown as typeof fetch, (line) => lines.push(line))
    expect(code).toBe(0)
    expect(lines.join('\n')).toContain('list_today_visits')
  })

  test('a missing key is refused before any request', async () => {
    const lines: string[] = []
    const code = await main([], {}, (() => {
      throw new Error('should not fetch')
    }) as unknown as typeof fetch, (line) => lines.push(line))
    expect(code).toBe(1)
    expect(lines[0]).toContain('NAPSTER_API_KEY')
  })
})
