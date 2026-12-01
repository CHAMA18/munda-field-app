import type { DistrictAccount } from './rosterStore'
import { readRound } from './roundStore'
import { listClinicQueue, listCompletedHouseholds, type DistrictEnv } from './store'
import { createProposal, readToolUsage, rememberToolEvent, toolDay } from './assistantStore'

/**
 * The tools the assistant may call, and the one place they run on the server.
 *
 * Phase one is read-only: the same `list_today_visits` the browser answers today
 * can also be answered here, so a later write tool has a shape to copy. Nothing
 * in this file writes; a tool that would is refused by `risk`.
 *
 * A tool never trusts its arguments for identity. The account comes from the
 * caller's signed-in roster row, and every row it returns is derived from that
 * worker's own assignment.
 */

export type AssistantToolName = 'list_today_visits' | 'list_open_referrals' | 'acknowledge_referral'

/** What a tool may do, in order of how much review it needs. */
export type ToolRisk = 'read' | 'draft' | 'write' | 'destructive'

export interface AssistantToolContext {
  env: DistrictEnv
  account: DistrictAccount
  /** Napster's call id: the idempotency key for anything that writes. */
  callId: string
  /** The user message this call belongs to; the per-turn cap counts within it. */
  turnId: string
  /** Whatever the model put in the call; validated per tool, never trusted. */
  arguments: Record<string, unknown>
}

export type AssistantToolOutcome =
  | { ok: true; result: string; proposalId?: string }
  | { ok: false; error: string; status: 400 | 403 | 404 | 409 | 501 }

export interface AssistantToolDefinition {
  name: AssistantToolName
  description: string
  risk: ToolRisk
  /** The roles allowed to call it at all; anything else is refused. */
  roles: DistrictAccount['role'][]
  run(context: AssistantToolContext): Promise<AssistantToolOutcome>
}

/** The string the model hears when the round has no visits on it. */
const EMPTY_ROUND = 'No visits are on the round today'

/** The line the agent may repeat, and the limit on what it may claim. */
function roundResult(rows: string[]): string {
  return `Today's round — ${rows.length ? rows.join('; ') : EMPTY_ROUND}. ` +
    'Names stay on the worker\'s device, so refer to homes by reference.'
}

/**
 * One row per scheduled visit: the reference, the village and the reason. The
 * completed state is included only when the district actually knows it; a demo
 * deployment without D1 does not, and guessing would be a lie to the model.
 */
export async function listTodayVisits(context: AssistantToolContext): Promise<AssistantToolOutcome> {
  const { account, env } = context
  if (account.role !== 'worker') {
    return {
      ok: false,
      status: 403,
      error: 'That tool returns the signed-in field worker\'s own round.',
    }
  }
  const round = await readRound(env, account.clinicId, account.workerId)
  const completed = await listCompletedHouseholds(env, account.clinicId, account.workerId)
  const byId = new Map(round.households.map((household) => [household.id, household]))
  const rows = round.schedule.flatMap((slot, index) => {
    const household = byId.get(slot.householdId)
    if (!household) return []
    const done = completed === null ? '' : completed.includes(household.id) ? ', done' : ', not done'
    return [`v${index + 1}: ${household.village.slice(0, 80)}, ${slot.reason}${done}`]
  })
  return { ok: true, result: roundResult(rows) }
}

/** Napster item ids are uuid-ish; the queue's own ids are short slugs. */
const REFERRAL_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/

/**
 * The desk's first write, and still not a write: it files a proposal.
 *
 * Applying it is a separate, human act (`/api/clinic/assistant/proposals/:id`
 * approve), which records through `recordClinicAction` — the same path the
 * desk's own Acknowledge button uses, so the audit row is identical.
 */
