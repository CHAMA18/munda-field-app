import { describe, expect, test } from 'bun:test'
import { HOUSEHOLDS, WORKER } from './fixtures'
import { TEST_CLINIC_EMAIL, TEST_ENV, TEST_WORKER_EMAIL } from './roster'
import { LATEST_PACK } from '../src/data/protocol'
import { buildCaseSummary, describeAge, evaluateProtocol } from '../src/lib/engine'
import { buildSyncPayload } from '../src/lib/payload'
import type { Escalation, Referral, VisitRecord } from '../src/types'
import { createApp } from '../src/server/app'
import type { DistrictEnv } from '../src/server/store'

/**
 * What the district sees must not identify a household. These tests fail if a
 * label, a village, a landmark or a person's name gets added back to the wire
 * format in `src/lib/payload.ts` or into a case summary.
 */

const household = HOUSEHOLDS.find((row) => row.label.includes('Okafor'))!
const answers = { feeding: 'not-at-all', ageDays: 2, temperature: 'hot' }
const guidance = evaluateProtocol(LATEST_PACK, 'newborn', answers)

const visit: VisitRecord = {
  id: 'visit-privacy-1',
  householdId: household.id,
  reason: 'newborn',
  answers,
  guidance,
  startedAt: '2026-11-26T08:00:00.000Z',
  updatedAt: '2026-11-26T08:20:00.000Z',
  completedAt: '2026-11-26T08:21:00.000Z',
}

const referral: Referral = {
  id: 'ref-privacy-1',
  visitId: visit.id,
  householdId: household.id,
  householdLabel: household.label,
  village: household.village,
  distanceKm: household.distanceKm,
  location: `${household.houseNo} · ${household.landmark}`,
  dangerSign: 'Not feeding',
  urgency: 'immediate',
  note: 'Offer expressed breast milk by cup while transport is arranged.',
  createdAt: '2026-11-26T08:22:00.000Z',
  status: 'queued',
  syncId: 'sync-privacy-1',
}

const escalation: Escalation = {
  id: 'esc-privacy-1',
  visitId: visit.id,
  householdId: household.id,
  summary: buildCaseSummary({
    reason: 'newborn',
    answers,
    guidance,
    ageLabel: describeAge('newborn', answers),
  }),
  flags: ['Not feeding'],
  createdAt: '2026-11-26T08:23:00.000Z',
  status: 'queued',
  syncId: 'sync-privacy-2',
}

const payload = buildSyncPayload({
  workerId: WORKER.id,
  clinicId: WORKER.clinicId,
  batchId: 'batch-privacy',
  clientTime: '2026-11-26T08:30:00.000Z',
  visits: [visit],
  referrals: [referral],
  escalations: [escalation],
  reasonForVisit: () => 'newborn',
})

const wire = JSON.stringify(payload)

/** Every name in the household list, minus the generic words in a label. */
const GENERIC = new Set(['Baby', 'baby'])
const nameWords = [
  ...new Set(HOUSEHOLDS.flatMap((row) => row.label.split(/\s+/))),
].filter((word) => word.length > 3 && !GENERIC.has(word))

