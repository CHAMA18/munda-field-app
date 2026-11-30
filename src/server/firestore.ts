import { FIREBASE_PROJECT_ID } from './auth'
import type { DistrictEnv, SyncReceiptRow } from './store'

/**
 * Firestore as a second home for the district's records.
 *
 * The device's batch is unchanged: `SyncRequest` keeps its de-identified payload
 * and its device-minted ids, and each item becomes one Firestore document whose
 * document id *is* that item id. A resend is therefore safe — the document
 * already exists and Firestore answers 409, which this module treats as stored.
 *
 * The district authorizes callers before using its server-side OAuth token.
 *
 * `FIRESTORE_SYNC=1` mirrors accepted items alongside D1; `FIRESTORE_SYNC=only`
 * writes them to Firestore and skips the D1 document tables (receipts still go
 * to D1 where it is bound, so replays stay idempotent). In `only` mode the clinic
 * desk reads its queue back from the same documents.
 */

export type FirestoreMode = 'off' | 'mirror' | 'only'

export function firestoreMode(env: DistrictEnv): FirestoreMode {
  const value = (env.FIRESTORE_SYNC ?? '').trim().toLowerCase()
  if (value === 'only') return 'only'
  if (value === '1' || value === 'true') return 'mirror'
  return 'off'
}

type FirestoreValue =
  | { stringValue: string }
  | { integerValue: string }
  | { doubleValue: number }
  | { booleanValue: boolean }
  | { nullValue: null }
  | { arrayValue: { values: FirestoreValue[] } }
  | { mapValue: { fields: Record<string, FirestoreValue> } }

export type FirestoreFields = Record<string, FirestoreValue>

/** Plain JSON value → the tagged shape the Firestore REST API expects. */
export function toFirestoreValue(value: unknown): FirestoreValue {
  if (value === null || value === undefined) return { nullValue: null }
  if (typeof value === 'string') return { stringValue: value }
  if (typeof value === 'boolean') return { booleanValue: value }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return { nullValue: null }
    return Number.isInteger(value) ? { integerValue: String(value) } : { doubleValue: value }
  }
  if (Array.isArray(value)) return { arrayValue: { values: value.map(toFirestoreValue) } }
  if (typeof value === 'object') {
    return { mapValue: { fields: toFirestoreFields(value as Record<string, unknown>) } }
  }
  return { stringValue: String(value) }
}

export function toFirestoreFields(document: Record<string, unknown>): FirestoreFields {
  const fields: FirestoreFields = {}
  for (const [key, value] of Object.entries(document)) {
    if (value === undefined) continue
    fields[key] = toFirestoreValue(value)
  }
  return fields
}

export type SyncCollection = 'visits' | 'referrals' | 'escalations'

const kindForCollection = { visits: 'visit', referrals: 'referral', escalations: 'escalation' } as const

export interface SyncDocument {
  collection: SyncCollection
  /** The item's existing device-minted id, reused as the document id. */
  id: string
  document: Record<string, unknown>
}

export class FirestoreError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
    this.name = 'FirestoreError'
  }
}

export { FirestoreError as FirestoreWriteError }

/**
 * One create per item, in the order the batch lists them. A 409 means a previous
 * attempt already stored this id, so the retry is a no-op rather than a failure.
 */