export async function acknowledgeReferral(context: AssistantToolContext): Promise<AssistantToolOutcome> {
  const { account, env, callId } = context
  const args = context.arguments
  if (account.role !== 'clinic') {
    return { ok: false, status: 403, error: 'Only the clinic desk can acknowledge a referral.' }
  }
  const referralId = typeof args.referralId === 'string' ? args.referralId.trim() : ''
  const note = typeof args.note === 'string' ? args.note.trim().slice(0, 600) : ''
  if (!referralId || !REFERRAL_ID.test(referralId)) {
    return { ok: false, status: 400, error: 'Name the referral to acknowledge, such as R-1234.' }
  }
  if (note.length < 3) {
    return {
      ok: false,
      status: 400,
      error: 'An acknowledgement needs a short note on the record, in the nurse\'s words.',
    }
  }

  // The queue is the authority: a referral from another clinic is not a refusal
  // the model can argue with, it is simply not here.
  const queue = await listClinicQueue(env, account.clinicId)
  const referral = queue.referrals.find((item) => item.id === referralId)
  if (!referral) {
    return { ok: false, status: 404, error: 'That referral is not in this clinic\'s queue.' }
  }
  if (referral.stage === 'acknowledged' || referral.stage === 'arrived') {
    return {
      ok: false,
      status: 409,
      error: 'That referral already has an acknowledgement on the record.',
    }
  }

  const proposal = await createProposal(env, {
    callId,
    clinicId: account.clinicId,
    accountEmail: account.email,
    accountName: account.name,
    tool: 'acknowledge_referral',
    targetId: referralId,
    note,
  })
  return {
    ok: true,
    proposalId: proposal.id,
    result: `Proposed: acknowledge ${referralId} with the note "${note}". ` +
      'It waits for the desk to approve it, so nothing is on the record yet. ' +
      'Tell the nurse it is ready to approve, and do not say it is saved.',
  }
}

/** The most rows one answer carries; the rest are counted, not dropped silently. */
const OPEN_LIMIT = 12

/**
 * How long a referral has waited, in the few characters a sentence can hold.
 *
 * Read from the moment the desk received it, which is what it can act on; a
 * referral it has not seen yet has no age to report.
 */
