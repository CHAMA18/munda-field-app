import { LATEST_PACK } from '../data/protocol'
import type { Answers, VisitReason } from '../types'

/**
 * The answers the district may see: the protocol's structured fields only.
 *
 * A free-text field is written by a person, and a person can type a name, a
 * village or a landmark into it. Nothing on the device can prove the text is
 * name-free, so free-text fields stay in the encrypted local record and never
 * cross the boundary. The allowlist comes from the pack, so a text field added
 * to a future form is dropped without anyone having to remember this rule.
 */
export function wireAnswers(reason: VisitReason, answers: Answers): Answers {
  const allowed = new Set(
    LATEST_PACK.sections[reason]
      .flatMap((section) => section.fields)
      .filter((field) => field.type !== 'text')
      .map((field) => field.id),
  )

  const visible: Answers = {}
  for (const [field, value] of Object.entries(answers)) {
    if (allowed.has(field)) visible[field] = value
  }
  return visible
}
