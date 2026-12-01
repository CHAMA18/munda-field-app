import type { IconName } from '../components/Icon'
import type { GuidanceItem } from '../types'

/**
 * Pictograms for the danger signs, per the low-literacy brief: a picture is
 * faster than a sentence at a doorway. The map lives on the client on
 * purpose — packs are signed and hash-verified, so their ids are keys into a
 * client map, not fields in the pack. An unknown id simply has no picture.
 */
const BY_ID: Record<string, IconName> = {
  // Toggles
  breathingFast: 'lungs',
  fastBreathing: 'lungs',
  convulsion: 'fit',
  bloodInStool: 'drop',
  // Pregnancy flags
  bleeding: 'drop',
  swelling: 'hand',
  headacheVision: 'eye',
  fever: 'thermo',
  reducedMovement: 'pause',
  waterBroken: 'warning',
  // Feeding choices
  poorly: 'cup',
  'not-at-all': 'cup',
  'not-eating': 'cup',
  unable: 'cup',
  // Temperature choices
  hot: 'thermo',
  cold: 'thermo',
  // Cord choices
  redness: 'warning',
  pus: 'warning',
  // Yellow skin
  palms: 'sun',
}

export function pictogramFor(id: string): IconName | undefined {
  return BY_ID[id]
}

/**
 * Guidance cards are keyed by rule id, not by field id, so match the topic in
 * the id. Emergency guidance always gets a picture, even an unmatched one.
 */
const RULE_TOPICS: [RegExp, IconName][] = [
  [/convulsion/, 'fit'],
  [/blood|bleeding/, 'drop'],
  [/breathing/, 'lungs'],
  [/fever|col[d]/, 'thermo'],
  [/feed|drink|eat/, 'cup'],
  [/jaundice/, 'sun'],
  [/swell/, 'hand'],
  [/headache|vision/, 'eye'],
  [/water/, 'warning'],
]

export function pictogramForRule(ruleId: string, tone: GuidanceItem['tone']): IconName | undefined {
  for (const [pattern, icon] of RULE_TOPICS) {
    if (pattern.test(ruleId)) return icon
  }
  return tone === 'emergency' || tone === 'referral' ? 'warning' : undefined
}