export async function writeSyncDocuments(
  env: DistrictEnv,
  accessToken: string,
  clinicId: string,
  documents: SyncDocument[],
): Promise<void> {
  if (documents.length === 0) return
  const projectId = env.FIREBASE_PROJECT_ID ?? FIREBASE_PROJECT_ID
  const base = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
    projectId,
  )}/databases/(default)/documents/clinics/${encodeURIComponent(clinicId)}`

  for (const doc of documents) {
    const response = await fetch(
      `${base}/${doc.collection}?documentId=${encodeURIComponent(doc.id)}`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({ fields: toFirestoreFields(doc.document) }),
      },
    )

    if (response.status === 409) {
      if (typeof doc.document.workerId === 'string') {
        const stored = await readSyncReceipts(env, accessToken, clinicId, kindForCollection[doc.collection], [doc.id])
        if (stored.get(doc.id)?.workerId !== doc.document.workerId) {
          throw new FirestoreError(409, 'A record id collided with an existing record')
        }
      }
      continue
    }
    if (!response.ok) {
      const detail = await response.text().catch(() => '')
      throw new FirestoreError(response.status, detail.slice(0, 300))
    }
  }
}

/** The collection an item kind is stored in, for receipt lookups. */
export const collectionForKind = {
  visit: 'visits',
  referral: 'referrals',
  escalation: 'escalations',
} as const satisfies Record<'visit' | 'referral' | 'escalation', SyncCollection>

/** Count one authorized clinic's records without reading their fields. */
export async function countClinicDocuments(
  env: DistrictEnv,
  accessToken: string,
  clinicId: string,
  collection: SyncCollection,
  from?: string | null,
  until?: string | null,
): Promise<number> {
  const filters = [
    ...(from ? [{ fieldFilter: { field: { fieldPath: 'receivedAt' }, op: 'GREATER_THAN_OR_EQUAL', value: { stringValue: from } } }] : []),
    ...(until ? [{ fieldFilter: { field: { fieldPath: 'receivedAt' }, op: 'LESS_THAN', value: { stringValue: until } } }] : []),
  ]
  const response = await fetch(`${clinicDocumentPath(env, clinicId)}:runAggregationQuery`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${accessToken}` },
    body: JSON.stringify({
      structuredAggregationQuery: {
        structuredQuery: {
          from: [{ collectionId: collection }],
          ...(filters.length ? { where: { compositeFilter: { op: 'AND', filters } } } : {}),
        },
        aggregations: [{ alias: 'total', count: {} }],
      },
    }),
  })
  if (!response.ok) throw new FirestoreError(response.status, 'Firestore could not count records')
  const rows = await response.json() as { result?: { aggregateFields?: { total?: { integerValue?: string } } } }[]
  const value = rows.find((row) => row.result)?.result?.aggregateFields?.total?.integerValue
  const count = value && /^\d+$/.test(value) ? Number(value) : NaN
  if (!Number.isSafeInteger(count)) throw new FirestoreError(502, 'Firestore returned an invalid count')
  return count
}

function clinicDocumentPath(env: DistrictEnv, clinicId: string) {
  const projectId = encodeURIComponent(env.FIREBASE_PROJECT_ID ?? FIREBASE_PROJECT_ID)
  return `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents/clinics/${encodeURIComponent(clinicId)}`
}

export async function latestClinicDocumentAt(
  env: DistrictEnv,
  accessToken: string,
  clinicId: string,
  collection: SyncCollection,
): Promise<string | null> {
  const response = await fetch(`${clinicDocumentPath(env, clinicId)}:runQuery`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${accessToken}` },
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId: collection }],
        select: { fields: [{ fieldPath: 'receivedAt' }] },
        orderBy: [{ field: { fieldPath: 'receivedAt' }, direction: 'DESCENDING' }],
        limit: 1,
      },
    }),
  })
  if (!response.ok) throw new FirestoreError(response.status, 'Firestore activity is unavailable')
  const rows = await response.json() as { document?: { fields?: { receivedAt?: { stringValue?: string } } } }[]
  return rows.find((row) => row.document)?.document?.fields?.receivedAt?.stringValue ?? null
}

function fieldString(
  fields: Record<string, { stringValue?: string }> | undefined,
  key: string,
): string | null {
  const value = fields?.[key]
  return typeof value?.stringValue === 'string' ? value.stringValue : null
}

/**
 * Read the receipts already stored with the item documents.
 *
 * Each item document carries a `receipt` field (the acknowledgement the device
 * should keep: the clinic ack or the second-opinion answer). Looking it up here
 * means a resend is recognised even when this Worker is a different instance, or
 * has restarted, and no D1 receipt book exists — the document itself is the
 * receipt. A missing document is simply an item that has not been stored.
 */
export async function readSyncReceipts(
  env: DistrictEnv,
  accessToken: string,
  clinicId: string,
  kind: 'visit' | 'referral' | 'escalation',
  itemIds: string[],
): Promise<Map<string, SyncReceiptRow>> {
  const found = new Map<string, SyncReceiptRow>()
  if (itemIds.length === 0) return found

  const projectId = env.FIREBASE_PROJECT_ID ?? FIREBASE_PROJECT_ID
  const base = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
    projectId,
  )}/databases/(default)/documents/clinics/${encodeURIComponent(clinicId)}/${
    collectionForKind[kind]
  }`

  // Small groups keep a full day's queue from opening hundreds of sockets at once.
  for (let start = 0; start < itemIds.length; start += 10) {
    const group = itemIds.slice(start, start + 10)
    await Promise.all(
      group.map(async (itemId) => {
        const response = await fetch(`${base}/${encodeURIComponent(itemId)}`, {
          headers: { authorization: `Bearer ${accessToken}` },
        })
        if (response.status === 404) return
        if (!response.ok) {
          const detail = await response.text().catch(() => '')
          throw new FirestoreError(response.status, detail.slice(0, 300))
        }

        const body = (await response.json()) as {
          fields?: Record<string, { stringValue?: string }>
        }
        const receipt = fieldString(body.fields, 'receipt') ?? '{}'

        found.set(itemId, {
          kind,
          itemId,
          clinicId,
          workerId: fieldString(body.fields, 'workerId') ?? '',
          batchId: fieldString(body.fields, 'batchId') ?? '',
          receivedAt: fieldString(body.fields, 'receivedAt') ?? '',
          receipt,
        })
      }),
    )
  }

  return found
}

/** Firestore's tagged value → plain JSON, the inverse of `toFirestoreValue`. */
export function fromFirestoreValue(value: FirestoreValue): unknown {
  if ('nullValue' in value) return null
  if ('stringValue' in value) return value.stringValue
  if ('integerValue' in value) return Number(value.integerValue)
  if ('doubleValue' in value) return value.doubleValue
  if ('booleanValue' in value) return value.booleanValue
  if ('arrayValue' in value) return (value.arrayValue.values ?? []).map(fromFirestoreValue)
  if ('mapValue' in value) return fromFirestoreFields(value.mapValue.fields ?? {})
  return null
}

export function fromFirestoreFields(
  fields: Record<string, FirestoreValue>,
): Record<string, unknown> {
  const document: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(fields)) {
    document[key] = fromFirestoreValue(value)
  }
  return document
}

