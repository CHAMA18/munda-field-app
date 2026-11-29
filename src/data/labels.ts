import type { VisitReason } from '../types'

/**
 * The worker-facing name of each visit type. This is interface copy, not data
 * about a household: it is the same for every district and every round.
 */
export const REASON_LABEL: Record<VisitReason, string> = {
  anc: 'Antenatal',
  newborn: 'Newborn',
  growth: 'Growth',
  illness: 'Sick child',
}
