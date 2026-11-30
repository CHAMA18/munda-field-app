import { describe, expect, test } from 'bun:test'
import { main, parseArgs, publishTools, TOOL_DEFINITIONS, ToolError } from '../scripts/attach-assistant-tools'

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

describe('the command line', () => {
  test('accepts the documented flags and refuses anything else', () => {
    expect(parseArgs(['--dry-run', '--json'])).toEqual({ dryRun: true, json: true })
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
