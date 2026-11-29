import { describe, expect, test } from 'bun:test'
import { PACKS, PROTOCOL_V2 } from '../src/data/protocol'
import { evaluateProtocol } from '../src/lib/engine'
import { sha256Hex } from '../src/lib/hash'
import { computePackHash, canonicalPackContent, verifyPack } from '../src/lib/provenance'
import type { Answers, Predicate, VisitReason } from '../src/types'

/**
 * One answer set per danger-sign rule. Each entry must make exactly the rule it
 * names fire, so a rule that quietly stops matching — or starts matching
 * something else — shows up here.
 *
 * If you add a danger rule to the pack, add its fixture: the coverage test below
 * fails until you do.
 */
const DANGER_FIXTURES: Record<string, { reason: VisitReason; answers: Answers }> = {
  // Antenatal
  'anc-bleeding': { reason: 'anc', answers: { danger: ['bleeding'] } },
  'anc-preeclampsia': { reason: 'anc', answers: { danger: ['swelling'] } },
  'anc-preeclampsia-headache': { reason: 'anc', answers: { danger: ['headacheVision'] } },
  'anc-convulsion': { reason: 'anc', answers: { danger: ['convulsion'] } },
  'anc-fever': { reason: 'anc', answers: { danger: ['fever'] } },
  'anc-reduced-movement': { reason: 'anc', answers: { danger: ['reducedMovement'] } },
  'anc-water-broken': { reason: 'anc', answers: { danger: ['waterBroken'] } },

  // Newborn
  'nb-not-feeding': { reason: 'newborn', answers: { feeding: 'not-at-all' } },
  'nb-fast-breathing': { reason: 'newborn', answers: { breathingFast: true } },
  'nb-fever': { reason: 'newborn', answers: { temperature: 'hot' } },
  'nb-cold': { reason: 'newborn', answers: { temperature: 'cold' } },
  'nb-cord': { reason: 'newborn', answers: { cord: 'pus' } },
  'nb-jaundice': { reason: 'newborn', answers: { jaundice: 'palms' } },
  'nb-convulsion': { reason: 'newborn', answers: { convulsion: true } },

  // Child
  'ch-fast-breathing': { reason: 'growth', answers: { fastBreathing: true } },
  'ch-unable-drink': { reason: 'growth', answers: { drinking: 'unable' } },
  'ch-convulsion': { reason: 'growth', answers: { convulsion: true } },
  'ch-blood-stool': { reason: 'growth', answers: { bloodInStool: true } },
  'ch-fever-long': { reason: 'growth', answers: { feverDays: 7 } },
  'ch-diarrhea-long': { reason: 'growth', answers: { diarrheaDays: 14 } },
  'ch-not-eating-diarrhea': {
    reason: 'growth',
    answers: { diarrheaDays: 2, appetite: 'not-eating' },
  },
}

const isDanger = (tone: string) => tone === 'referral' || tone === 'emergency'

const dangerRules = PROTOCOL_V2.rules.filter((rule) => isDanger(rule.tone))

/** Fixture keys that name a second condition of an existing rule. */
const FIXTURE_RULE_IDS = new Set(
  Object.keys(DANGER_FIXTURES).map((id) => id.replace(/-headache$/, '')),
)

