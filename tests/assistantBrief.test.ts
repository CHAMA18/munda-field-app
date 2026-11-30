import { describe, expect, test } from 'bun:test'
import { visitAssistantBrief } from '../src/lib/assistantBrief'
import type { GuidanceItem, ProtocolPack, VisitRecord } from '../src/types'

const protocol = {
  version: '2026.11-r1',
  title: 'Maternal and child health',
  effective: '2026-11-01',
  sections: {},
} as unknown as ProtocolPack

const visit = {
  id: 'visit-secret-id',
  householdId: 'household-secret-id',
  reason: 'anc',
  answers: { weeks: 32 },
  startedAt: '2026-11-30T08:00:00.000Z',
  updatedAt: '2026-11-30T08:05:00.000Z',
  guidance: [],
} as unknown as VisitRecord

const rule = (overrides: Partial<GuidanceItem>): GuidanceItem => ({
  ruleId: 'rule-1',
  title: 'Bleeding',
  note: 'Refer the same day.',
  tone: 'referral',
  steps: [],
  protocolRef: 'ANC-4.2',
  ...overrides,
})

describe('the brief sent to Napster', () => {
  test('cites the pack and the rules without naming the household', () => {
    const brief = visitAssistantBrief(protocol, visit, [
      rule({ title: 'Bleeding', protocolRef: 'ANC-4.2' }),
      rule({ ruleId: 'rule-2', title: 'Routine check', tone: 'routine', protocolRef: 'ANC-1.1' }),
    ])
    expect(brief.groundedIn).toBe('Protocol 2026.11-r1')
    expect(brief.citations).toEqual(['ANC-4.2', 'ANC-1.1'])
    expect(brief.text).toContain('protocol 2026.11-r1')
    expect(brief.text).toContain('Bleeding')
    expect(brief.text).not.toContain('Routine check')
    for (const secret of ['visit-secret-id', 'household-secret-id']) {
      expect(brief.text).not.toContain(secret)
    }
  })

  test('says so when nothing is flagged, rather than implying a clean bill', () => {
    const brief = visitAssistantBrief(protocol, visit, [])
    expect(brief.text).toContain('No danger sign is flagged so far')
    expect(brief.citations).toEqual([])
  })
})
