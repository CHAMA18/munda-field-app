import type { Field, FormSection, ProtocolPack, Rule, VisitReason } from '../types'
import { sha256Hex } from './hash'

/**
 * Pack provenance.
 *
 * The district signs a pack by publishing a SHA-256 over its clinical content:
 * the version, the questions asked and the rules that fire. Names, dates and
 * disclaimers are outside the hash because they are copy, not clinical content.
 *
 * The hash is recomputed from whatever pack is on the device and compared with
 * the signed value on every guidance panel. If they differ, the content was
 * edited after signing and the app says so instead of showing a quiet tick.
 */

const SECTIONS: VisitReason[] = ['anc', 'newborn', 'growth', 'illness']

function canonicalField(field: Field) {
  return {
    id: field.id,
    label: field.label,
    help: field.help ?? null,
    type: field.type,
    options: field.options?.map((option) => ({
      value: option.value,
      label: option.label,
      help: option.help ?? null,
      tone: option.tone ?? null,
    })),
    min: field.min ?? null,
    max: field.max ?? null,
    step: field.step ?? null,
    unit: field.unit ?? null,
    placeholder: field.placeholder ?? null,
  }
}

function canonicalSection(section: FormSection) {
  return {
    id: section.id,
    title: section.title,
    hint: section.hint ?? null,
    fields: section.fields.map(canonicalField),
  }
}

function canonicalRule(rule: Rule) {
  return {
    id: rule.id,
    appliesTo: rule.appliesTo,
    title: rule.title,
    note: rule.note,
    tone: rule.tone,
    when: { all: rule.when.all ?? [], any: rule.when.any ?? [] },
    steps: rule.steps,
    protocolRef: rule.protocolRef,
    referral: rule.referral
      ? {
          reason: rule.referral.reason,
          urgency: rule.referral.urgency,
          advice: rule.referral.advice,
        }
      : null,
  }
}

/** The exact bytes the district signs: stable ordering, no incidental fields. */
export function canonicalPackContent(pack: ProtocolPack): string {
  return JSON.stringify({
    id: pack.id,
    version: pack.version,
    sections: SECTIONS.map((reason) => pack.sections[reason].map(canonicalSection)),
    rules: pack.rules.map(canonicalRule),
  })
}

export function computePackHash(pack: ProtocolPack): string {
  return `sha256:${sha256Hex(canonicalPackContent(pack))}`
}

/** Digest the district approves for a release, including its reviewer and effective date. */
export function clinicalReleaseDigest(pack: ProtocolPack): string {
  const { author, authorRole, reviewer, reviewerRole, reviewedAt, effectiveFrom } = pack.provenance
  return `sha256:${sha256Hex(JSON.stringify({
    content: computePackHash(pack), author, authorRole, reviewer, reviewerRole,
    reviewedAt, effectiveFrom, publishedAt: pack.publishedAt, title: pack.title,
    source: pack.source, disclaimer: pack.disclaimer,
  }))}`
}

export interface PackIntegrity {
  /** Hash of the pack as it sits on this device. */
  hash: string
  /** Hash the district published with the pack. */
  signedHash: string
  /** True when the content on the device is the content that was signed. */
  verified: boolean
}

export function verifyPack(pack: ProtocolPack): PackIntegrity {
  const hash = computePackHash(pack)
  const signedHash = pack.provenance.signedHash
  return { hash, signedHash, verified: hash === signedHash }
}

/** `sha256:ab12cd34…9f0e` — enough to compare aloud, with the full hash in a title. */
export function shortHash(hash: string): string {
  const hex = hash.replace(/^sha256:/, '')
  return hex.length <= 20 ? hex : `${hex.slice(0, 8)}…${hex.slice(-6)}`
}

/** "24 Nov 2026", without dragging a timezone across a date-only value. */
export function provenanceDate(iso: string): string {
  const date = new Date(iso.length === 10 ? `${iso}T00:00:00Z` : iso)
  return date.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  })
}
