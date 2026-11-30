import type { Escalation, Referral, VisitReason, VisitRecord } from '../types'
import { buildCaseSummary, describeAge } from './engine'
import { wireAnswers } from './privacy'
import type {
  SyncEscalationPayload,
  SyncReferralPayload,
  SyncRequest,
  SyncVisitPayload,
} from './api'

/**
 * The one place a device turns its local records into something the district may
 * see. Household names, villages and landmarks are deliberately absent: the
 * payload carries the household id and the receiving clinic resolves the rest
 * from its own household list. Free-text answers stay on the device:
 * `wireAnswers` keeps only the protocol's structured fields.
 *
 * Keep it that way — do not add a label, a village or a landmark field here
 * without changing the privacy test alongside it.
 */

export interface PayloadInput {
  workerId: string
  clinicId: string
  batchId: string
  clientTime: string
  visits: VisitRecord[]
  referrals: Referral[]
  escalations: Escalation[]
  /** The visit's reason, used to shape a second opinion on the server. */
  reasonForVisit?: (visitId: string) => VisitReason | undefined
}

export function buildSyncPayload(input: PayloadInput): SyncRequest {
  const {
    workerId,
    clinicId,
    batchId,
    clientTime,
    visits,
    referrals,
    escalations,
    reasonForVisit,
  } = input

  return {
    workerId,
    clinicId,
    clientTime,
    batchId,
    visits: visits.map((visit): SyncVisitPayload => {
      // The note stays on the device; the summary is built from what may travel.
      const answers = wireAnswers(visit.reason, visit.answers)
      return {
        id: visit.id,
        householdId: visit.householdId,
        reason: visit.reason,
        completedAt: visit.completedAt ?? clientTime,
        answers,
        guidance: visit.guidance.map((item) => item.ruleId),
        ...(visit.protocolVersion ? { protocolVersion: visit.protocolVersion } : {}),
        ...(typeof visit.packVerified === 'boolean' ? { packVerified: visit.packVerified } : {}),
        // One flag, no identity: the clinic needs to know this home was not on
        // the round it assigned, not who lives there.
        ...(visit.walkIn ? { walkIn: true } : {}),
        summary:
          visit.guidance.length > 0
            ? buildCaseSummary({
                reason: visit.reason,
                answers,
                guidance: visit.guidance,
                ageLabel: describeAge(visit.reason, answers),
              })
            : '',
      }
    }),
    referrals: referrals.map(
      (referral): SyncReferralPayload => ({
        id: referral.id,
        visitId: referral.visitId,
        householdId: referral.householdId,
        distanceKm: referral.distanceKm,
        dangerSign: referral.dangerSign,
        urgency: referral.urgency,
        note: referral.note,
        createdAt: referral.createdAt,
      }),
    ),
    escalations: escalations.map(
      (escalation): SyncEscalationPayload => ({
        id: escalation.id,
        visitId: escalation.visitId,
        householdId: escalation.householdId,
        summary: escalation.summary,
        flags: escalation.flags,
        createdAt: escalation.createdAt,
        reason: reasonForVisit?.(escalation.visitId),
      }),
    ),
  }
}