export function referralAge(iso: string | null, now: number): string {
  const at = iso ? Date.parse(iso) : Number.NaN
  if (!Number.isFinite(at)) return 'age unknown'
  const minutes = Math.max(0, Math.floor((now - at) / 60_000))
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes}m old`
  const hours = Math.floor(minutes / 60)
  if (hours < 48) return `${hours}h old`
  return `${Math.floor(hours / 24)}d old`
}

/** When a referral started waiting; anything unreadable sorts last. */
function waitedSince(referral: { receivedAt: string | null; createdAt: string | null }): number {
  const at = Date.parse(referral.receivedAt ?? referral.createdAt ?? '')
  return Number.isFinite(at) ? at : Number.POSITIVE_INFINITY
}

/**
 * The desk's read: what is still waiting in this clinic's queue.
 *
 * A referral stays open until the woman arrives, so `acknowledged` is open too —
 * the stage says how far the desk has got, and hiding those rows would hide the
 * ones the desk still has to act on. Each row carries the queue's own id, because
 * that is the reference `acknowledge_referral` takes, and no household label or
 * note: the model does not need a name to talk about a referral.
 */
export async function listOpenReferrals(context: AssistantToolContext): Promise<AssistantToolOutcome> {
  const { account, env } = context
  if (account.role !== 'clinic') {
    return { ok: false, status: 403, error: 'Only the clinic desk can read the referral queue.' }
  }
  const queue = await listClinicQueue(env, account.clinicId)
  const now = Date.now()
  const open = queue.referrals
    .filter((referral) => referral.stage !== 'arrived')
    .sort((a, b) => waitedSince(a) - waitedSince(b))
  if (!open.length) return { ok: true, result: 'No referrals are open in this clinic\'s queue.' }

  const rows = open.slice(0, OPEN_LIMIT).map((referral) =>
    `${referral.id}: ${referral.stage}, ${referral.urgency}, ` +
    `${referral.village || 'village not recorded'}, ${referralAge(referral.receivedAt ?? referral.createdAt, now)}`)
  const more = open.length - rows.length
  return {
    ok: true,
    result: `Open referrals — ${rows.join('; ')}${more > 0 ? `; and ${more} more` : ''}. ` +
      `${open.length} open. The id before each colon is the reference acknowledge_referral takes.`,
  }
}

export const ASSISTANT_TOOL_REGISTRY: Record<AssistantToolName, AssistantToolDefinition> = {
  list_today_visits: {
    name: 'list_today_visits',
    description: 'List the visits on the field worker\'s round today, by reference, village and visit reason.',
    risk: 'read',
    roles: ['worker'],
    run: listTodayVisits,
  },
  list_open_referrals: {
    name: 'list_open_referrals',
    description: 'List the referrals still open in the clinic queue, by reference, stage, urgency, village and age.',
    risk: 'read',
    roles: ['clinic'],
    run: listOpenReferrals,
  },
  acknowledge_referral: {
    name: 'acknowledge_referral',
    description: 'Propose acknowledging a referral in the clinic queue, with the note that goes on the record.',
    risk: 'write',
    roles: ['clinic'],
    run: (context) => acknowledgeReferral(context),
  },
}

export function assistantTool(name: string): AssistantToolDefinition | null {
  return Object.prototype.hasOwnProperty.call(ASSISTANT_TOOL_REGISTRY, name)
    ? ASSISTANT_TOOL_REGISTRY[name as AssistantToolName]
    : null
}

/**
 * The executor's budget.
 *
 * Four calls is enough to look something up, act on it and check the result, and
 * it stops a loop from spending a whole session in one reply. The daily ceiling
 * is the backstop for a client that keeps opening new turns: four calls across
 * fifty turns is a long conversation, not a runaway one.
 */
export const TURN_TOOL_LIMIT = 4
export const DAILY_TOOL_LIMIT = 200

/** A turn is one user message; the client mints the id, and it must be one token. */
const TURN_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/

/**
 * Runs one tool call for one account.
 *
 * The response body carries `result` — the exact string to send back to the
 * model over `send_function_output`, which drops an object to `{}`. A refusal
 * travels the same way, as text, so the agent can tell the worker why.
 *
 * The caps are checked before the tool runs and fail closed: a call over budget
 * is not executed, and a district that cannot count is not asked to run one.
 */
export async function executeAssistantTool(
  name: string,
  context: AssistantToolContext,
): Promise<{ status: number; body: { ok: true; result: string; proposalId?: string } | { ok: false; error: string } }> {
  const tool = assistantTool(name)
  if (!tool) {
    return { status: 404, body: { ok: false, error: `There is no tool called ${name}.` } }
  }
  if (tool.risk === 'draft' || tool.risk === 'destructive') {
    // Drafts still run in the browser; destructive actions are never model-initiated.
    return { status: 501, body: { ok: false, error: `${tool.name} cannot run on the district.` } }
  }
  if (tool.risk === 'write' && !context.callId) {
    return { status: 400, body: { ok: false, error: `${tool.name} needs a call id.` } }
  }
  if (!tool.roles.includes(context.account.role)) {
    return {
      status: 403,
      body: { ok: false, error: `The ${context.account.role} role cannot call ${tool.name}.` },
    }
  }
  // Without a turn there is nothing to count against, so the call does not run.
  if (!TURN_ID.test(context.turnId)) {
    return {
      status: 400,
      body: { ok: false, error: 'A tool call needs the turn it belongs to, so the district did not run it.' },
    }
  }
  let usage
  try {
    usage = await readToolUsage(context.env, {
      accountEmail: context.account.email,
      day: toolDay(),
      turnId: context.turnId,
    })
  } catch {
    // Failing closed: a district that cannot count cannot promise the caps.
    return { status: 503, body: { ok: false, error: `${tool.name} is temporarily unavailable.` } }
  }
  if (usage.turn >= TURN_TOOL_LIMIT) {
    return {
      status: 429,
      body: {
        ok: false,
        error: `This turn has used its ${TURN_TOOL_LIMIT} tool calls, so the district did not run another. ` +
          'Answer with what you already have, and ask the worker to send a new message if they need more.',
      },
    }
  }
  if (usage.day >= DAILY_TOOL_LIMIT) {
    return {
      status: 429,
      body: {
        ok: false,
        error: `This account has used its ${DAILY_TOOL_LIMIT} tool calls for today, so the district did not run another. ` +
          'Answer with what you already have, and tell the worker the limit resets tomorrow.',
      },
    }
  }
  try {
    // Counted before it runs: a call that then fails still spent the district's
    // time, and a meter that only counts successes can be looped for free.
    await rememberToolEvent(context.env, {
      callId: context.callId || crypto.randomUUID(),
      accountEmail: context.account.email,
      day: toolDay(),
      turnId: context.turnId,
      tool: tool.name,
      at: new Date().toISOString(),
    })
    const outcome = await tool.run(context)
    return outcome.ok
      ? { status: 200, body: { ok: true, result: outcome.result, ...(outcome.proposalId ? { proposalId: outcome.proposalId } : {}) } }
      : { status: outcome.status, body: { ok: false, error: outcome.error } }
  } catch {
    return { status: 503, body: { ok: false, error: `${tool.name} is temporarily unavailable.` } }
  }
}
