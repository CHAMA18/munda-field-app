import type { GuidanceItem, ProtocolPack, VisitRecord } from '../types'
import { REASON_LABEL } from '../data/labels'

/**
 * A visit, written for Napster without the patient in it.
 *
 * The assistant is only useful at the clinical moment if it knows what was
 * asked and which rules fired — but the chat is third-party, so the brief
 * carries the reason, the flagged guidance and the protocol references, and
 * never a name, village, household id or phone tail. Every line it can cite
 * comes from the pack the visit was recorded under, so an answer can be checked
 * against the same rules the worker is holding.
 */

export interface AssistantBrief {
  /** The question the nurse can edit before sending. */
  text: string
  /** What grounds the answer, e.g. "Protocol 2026.11-r1". */
  groundedIn: string
  /** Rule references the guidance came from. */
  citations: string[]
}

const FLAGGED = new Set<GuidanceItem['tone']>(['emergency', 'referral'])

export function visitAssistantBrief(
  protocol: ProtocolPack,
  visit: VisitRecord,
  guidance: GuidanceItem[],
): AssistantBrief {
  const flagged = guidance.filter((item) => FLAGGED.has(item.tone))
  const citations = [...new Set(guidance.map((item) => item.protocolRef).filter(Boolean))]
  const lines = [
    `Guidance question for ${REASON_LABEL[visit.reason].toLowerCase()} (protocol ${protocol.version}).`,
    flagged.length
      ? `Flagged rules: ${flagged.map((item) => item.title).join('; ')}.`
      : 'No danger sign is flagged so far.',
    citations.length ? `Rule references: ${citations.slice(0, 4).join(', ')}.` : '',
    'What should be checked next, and when should this go to the clinic?',
  ].filter(Boolean)
  return {
    text: lines.join(' '),
    groundedIn: `Protocol ${protocol.version}`,
    citations,
  }
}