describe('the sync payload carries no household identity', () => {
  test('no person name from the household list reaches the wire', () => {
    expect(nameWords.length).toBeGreaterThan(5)
    for (const name of nameWords) {
      expect(wire).not.toContain(name)
    }
    expect(wire).not.toContain(WORKER.name)
  })

  test('no village, landmark or household label reaches the wire', () => {
    for (const row of HOUSEHOLDS) {
      expect(wire).not.toContain(row.label)
      expect(wire).not.toContain(row.village)
      expect(wire).not.toContain(row.landmark)
    }
  })

  test('an unassigned visit travels as a flag, never as a name', () => {
    const walkInPayload = buildSyncPayload({
      workerId: WORKER.id,
      clinicId: WORKER.clinicId,
      batchId: 'batch-privacy-walkin',
      clientTime: '2026-11-26T08:30:00.000Z',
      visits: [{ ...visit, id: 'visit-privacy-walkin', walkIn: true }],
      referrals: [],
      escalations: [],
    })
    expect(walkInPayload.visits[0].walkIn).toBe(true)
    expect(Object.keys(walkInPayload.visits[0])).not.toContain('label')
    expect(Object.keys(walkInPayload.visits[0])).not.toContain('village')
    // A visit on the round says nothing extra.
    expect(payload.visits[0].walkIn).toBeUndefined()
  })

  test('the household id is the only household reference that travels', () => {
    expect(payload.visits[0].householdId).toBe(household.id)
    expect(payload.referrals[0].householdId).toBe(household.id)

    for (const record of [payload.visits[0], payload.referrals[0]]) {
      expect(Object.keys(record)).not.toContain('householdLabel')
      expect(Object.keys(record)).not.toContain('village')
      expect(Object.keys(record)).not.toContain('location')
      expect(Object.keys(record)).not.toContain('area')
    }
  })

  test('the case summary used for the district names no place or person', () => {
    const summary = payload.visits[0].summary
    expect(summary).toContain('Newborn visit, 2 days old.')
    expect(summary).not.toContain(household.village)
    expect(summary).not.toContain(household.label)
    expect(summary).not.toContain(household.landmark)
  })
})

describe('a free-text note cannot reach the wire', () => {
  // Exactly what the leak was: a worker types a name and a landmark into the
  // notes box, and the whole answers record used to travel as-is.
  const note = `${household.label} — mother says the baby is hot. Turn at ${household.landmark}.`
  const notedAnswers = { ...answers, notes: note }
  const notedGuidance = evaluateProtocol(LATEST_PACK, 'newborn', notedAnswers)

  const notedVisit: VisitRecord = {
    ...visit,
    id: 'visit-privacy-notes',
    answers: notedAnswers,
    guidance: notedGuidance,
  }

  const notedEscalation: Escalation = {
    ...escalation,
    id: 'esc-privacy-notes',
    visitId: notedVisit.id,
    summary: buildCaseSummary({
      reason: 'newborn',
      answers: notedAnswers,
      guidance: notedGuidance,
      ageLabel: describeAge('newborn', notedAnswers),
    }),
  }

  const notedPayload = buildSyncPayload({
    workerId: WORKER.id,
    clinicId: WORKER.clinicId,
    batchId: 'batch-privacy-notes',
    clientTime: '2026-11-26T08:30:00.000Z',
    visits: [notedVisit],
    referrals: [],
    escalations: [notedEscalation],
    reasonForVisit: () => 'newborn',
  })
  const notedWire = JSON.stringify(notedPayload)

  test('the note, and the names typed into it, stay on the phone', () => {
    expect(notedPayload.visits[0].answers).not.toHaveProperty('notes')
    expect(notedWire).not.toContain(note)
    expect(notedWire).not.toContain(household.label)
    expect(notedWire).not.toContain(household.landmark)
  })

  test('the structured answers around the note still travel', () => {
    expect(notedPayload.visits[0].answers).toEqual(answers)
    expect(notedPayload.visits[0].guidance.length).toBe(notedGuidance.length)
  })
})

describe('the clinic receives only the household id', () => {
  test('the desk shows the id the phone sent, never a label or landmark', async () => {
    const app = createApp(async (token) =>
      token === 'clinic-token'
        ? { uid: 'uid-desk', email: TEST_CLINIC_EMAIL }
        : { uid: 'uid-worker', email: TEST_WORKER_EMAIL },
    )

    const response = await app.fetch(
      new Request('http://local.test/api/sync', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer test' },
        body: JSON.stringify(payload),
      }),
      TEST_ENV,
    )
    expect(response.status).toBe(200)

    const queue = (await (
      await app.fetch(
        new Request('http://local.test/api/clinic/queue', {
          headers: { authorization: 'Bearer clinic-token' },
        }),
        TEST_ENV,
      )
    ).json()) as {
      referrals: { id: string; householdLabel: string; village: string; location: string }[]
    }
    const item = queue.referrals.find((row) => row.id === referral.id)

    expect(item?.householdLabel).toBe(household.id)
    expect(item?.village).toBe('')
    expect(item?.location).toBe('')
  })
})
