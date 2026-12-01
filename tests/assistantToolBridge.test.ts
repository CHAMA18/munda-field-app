import { afterEach, describe, expect, test } from 'bun:test'
import { runDistrictTool } from '../src/lib/assistantToolBridge'
import type { AssistantToolCall } from '../src/lib/assistantTools'

/**
 * The bridge is what makes a published tool reachable from a live chat: the
 * socket only carries the call, so the call is posted to the executor and the
 * string it answers with is what the model hears.
 */

const realFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = realFetch
})

interface Sent {
  url: string
  method?: string
  authorization: string | null
  body: unknown
}

/** Answers every request with one status and body, recording what was sent. */
function record(status: number, body: unknown): Sent[] {
  const sent: Sent[] = []
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    sent.push({
      url: String(input),
      method: init?.method,
      authorization: new Headers(init?.headers).get('authorization'),
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    })
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    })
  }) as typeof fetch
  return sent
}

const call = (name: string, args: Record<string, unknown> = {}): AssistantToolCall =>
  ({ callId: 'call_1', name, arguments: args })

describe('running a tool on the district', () => {
  test('the call id, arguments and token are posted, and the result is the answer', async () => {
    const sent = record(200, {
      ok: true,
      proposalId: 'proposal-1',
      result: 'Proposed: acknowledge R-1 with the note "Called the family".',
    })
    const run = await runDistrictTool(
      call('acknowledge_referral', { referralId: 'R-1', note: 'Called the family' }),
      'id-token',
      'session-1:1',
    )
    expect(sent).toHaveLength(1)
    expect(sent[0].url).toContain('/api/assistant/tools/acknowledge_referral')
    expect(sent[0].method).toBe('POST')
    expect(sent[0].authorization).toBe('Bearer id-token')
    expect(sent[0].body).toEqual({
      callId: 'call_1',
      turnId: 'session-1:1',
      arguments: { referralId: 'R-1', note: 'Called the family' },
    })
    expect(run).toEqual({
      kind: 'answer',
      output: 'Proposed: acknowledge R-1 with the note "Called the family".',
    })
  })

  test('a refusal is the text the agent hears, not an exception', async () => {
    record(403, { ok: false, error: 'Only the clinic desk can acknowledge a referral.' })
    expect(await runDistrictTool(call('acknowledge_referral'), 'id-token', 'session-1:1')).toEqual({
      kind: 'answer',
      output: 'Only the clinic desk can acknowledge a referral.',
    })
  })

  test('an unknown tool travels by name and comes back as its refusal', async () => {
    const sent = record(404, { ok: false, error: 'There is no tool called delete everything.' })
    const run = await runDistrictTool(call('delete everything'), 'id-token', 'session-1:1')
    expect(sent[0].url).toContain('/api/assistant/tools/delete%20everything')
    expect(run).toEqual({ kind: 'answer', output: 'There is no tool called delete everything.' })
  })

  test('an unavailable district is reported as unavailable, so the tool is not claimed', async () => {
    for (const status of [500, 503]) {
      record(status, { ok: false, error: 'The district is busy.' })
      expect(await runDistrictTool(call('acknowledge_referral'), 'id-token', 'session-1:1')).toEqual({ kind: 'unavailable' })
    }
  })

  test('a district that cannot be reached at all is unavailable', async () => {
    globalThis.fetch = (async () => {
      throw new TypeError('fetch failed')
    }) as typeof fetch
    expect(await runDistrictTool(call('acknowledge_referral'), 'id-token', 'session-1:1')).toEqual({ kind: 'unavailable' })
  })

  test('an answer with no sentence is not an answer', async () => {
    record(200, { ok: true, result: '   ' })
    expect(await runDistrictTool(call('acknowledge_referral'), 'id-token', 'session-1:1')).toEqual({ kind: 'unavailable' })
  })

  test('an ended chat aborts the request instead of answering it', async () => {
    globalThis.fetch = (async () => {
      throw new DOMException('aborted', 'AbortError')
    }) as typeof fetch
    const ended = new AbortController()
    ended.abort()
    await expect(runDistrictTool(call('acknowledge_referral'), 'id-token', 'session-1:1', ended.signal)).rejects.toThrow()
  })
})
