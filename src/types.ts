// Shared domain types for the field app and the district sync API.

export type SignalState = 'offline' | 'online';

export type VisitReason = 'anc' | 'newborn' | 'growth' | 'illness';

export type Tone = 'routine' | 'advice' | 'referral' | 'emergency';

export type AnswerValue = string | number | boolean | string[];
export type Answers = Record<string, AnswerValue>;

export interface ChoiceOption {
  value: string;
  label: string;
  help?: string;
  tone?: 'danger' | 'caution' | 'good';
}

export interface Field {
  id: string;
  label: string;
  help?: string;
  type: 'choice' | 'number' | 'toggle' | 'flags' | 'text';
  options?: ChoiceOption[];
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  placeholder?: string;
}

export interface FormSection {
  id: string;
  title: string;
  hint?: string;
  fields: Field[];
}

export interface Predicate {
  field: string;
  op: 'eq' | 'in' | 'gte' | 'lte' | 'has' | 'isTrue' | 'isFalse' | 'empty';
  value?: string | number | string[];
}

export interface Condition {
  all?: Predicate[];
  any?: Predicate[];
}

export interface ReferralSpec {
  reason: string;
  urgency: 'same-day' | 'immediate';
  advice: string;
}

export interface Rule {
  id: string;
  appliesTo: VisitReason[];
  title: string;
  /** Short line shown under the title, in the worker's language. */
  note: string;
  tone: Tone;
  when: Condition;
  steps: string[];
  protocolRef: string;
  referral?: ReferralSpec;
}

/**
 * Who wrote and signed a pack, and the hash they signed. Everything here is
 * shown to the worker, so it can be checked against the clinic's copy.
 */
export interface PackProvenance {
  author: string;
  authorRole: string;
  reviewer: string;
  reviewerRole: string;
  /** When the clinical reviewer signed this version. */
  reviewedAt: string;
  /** The date the clinic starts using it. */
  effectiveFrom: string;
  /** SHA-256 over the pack's clinical content, as published by the district. */
  signedHash: string;
}

export interface ProtocolPack {
  id: string;
  version: string;
  publishedAt: string;
  title: string;
  source: string;
  disclaimer: string;
  provenance: PackProvenance;
  sections: Record<VisitReason, FormSection[]>;
  rules: Rule[];
}

export interface Household {
  id: string;
  label: string;
  head: string;
  village: string;
  houseNo: string;
  distanceKm: number;
  lat: number;
  lng: number;
  phoneTail: string;
  summary: string;
  child?: string;
  childAge?: string;
  /** What to check before leaving. */
  landmark: string;
}

export interface ScheduledVisit {
  id: string;
  householdId: string;
  reason: VisitReason;
  time: string;
  priority: 'routine' | 'follow-up' | 'newborn';
}

export interface GuidanceItem {
  ruleId: string;
  title: string;
  note: string;
  tone: Tone;
  steps: string[];
  protocolRef: string;
  referral?: ReferralSpec;
}

/**
 * Per-item send state. Every queued record carries its own, so a batch that
 * dies halfway leaves the items it already delivered marked sent and the rest
 * ready to go again with a higher attempt count.
 */
export interface RetryState {
  attempts: number
  lastAttemptAt: string | null
  lastError: string | null
  lastBatchId: string | null
}

export interface VisitRecord {
  id: string;
  /** Original slot id when a changed assignment needs a new local record. */
  assignmentId?: string;
  householdId: string;
  reason: VisitReason;
  answers: Answers;
  startedAt: string;
  updatedAt: string;
  completedAt?: string;
  /**
   * Added on the device for a household that was not on the assigned round — a
   * walk-in or a home found during the day. It syncs like any other visit, and
   * the district is told it was unassigned; the device marks it everywhere it
   * is listed.
   */
  walkIn?: boolean;
  guidance: GuidanceItem[];
  /** The pack version that produced this visit's guidance. */
  protocolVersion?: string;
  /** Whether that pack matched its signed hash when the visit was recorded. */
  packVerified?: boolean;
  syncId?: string;
  syncedAt?: string;
  /** Set when the district refuses the record; it is not retried automatically. */
  syncRejectedAt?: string;
  syncError?: string;
  retry?: RetryState;
}

export interface Referral {
  id: string;
  visitId: string;
  householdId: string;
  householdLabel: string;
  village: string;
  distanceKm: number;
  location: string;
  dangerSign: string;
  urgency: ReferralSpec['urgency'];
  note: string;
  createdAt: string;
  status: 'queued' | 'sending' | 'received' | 'failed' | 'rejected';
  receivedAt?: string;
  clinicAck?: string;
  progress?: Omit<import('./lib/api').ReferralProgress, 'id'>;
  syncId: string;
  retry?: RetryState;
}

export interface Escalation {
  id: string;
  visitId: string;
  householdId: string;
  summary: string;
  flags: string[];
  createdAt: string;
  status: 'queued' | 'sending' | 'received' | 'answered' | 'failed' | 'rejected';
  reviewer?: string | null;
  deskReply?: NonNullable<import('./lib/api').OpinionProgress['reply']>;
  answeredAt?: string;
  answer?: SecondOpinion;
  syncId: string;
  retry?: RetryState;
}

export interface SecondOpinion {
  impression: string;
  urgency: 'routine' | 'same-day' | 'immediate';
  actions: string[];
  forFamily?: string;
  answeredBy: string;
  simulated: boolean;
  /** Where the note came from; absent on older records means the desk. */
  source?: 'on-device' | 'cloud' | 'desk';
}

export interface SyncLogEntry {
  id: string;
  at: string;
  text: string;
  tone: 'ok' | 'warn' | 'info';
}

export interface Worker {
  id: string;
  name: string;
  role: string;
  clinicId: string;
  clinicName: string;
  district: string;
}
