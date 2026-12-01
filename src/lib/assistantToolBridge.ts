import { districtUrl } from './api'
import type { AssistantToolCall } from './assistantTools'

/**
 * Runs one assistant tool call on the district.
 *
 * The socket that delivers a call cannot execute anything: answering it only
 * tells the agent what happened. So every call the device does not answer itself
 * is posted to `POST /api/assistant/tools/:name`, where the registry decides
 * whether this account may run it and returns one string. That string travels
 * back untouched — a refusal is already written for the agent to repeat, and
 * `send_function_output` arrives at the model as `{}` when given an object.
 *
 * Drafts never come here: they are composed and saved inside the vault.
 *
 * The token is passed in rather than read here, so this module stays free of the
 * Firebase SDK and can be tested without it, the way `clinic.ts` is.
 */

/** What the caller should send back to the agent. */
export type DistrictToolRun =
  /** The district answered; `output` is the sentence for the model. */
  | { kind: 'answer'; output: string }
  /** The district could not be asked, so the tool did not run. */
  | { kind: 'unavailable' }

export async function runDistrictTool(
  call: AssistantToolCall,
  token: string,
  /** The user message this call belongs to; the district caps calls per turn. */
  turnId: string,
  signal?: AbortSignal,
): Promise<DistrictToolRun> {
  let response: Response
  try {
    response = await fetch(districtUrl(`/api/assistant/tools/${encodeURIComponent(call.name)}`), {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify({ callId: call.callId, turnId, arguments: call.arguments }),
      cache: 'no-store',
      signal,
    })
  } catch (cause) {
    // The chat ended while the call was in flight: there is nobody to answer.
    if (signal?.aborted) throw cause
    return { kind: 'unavailable' }
  }

  const body = await response.json().catch(() => null) as
    | { result?: unknown; error?: unknown }
    | null
  if (response.ok) {
    return typeof body?.result === 'string' && body.result.trim()
      ? { kind: 'answer', output: body.result }
      : { kind: 'unavailable' }
  }
  // A 4xx is the district's own refusal, written for the agent to repeat.
  if (response.status >= 400 && response.status < 500) {
    return {
      kind: 'answer',
      output: typeof body?.error === 'string' && body.error.trim()
        ? body.error
        : `The district refused ${call.name}.`,
    }
  }
  return { kind: 'unavailable' }
}