async function readClinicCollection(
  env: DistrictEnv,
  accessToken: string,
  clinicId: string,
  collection: SyncCollection,
): Promise<Record<string, unknown>[]> {
  const projectId = env.FIREBASE_PROJECT_ID ?? FIREBASE_PROJECT_ID
  const base = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
    projectId,
  )}/databases/(default)/documents/clinics/${encodeURIComponent(clinicId)}/${collection}`

  const documents: Record<string, unknown>[] = []
  let pageToken: string | undefined

  do {
    const url = new URL(base)
    url.searchParams.set('pageSize', '300')
    if (pageToken) url.searchParams.set('pageToken', pageToken)

    const response = await fetch(url, { headers: { authorization: `Bearer ${accessToken}` } })
    if (!response.ok) {
      const detail = await response.text().catch(() => '')
      throw new FirestoreError(response.status, detail.slice(0, 300))
    }

    const body = (await response.json()) as {
      documents?: { fields?: Record<string, FirestoreValue> }[]
      nextPageToken?: string
    }
    for (const document of body.documents ?? []) {
      documents.push(fromFirestoreFields(document.fields ?? {}))
    }
    pageToken = body.nextPageToken || undefined
  } while (pageToken)

  return documents
}

/**
 * Read only the referral and escalation collections for the authorized clinic.
 */
export async function readClinicDocuments(
  env: DistrictEnv,
  accessToken: string,
  clinicId: string,
): Promise<{ referrals: Record<string, unknown>[]; escalations: Record<string, unknown>[] }> {
  const [referrals, escalations] = await Promise.all([
    readClinicCollection(env, accessToken, clinicId, 'referrals'),
    readClinicCollection(env, accessToken, clinicId, 'escalations'),
  ])
  return { referrals, escalations }
}

/** Whether one item document exists, for validating a desk action in `only` mode. */
export async function clinicItemExists(
  env: DistrictEnv,
  accessToken: string,
  clinicId: string,
  collection: SyncCollection,
  itemId: string,
): Promise<boolean> {
  const projectId = env.FIREBASE_PROJECT_ID ?? FIREBASE_PROJECT_ID
  const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
    projectId,
  )}/databases/(default)/documents/clinics/${encodeURIComponent(clinicId)}/${
    collection
  }/${encodeURIComponent(itemId)}`

  const response = await fetch(url, { headers: { authorization: `Bearer ${accessToken}` } })
  if (response.status === 404) return false
  if (!response.ok) {
    const detail = await response.text().catch(() => '')
    throw new FirestoreError(response.status, detail.slice(0, 300))
  }
  return true
}