describe('content hashing', () => {
  test('matches the FIPS 180-4 vector for "abc"', () => {
    expect(sha256Hex('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    )
  })

  test('hashes empty input and multi-block input', () => {
    expect(sha256Hex('')).toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    )
    expect(sha256Hex('a'.repeat(1000))).toBe(
      '41edece42d63e8d9bf515a9ba6932e1c20cbc9f5a5d134645adb5db1b9737ea3',
    )
  })

  test('canonical content ignores key order in the object given to it', () => {
    const pack = PROTOCOL_V2
    const reordered = {
      ...pack,
      provenance: { ...pack.provenance },
      rules: pack.rules.map((rule) => ({ ...rule })),
    }
    expect(canonicalPackContent(reordered)).toBe(canonicalPackContent(pack))
  })
})

describe('pack provenance', () => {
  test('every pack carries a signed hash of its own content', () => {
    for (const pack of PACKS) {
      const integrity = verifyPack(pack)
      expect(integrity.hash).toBe(pack.provenance.signedHash)
      expect(integrity.verified).toBe(true)
    }
  })

  test('the signed hash is a well-formed SHA-256', () => {
    for (const pack of PACKS) {
      expect(pack.provenance.signedHash).toMatch(/^sha256:[0-9a-f]{64}$/)
    }
  })

  test('every pack names an author, a clinical reviewer and dates', () => {
    for (const pack of PACKS) {
      const { author, authorRole, reviewer, reviewerRole, reviewedAt, effectiveFrom } =
        pack.provenance
      expect(author.trim().length).toBeGreaterThan(0)
      expect(authorRole.trim().length).toBeGreaterThan(0)
      expect(reviewer.trim().length).toBeGreaterThan(0)
      expect(reviewerRole.trim().length).toBeGreaterThan(0)
      expect(Number.isNaN(Date.parse(reviewedAt))).toBe(false)
      expect(effectiveFrom).toMatch(/^\d{4}-\d{2}-\d{2}$/)
      expect(Number.isNaN(Date.parse(`${effectiveFrom}T00:00:00Z`))).toBe(false)
    }
  })

  test('the review happens before the pack takes effect', () => {
    for (const pack of PACKS) {
      expect(Date.parse(pack.provenance.reviewedAt)).toBeLessThanOrEqual(
        Date.parse(`${pack.provenance.effectiveFrom}T00:00:00Z`),
      )
    }
  })

  test('editing a rule breaks the signature', () => {
    const edited = {
      ...PROTOCOL_V2,
      rules: PROTOCOL_V2.rules.map((rule, index) =>
        index === 0 ? { ...rule, steps: [...rule.steps, 'An unreviewed extra step.'] } : rule,
      ),
    }
    expect(computePackHash(edited)).not.toBe(PROTOCOL_V2.provenance.signedHash)
    expect(verifyPack(edited).verified).toBe(false)
  })

  test('the two packs are signed separately', () => {
    const [v1, v2] = PACKS
    expect(v1.provenance.signedHash).not.toBe(v2.provenance.signedHash)
  })
})

describe('danger-sign rules', () => {
  test('there is a fixture for every danger rule', () => {
    const uncovered = dangerRules.filter((rule) => !FIXTURE_RULE_IDS.has(rule.id)).map((r) => r.id)
    expect(uncovered).toEqual([])
  })

  test('no fixture outlives its rule', () => {
    const ids = new Set(PROTOCOL_V2.rules.map((rule) => rule.id))
    const orphans = [...FIXTURE_RULE_IDS].filter((id) => !ids.has(id))
    expect(orphans).toEqual([])
  })

  test('every danger rule fires on its fixture', () => {
    for (const [fixtureId, fixture] of Object.entries(DANGER_FIXTURES)) {
      const ruleId = fixtureId.replace(/-headache$/, '')
      const items = evaluateProtocol(PROTOCOL_V2, fixture.reason, fixture.answers)
      const hit = items.find((item) => item.ruleId === ruleId)
      expect({ fixtureId, fired: Boolean(hit) }).toEqual({ fixtureId, fired: true })
      expect(isDanger(hit!.tone)).toBe(true)
    }
  })

  test('every danger rule carries referral instructions', () => {
    for (const rule of dangerRules) {
      expect({ id: rule.id, hasReferral: Boolean(rule.referral) }).toEqual({
        id: rule.id,
        hasReferral: true,
      })
      expect(rule.referral!.reason.trim().length).toBeGreaterThan(0)
      expect(rule.referral!.advice.trim().length).toBeGreaterThan(0)
    }
  })

  test('a routine fallback never appears next to a danger sign', () => {
    for (const fixture of Object.values(DANGER_FIXTURES)) {
      const items = evaluateProtocol(PROTOCOL_V2, fixture.reason, fixture.answers)
      expect(items.some((item) => item.tone === 'routine')).toBe(false)
    }
  })

  test('every rule reads fields that exist in its own forms', () => {
    const problems: string[] = []

    for (const rule of PROTOCOL_V2.rules) {
      const predicates: Predicate[] = [...(rule.when.all ?? []), ...(rule.when.any ?? [])]
      for (const reason of rule.appliesTo) {
        const fieldIds = new Set(
          PROTOCOL_V2.sections[reason].flatMap((section) =>
            section.fields.map((field) => field.id),
          ),
        )
        for (const predicate of predicates) {
          if (!fieldIds.has(predicate.field)) {
            problems.push(`${rule.id} (${reason}) reads missing field ${predicate.field}`)
          }
        }
      }
    }

    expect(problems).toEqual([])
  })

  test('rule ids are unique', () => {
    const ids = PROTOCOL_V2.rules.map((rule) => rule.id)
    expect(new Set(ids).size).toBe(ids.length)
  })
})
