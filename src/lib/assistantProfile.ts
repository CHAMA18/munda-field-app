import type { SignInRole } from './credentials'
import { LATEST_PACK } from '../data/protocol'

/**
 * The short session facts the assistant gets with every connection.
 *
 * This is deliberately not the manual. Napster's agent configuration and the
 * retrieval knowledge base (`public/knowledge/munda-assistant.md`) already carry
 * the workflows, the safety prose, the vocabulary and the troubleshooting, so
 * the connection only says what retrieval cannot infer: who is talking, which
 * portal they are in, which clinic, and which protocol version and rules are
 * current. Keeping the brief small keeps the prompt cheap and the retrieved
 * passages the authority.
 */

const ASSISTANT_PRODUCT = 'Munda'

const roleName: Record<SignInRole, string> = {
  worker: 'Field worker',
  clinic: 'Clinic staff',
  admin: 'District administrator',
}

const surfaceName: Record<SignInRole, string> = {
  worker: 'field app',
  clinic: 'clinic desk',
  admin: 'district console',
}

const openings: Record<SignInRole, string> = {
  worker:
    'Greet the health worker as Munda help, not by name. Say you can explain today’s round, the guidance behind a visit, referrals, sync receipts and pack updates. Ask which household or screen they are on.',
  clinic:
    'Greet the clinic desk as Munda help. Say you can explain incoming referrals, second opinions, shift handover and what the field worker sees on the other side. Ask which referral they are working on.',
  admin:
    'Greet the district administrator as Munda help. Say you can explain clinics, people and access, rounds, access history and language review. Ask which part of the district they are setting up.',
}

export interface AssistantSessionProfile {
  /** Stable pseudonym, so Napster can remember this person across sessions. */
  clientId: string
  /** Structured session facts the agent reads at the start of the session. */
  profile: Record<string, unknown>
  /** Non-identifying labels for Napster's session list and tools. */
  tags: Record<string, string>
  /** How the agent should open this particular conversation. */
  opening: string
}

export interface AssistantAccountFacts {
  role: SignInRole
  clinicName?: string
  district?: string
}

/**
 * Facility names come from district configuration, so they are flattened to one
 * short line: a name cannot smuggle new instructions into the session brief.
 */
const facility = (value: string | undefined): string | undefined => {
  const clean = value?.replace(/\s+/g, ' ').trim().slice(0, 120)
  return clean || undefined
}

/**
 * A memory key that is stable for one person and impossible to read back.
 * Napster requires `^[A-Za-z0-9_-]{1,32}$`, so a Firebase uid is hashed rather
 * than sent, and no email address ever leaves the district.
 */
export async function assistantClientId(role: SignInRole, uid: string): Promise<string> {
  const bytes = new TextEncoder().encode(`munda:${role}:${uid}`)
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  const hex = [...new Uint8Array(digest)]
    .slice(0, 10)
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('')
  return `munda-${role[0]}-${hex}`
}

export async function assistantSession(
  facts: AssistantAccountFacts,
  uid: string,
): Promise<AssistantSessionProfile> {
  // A district administrator may hold several clinics, so there is no single
  // one to name; the key is left out rather than sent empty.
  const clinicName = facility(facts.clinicName)
  const district = facility(facts.district)
  const org = {
    ...(clinicName ? { clinic: clinicName } : {}),
    ...(district ? { district } : {}),
  }
  return {
    clientId: await assistantClientId(facts.role, uid),
    tags: {
      app: 'munda',
      role: facts.role,
      surface: surfaceName[facts.role],
      protocol: LATEST_PACK.version,
    },
    opening: openings[facts.role],
    profile: {
      product: ASSISTANT_PRODUCT,
      role: roleName[facts.role],
      surface: surfaceName[facts.role],
      ...(Object.keys(org).length ? { org } : {}),
      protocol: {
        // The newest published version, not necessarily the one on the worker's
        // device; the knowledge base explains that a record names its own.
        latestVersion: LATEST_PACK.version,
        // Rule id, name and tone are enough to ground an answer; the steps,
        // references and every paragraph of prose live in the knowledge base.
        rules: LATEST_PACK.rules.map(({ id, title, tone }) => ({ id, title, tone })),
      },
    },
  }
}
