import { describe, expect, test } from 'bun:test'
import { AttachError, attachKnowledge, main, NAPSTER_BASE, parseAttachArgs, type AttachConfig, type FetchLike } from '../scripts/attach-assistant-knowledge'

/**
 * The knowledge attach script, without a live Napster key.
 *
 * These tests pin the request shapes (create, upload, channel PUT), the flag
 * parsing, the dry run that touches nothing, and the two failures an operator
 * actually hits: a file Napster cannot fetch, and a channel that refuses the
 * attach.
 */

const key = 'napster-test-key-value'
const env = { NAPSTER_API_KEY: key }

const baseArgs = ['--origin', 'https://munda.example.org/', '--agent', 'agent_video', '--agent', 'agent_chat']

function config(overrides: Partial<AttachConfig> = {}): AttachConfig {
  const parsed = parseAttachArgs(baseArgs, env)
  if (!parsed.ok) throw new Error(parsed.error)
  return { ...parsed.config, ...overrides }
}

type Call = { url: string; init: RequestInit }

function stub(routes: (call: Call) => Response | Promise<Response>) {
  const calls: Call[] = []
  const fetchImpl: FetchLike = async (url, init) => {
    const call = { url, init }
    calls.push(call)
    return routes(call)
  }
  return { calls, fetchImpl }
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

describe('flags', () => {
  test('the origin is normalised into the public markdown URL', () => {
    const parsed = parseAttachArgs(baseArgs, env)
    if (!parsed.ok) throw new Error(parsed.error)
    expect(parsed.config.sourceUrl).toBe('https://munda.example.org/knowledge/munda-assistant.md')
    expect(parsed.config.agents).toEqual(['agent_video', 'agent_chat'])
    expect(parsed.config.channels).toEqual(['webrtc', 'websocket'])
    expect(parsed.config.knowledgeBaseId).toBeNull()
    expect(parsed.config.dryRun).toBe(false)
    expect(parsed.config.skipUpload).toBe(false)
  })

  test('agents fall back to the environment, deduplicated, and channels are repeatable', () => {
    const parsed = parseAttachArgs(
      ['--url', 'https://cdn.example.org/munda.md', '--channel', 'webrtc', '--kb', 'kb_123', '--dry-run', '--skip-upload'],
      { NAPSTER_API_KEY: key, NAPSTER_VIDEO_AGENT_ID: 'agent_video', NAPSTER_AGENT_ID: 'agent_video' },
    )
    if (!parsed.ok) throw new Error(parsed.error)
    expect(parsed.config.agents).toEqual(['agent_video'])
    expect(parsed.config.channels).toEqual(['webrtc'])
    expect(parsed.config.sourceUrl).toBe('https://cdn.example.org/munda.md')
    expect(parsed.config.knowledgeBaseId).toBe('kb_123')
    expect(parsed.config.dryRun).toBe(true)
    expect(parsed.config.skipUpload).toBe(true)
  })

  test('--skip-upload without an existing collection is refused', () => {
    const parsed = parseAttachArgs([...baseArgs, '--skip-upload'], env)
    expect(parsed.ok).toBe(false)
    if (!parsed.ok) expect(parsed.error).toContain('--skip-upload needs an existing collection')
  })

  test('the knowledge base id can come from the environment', () => {
    const parsed = parseAttachArgs(baseArgs, { ...env, NAPSTER_KNOWLEDGE_BASE_ID: 'kb_env' })
    if (!parsed.ok) throw new Error(parsed.error)
    expect(parsed.config.knowledgeBaseId).toBe('kb_env')
  })

  test('missing key, URL, agents and a bad URL are refused before any request', () => {
    for (const [argv, environment, message] of [
      [baseArgs, {}, 'NAPSTER_API_KEY'],
      [['--agent', 'a'], env, '--origin'],
      [['--origin', 'https://munda.example.org'], env, '--agent'],
      [['--url', 'ftp://example.org/munda.md', '--agent', 'a'], env, 'http(s)'],
      [['--url', 'not a url', '--agent', 'a'], env, 'valid URL'],
    ] as const) {
      const parsed = parseAttachArgs([...argv], environment)
      expect(parsed.ok).toBe(false)
      if (!parsed.ok) expect(parsed.error).toContain(message)
    }
  })
})

describe('dry run', () => {
  test('plans every step and makes no request', async () => {
    const { calls, fetchImpl } = stub(() => json({}))
    const lines: string[] = []
    const report = await attachKnowledge({ ...config(), dryRun: true }, fetchImpl, (line) => lines.push(line))

    expect(report.ok).toBe(true)
    expect(calls).toHaveLength(0)
    expect(lines.join('\n')).toContain('would create a knowledge base')
    expect(lines.join('\n')).toContain('would upload https://munda.example.org/knowledge/munda-assistant.md')
    expect(lines.join('\n')).toContain('would attach <new> to agent_video/webrtc')
    expect(lines.join('\n')).toContain('would attach <new> to agent_chat/websocket')
  })

  test('an existing collection is reused in the plan, and --skip-upload is respected', async () => {
    const { calls, fetchImpl } = stub(() => json({}))
    const lines: string[] = []
    const report = await attachKnowledge(
      { ...config(), dryRun: true, knowledgeBaseId: 'kb_123', skipUpload: true },
      fetchImpl,
      (line) => lines.push(line),
    )
    expect(report.ok).toBe(true)
    expect(calls).toHaveLength(0)
    expect(lines.join('\n')).toContain('would reuse knowledge base kb_123')
    expect(lines.join('\n')).toContain('would skip the file upload')
    expect(lines.join('\n')).toContain('would attach kb_123 to agent_video/webrtc')
  })
})

describe('requests', () => {
  test('create, upload, then one PUT per agent channel — in that order', async () => {
    const { calls, fetchImpl } = stub(({ url }) => {
      if (url === `${NAPSTER_BASE}/knowledge-bases`) return json({ id: 'kb_new', name: 'Munda assistant knowledge' })
      if (url.endsWith('/knowledge-bases/kb_new/files')) return json({ id: 'file_1', originalName: 'munda-assistant.md' })
      return json({ id: 'channel_1' })
    })

    const report = await attachKnowledge(config(), fetchImpl)
    expect(report.ok).toBe(true)
    expect(report.knowledgeBaseId).toBe('kb_new')

    expect(calls.map((call) => [call.init.method, call.url.replace(NAPSTER_BASE, '')])).toEqual([
      ['POST', '/knowledge-bases'],
      ['POST', '/knowledge-bases/kb_new/files'],
      ['PUT', '/agents/agent_video/channels/webrtc'],
      ['PUT', '/agents/agent_video/channels/websocket'],
      ['PUT', '/agents/agent_chat/channels/webrtc'],
      ['PUT', '/agents/agent_chat/channels/websocket'],
    ])

    const [create, upload, ...attaches] = calls
    expect(JSON.parse(String(create.init.body))).toEqual({
      name: 'Munda assistant knowledge',
      provider: 'azureOpenAI',
      tags: { app: 'munda' },
    })
    expect(JSON.parse(String(upload.init.body))).toEqual({
      url: 'https://munda.example.org/knowledge/munda-assistant.md',
    })
    for (const attach of attaches) {
      expect(JSON.parse(String(attach.init.body))).toEqual({ knowledgeBaseId: 'kb_new' })
      expect(new Headers(attach.init.headers).get('X-Api-Key')).toBe(key)
      expect(new Headers(attach.init.headers).get('content-type')).toBe('application/json')
    }
  })

  test('an existing collection skips creation', async () => {
    const { calls, fetchImpl } = stub(() => json({ id: 'file_1' }))
    const report = await attachKnowledge({ ...config(), knowledgeBaseId: 'kb_env' }, fetchImpl)
    expect(report.ok).toBe(true)
    expect(calls.some((call) => call.url === `${NAPSTER_BASE}/knowledge-bases`)).toBe(false)
    expect(calls[0].url).toBe(`${NAPSTER_BASE}/knowledge-bases/kb_env/files`)
  })
})

describe('failures', () => {
  test('a refused upload stops the run, names the URL and attaches nothing', async () => {
    const { calls, fetchImpl } = stub(({ url }) => {
      if (url === `${NAPSTER_BASE}/knowledge-bases`) return json({ id: 'kb_new' })
      return json({ detail: 'url is not reachable' }, 404)
    })

    const attempt = attachKnowledge(config(), fetchImpl)
    await expect(attempt).rejects.toBeInstanceOf(AttachError)
    await expect(attempt).rejects.toThrow(/could not be uploaded \(404: url is not reachable\)/)
    await expect(attempt).rejects.toThrow(/https:\/\/munda\.example\.org\/knowledge\/munda-assistant\.md/)
    await expect(attempt).rejects.toThrow(/Nothing was attached/)
    expect(calls.map((call) => call.init.method)).toEqual(['POST', 'POST'])
  })

  test('the CLI exits 1 on a refused upload, without printing the key', async () => {
    const { fetchImpl } = stub(({ url }) => (
      url === `${NAPSTER_BASE}/knowledge-bases` ? json({ id: 'kb_new' }) : json({ detail: 'not found' }, 404)
    ))
    const errors: string[] = []
    const original = console.error
    const originalLog = console.log
    console.error = (message: string) => { errors.push(String(message)) }
    console.log = () => {}
    try {
      const code = await main(['--origin', 'https://munda.example.org', '--agent', 'agent_video'], env, fetchImpl)
      expect(code).toBe(1)
    } finally {
      console.error = original
      console.log = originalLog
    }
    const output = errors.join('\n')
    expect(output).toContain('The knowledge file could not be uploaded')
    expect(output).not.toContain(key)
  })

  test('a key echoed by Napster is redacted from the report', async () => {
    const { fetchImpl } = stub(() => json({ detail: `invalid api key ${key}` }, 403))
    const attempt = attachKnowledge(config(), fetchImpl)
    await expect(attempt).rejects.toThrow(/invalid api key \[redacted\]/)
    await expect(attempt).rejects.not.toThrow(new RegExp(key))
  })

  test('a channel that refuses is reported and makes the run fail', async () => {
    const { fetchImpl } = stub(({ url }) => {
      if (url === `${NAPSTER_BASE}/knowledge-bases`) return json({ id: 'kb_new' })
      if (url.endsWith('/files')) return json({ id: 'file_1' })
      if (url.includes('agent_chat')) return json({ detail: 'agent not found' }, 404)
      return json({ id: 'channel_1' })
    })
    const report = await attachKnowledge(config(), fetchImpl)
    expect(report.ok).toBe(false)
    expect(report.error).toContain('agent_chat/webrtc (404: agent not found)')
    expect(report.error).toContain('2 channel(s) did not attach')
    expect(report.error).not.toContain(key)
  })

  test('a refused API key surfaces as a clear failure', async () => {
    const { fetchImpl } = stub(() => json({ detail: 'invalid api key' }, 403))
    const attempt = attachKnowledge(config(), fetchImpl)
    await expect(attempt).rejects.toThrow(/could not be created \(403: invalid api key\)/)
  })
})
