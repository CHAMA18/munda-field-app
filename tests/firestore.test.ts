import { afterEach, describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { decodeJwt, exportPKCS8, generateKeyPair } from 'jose'
import {
  firestoreMode,
  fromFirestoreFields,
  readSyncReceipts,
  toFirestoreFields,
  toFirestoreValue,
  writeSyncDocuments,
  FirestoreWriteError,
} from '../src/server/firestore'
import { HOUSEHOLDS } from './fixtures'
import { d1Adapter, TEST_CLINIC_EMAIL, TEST_ENV, TEST_WORKER_EMAIL } from './roster'
import { createApp } from '../src/server/app'
import type { DistrictEnv } from '../src/server/store'
import type { Identity } from '../src/server/auth'

const realFetch = globalThis.fetch
const { privateKey } = await generateKeyPair('RS256', { extractable: true })
const storageCredential = JSON.stringify({
  client_email: 'district-storage@example.test',
  private_key: await exportPKCS8(privateKey),
})
const storageEnv = { ...TEST_ENV, FIRESTORE_SERVICE_ACCOUNT: storageCredential }

afterEach(() => {
  globalThis.fetch = realFetch
})

interface Call {
  url: string
  method: string
  init?: RequestInit
}

type Handler = (call: { url: string; method: string }) => Response | undefined

/** Stub the network; the handler returns a response, or undefined for a 200 `{}`. */
function stubFetch(handler: Handler = () => undefined) {
  const calls: Call[] = []
  ;(globalThis as { fetch: typeof fetch }).fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const method = (init?.method ?? 'GET').toUpperCase()
    if (url === 'https://oauth2.googleapis.com/token') {
      const body = init?.body as URLSearchParams
      expect(decodeJwt(body.get('assertion') ?? '')).toMatchObject({
        iss: 'district-storage@example.test',
        aud: url,
        scope: 'https://www.googleapis.com/auth/datastore',
      })
      return Response.json({ access_token: 'storage-token', expires_in: 3600 })
    }
    calls.push({ url, method, init })
    return handler({ url, method }) ?? new Response('{}', { status: 200 })
  }) as typeof fetch
  return calls
}

const FIELD: Identity = { uid: 'uid-worker', email: TEST_WORKER_EMAIL }
const CLINIC: Identity = { uid: 'uid-desk', email: TEST_CLINIC_EMAIL }

/** A worker token drives sync; the clinic token reads the desk queue. */
const makeApp = () =>
  createApp(async (token) => (token === 'clinic-token' ? CLINIC : FIELD))

test('the admin summary queries Firestore counts under the authorized clinic only', async () => {
  const clinicId = 'clinic with spaces'
  const app = createApp(async () => ({ uid: 'admin', email: 'admin@example.test', emailVerified: true }))
  const bindings: DistrictEnv = {
    ...storageEnv,
    FIRESTORE_SYNC: 'only',
    MUNDA_ROSTER: JSON.stringify({ 'admin@example.test': { role: 'admin', name: 'Admin', clinicIds: [clinicId] } }),
  }
  const counts = [12, 3, 0]
  let index = 0
  const latest = '2026-11-26T09:42:00.000Z'
  const calls = stubFetch(({ url }) => url.endsWith(':runQuery') ? Response.json([
    { document: { fields: { receivedAt: { stringValue: latest } } } },
  ]) : Response.json([
    { readTime: '2026-11-26T09:42:00.000Z' },
    { result: { aggregateFields: { total: { integerValue: String(counts[index++]) } } } },
  ]))
  const records = (id: string, env = bindings) => app.fetch(new Request(
    `http://local.test/api/admin/records?${new URLSearchParams({ clinicId: id, from: '2026-11-26', through: '2026-11-26' })}`,
    { headers: { authorization: 'Bearer local-admin' } },
  ), env)

  expect((await records('different-clinic')).status).toBe(404)
  expect(calls).toHaveLength(0)
  const response = await records(clinicId)
  expect(response.status).toBe(200)
  expect(await response.json()).toMatchObject({
    source: 'firestore', visits: 12, referrals: 3, escalations: 0,
    stores: [{ source: 'firestore', lastAcceptedAt: latest }],
  })
  expect(calls).toHaveLength(6)
  for (const [i, call] of calls.filter(({ url }) => url.endsWith(':runAggregationQuery')).entries()) {
    expect(call.url).toEndWith('/documents/clinics/clinic%20with%20spaces:runAggregationQuery')
    expect(call.init?.headers).toMatchObject({ authorization: 'Bearer storage-token' })
    expect(JSON.parse(String(call.init?.body))).toEqual({
      structuredAggregationQuery: {
        structuredQuery: {
          from: [{ collectionId: ['visits', 'referrals', 'escalations'][i] }],
          where: { compositeFilter: { op: 'AND', filters: [
            { fieldFilter: { field: { fieldPath: 'receivedAt' }, op: 'GREATER_THAN_OR_EQUAL', value: { stringValue: '2026-11-26T00:00:00.000Z' } } },
            { fieldFilter: { field: { fieldPath: 'receivedAt' }, op: 'LESS_THAN', value: { stringValue: '2026-11-27T00:00:00.000Z' } } },
          ] } },
        },
        aggregations: [{ alias: 'total', count: {} }],
      },
    })
  }
  const db = new Database(':memory:')
  const mirror = { ...bindings, DB: d1Adapter(db), FIRESTORE_SYNC: '1' }
  try {
    index = 0
    const compared = await records(clinicId, mirror)
    expect(await compared.json()).toMatchObject({
      source: 'firestore', countsDiffer: true,
      stores: [{ source: 'firestore', status: 'ok' }, { source: 'district', status: 'ok', counts: { visits: 0 } }],
    })
    stubFetch(() => Response.json({ error: 'Firestore unavailable' }, { status: 503 }))
    expect(await (await records(clinicId, mirror)).json()).toMatchObject({
      source: 'district', countsDiffer: false, stores: [{ source: 'firestore', status: 'unavailable' }, { source: 'district', status: 'ok' }],
    })
  } finally {
    db.close()
  }

  expect((await records(clinicId)).status).toBe(503)
})

const uid = () => Math.random().toString(36).slice(2, 10)

const referral = (id: string) => ({
  id,
  visitId: `visit-${id}`,
  householdId: 'H-104',
  householdLabel: 'Household',
  village: 'Nyamhunga',
  distanceKm: 4.2,
  location: 'behind the borehole',
  dangerSign: 'Not feeding',
  urgency: 'immediate' as const,
  note: 'note',
  createdAt: '2026-11-26T09:42:00.000Z',
})

const escalation = (id: string) => ({
  id,
  visitId: `visit-${id}`,
  householdId: 'H-231',
  summary: 'Growth visit, 18 months old, fever for two days.',
  flags: ['Fever for two days'],
  createdAt: '2026-11-26T12:22:00.000Z',
})

const batch = (overrides: Record<string, unknown> = {}) => ({
  clientTime: '2026-11-26T12:30:00.000Z',
  batchId: `batch-${uid()}`,
  visits: [],
  referrals: [],
  escalations: [],
  ...overrides,
})

const post = (app: ReturnType<typeof createApp>, body: unknown, env: DistrictEnv) =>
  app.fetch(
    new Request('http://local.test/api/sync', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer test' },
      body: JSON.stringify(body),
    }),
    { ...storageEnv, ...env },
  )

const queueOf = async (
  app: ReturnType<typeof createApp>,
  env: DistrictEnv = {} as DistrictEnv,
) =>
  (await (
    await app.fetch(
      new Request('http://local.test/api/clinic/queue', {
        headers: { authorization: 'Bearer clinic-token' },
      }),
      { ...storageEnv, ...env },
    )
  ).json()) as {
    referrals: {
      id: string
      householdLabel: string
      village: string
      location: string
      stage: string
      nurse: string | null
    }[]
    escalations: {
      id: string
      summary: string
      flags: string[]
      stage: string
      simulated: { impression: string } | null
    }[]
  }

/** One page of a Firestore collection list response. */
const listResponse = (documents: Record<string, unknown>[]) =>
  new Response(
    JSON.stringify({
      documents: documents.map((document) => ({ fields: toFirestoreFields(document) })),
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  )

const storedDocument = (receipt: unknown, extra: Record<string, unknown> = {}) =>
  new Response(
    JSON.stringify({
      fields: {
        receipt: { stringValue: JSON.stringify(receipt) },
        batchId: { stringValue: 'batch-original' },
        receivedAt: { stringValue: '2026-11-26T09:42:00.000Z' },
        workerId: { stringValue: 'chw-test' },
        ...extra,
      },
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  )

describe('firestore mode', () => {
  test('is off unless the environment turns it on', () => {
    expect(firestoreMode({} as DistrictEnv)).toBe('off')
    expect(firestoreMode({ FIRESTORE_SYNC: '1' } as DistrictEnv)).toBe('mirror')
    expect(firestoreMode({ FIRESTORE_SYNC: 'true' } as DistrictEnv)).toBe('mirror')
    expect(firestoreMode({ FIRESTORE_SYNC: 'only' } as DistrictEnv)).toBe('only')
  })
})

describe('firestore value mapping', () => {
  test('keeps the types Firestore distinguishes', () => {
    expect(toFirestoreValue('nyamhunga')).toEqual({ stringValue: 'nyamhunga' })
    expect(toFirestoreValue(3)).toEqual({ integerValue: '3' })
    expect(toFirestoreValue(4.2)).toEqual({ doubleValue: 4.2 })
    expect(toFirestoreValue(true)).toEqual({ booleanValue: true })
    expect(toFirestoreValue(null)).toEqual({ nullValue: null })
  })

  test('decodes Firestore values back to plain JSON', () => {
    const document = {
      id: 'ref-1',
      flags: ['bleeding', 'fever'],
      answers: { feeding: 'not-at-all', ageDays: 2 },
      distanceKm: 4.2,
      feverDays: 3,
      urgent: true,
      note: null,
    }
    expect(fromFirestoreFields(toFirestoreFields(document))).toEqual(document)
  })

  test('nests arrays and maps, and drops undefined keys', () => {
    const fields = toFirestoreFields({
      id: 'ref-1',
      answers: { feeding: 'not-at-all', ageMonths: 3 },
      guidance: ['ch-routine', 'ch-refer'],
      summary: undefined,
    })

    expect(fields.id).toEqual({ stringValue: 'ref-1' })
    expect(fields.summary).toBeUndefined()
    expect(fields.guidance).toEqual({
      arrayValue: { values: [{ stringValue: 'ch-routine' }, { stringValue: 'ch-refer' }] },
    })
    expect(fields.answers).toEqual({
      mapValue: {
        fields: {
          feeding: { stringValue: 'not-at-all' },
          ageMonths: { integerValue: '3' },
        },
      },
    })
  })
})

describe('firestore writes', () => {
  test('a document keeps the item id and the clinic path', async () => {
    const calls = stubFetch()
    await writeSyncDocuments({} as DistrictEnv, 'id-token', 'clinic-chikwanda', [
      {
        collection: 'referrals',
        id: 'ref-abc',
        document: { id: 'ref-abc', dangerSign: 'Not feeding' },
      },
    ])

    expect(calls).toHaveLength(1)
    expect(calls[0].url).toBe(
      'https://firestore.googleapis.com/v1/projects/munda-bbe80/databases/(default)/documents/clinics/clinic-chikwanda/referrals?documentId=ref-abc',
    )
    expect(calls[0].method).toBe('POST')
    expect((calls[0].init?.headers as Record<string, string>).authorization).toBe('Bearer id-token')

    const body = JSON.parse(String(calls[0].init?.body))
    expect(body.fields.id).toEqual({ stringValue: 'ref-abc' })
    expect(body.fields.dangerSign).toEqual({ stringValue: 'Not feeding' })
  })

  test('an existing document counts as stored, a refusal throws', async () => {
    stubFetch(() => new Response('{}', { status: 409 }))
    await expect(
      writeSyncDocuments({} as DistrictEnv, 't', 'clinic-chikwanda', [
        { collection: 'visits', id: 'visit-1', document: { id: 'visit-1' } },
      ]),
    ).resolves.toBeUndefined()

    stubFetch(() => new Response('{}', { status: 403 }))
    await expect(
      writeSyncDocuments({} as DistrictEnv, 't', 'clinic-chikwanda', [
        { collection: 'visits', id: 'visit-2', document: { id: 'visit-2' } },
      ]),
    ).rejects.toBeInstanceOf(FirestoreWriteError)
  })
})

describe('receipts stored with the document', () => {
  test('a missing document means no receipt', async () => {
    stubFetch(() => new Response('{}', { status: 404 }))
    const found = await readSyncReceipts({} as DistrictEnv, 't', 'clinic-chikwanda', 'referral', [
      'ref-none',
    ])
    expect(found.size).toBe(0)
  })

  test('the receipt comes back from the document itself', async () => {
    stubFetch(() =>
      storedDocument({ receivedAt: '2026-11-26T09:42:00.000Z', clinicAck: 'Chikwanda · received' }),
    )
    const found = await readSyncReceipts({} as DistrictEnv, 't', 'clinic-chikwanda', 'referral', [
      'ref-1',
    ])
    expect(found.get('ref-1')).toEqual({
      kind: 'referral',
      itemId: 'ref-1',
      clinicId: 'clinic-chikwanda',
      workerId: 'chw-test',
      batchId: 'batch-original',
      receivedAt: '2026-11-26T09:42:00.000Z',
      receipt: JSON.stringify({
        receivedAt: '2026-11-26T09:42:00.000Z',
        clinicAck: 'Chikwanda · received',
      }),
    })
  })

  test('the write carries the receipt the phone should keep', async () => {
    const calls = stubFetch(({ method }) =>
      method === 'GET' ? new Response('{}', { status: 404 }) : undefined,
    )
    const app = makeApp()
    const id = `ref-${uid()}`
    await post(app, batch({ referrals: [referral(id)] }), { FIRESTORE_SYNC: '1' } as DistrictEnv)

    const write = calls.find((call) => call.method === 'POST')
    const body = JSON.parse(String(write?.init?.body))
    const receipt = JSON.parse(body.fields.receipt.stringValue)
    expect(receipt.clinicAck).toContain('received')
    expect(body.fields.batchId.stringValue).toStartWith('batch-')
  })
})

describe('sync with firestore', () => {
  test('a Firestore receipt owned by another worker never reaches the caller', async () => {
    const id = `esc-${uid()}`
    stubFetch(() => storedDocument({ answer: { impression: 'Private receipt' } }, {
      workerId: { stringValue: 'another-worker' },
    }))
    const response = await post(makeApp(), batch({ escalations: [escalation(id)] }), { FIRESTORE_SYNC: 'only' })
    expect((await response.json()).escalations).toEqual([
      { id, status: 'rejected', reason: 'This item id is already in use' },
    ])
  })

  test('mirror mode writes the item to Firestore and keeps it in the district store', async () => {
    const calls = stubFetch(({ method }) =>
      method === 'GET' ? new Response('{}', { status: 404 }) : undefined,
    )
    const app = makeApp()
    const id = `ref-${uid()}`

    const response = await post(app, batch({ referrals: [referral(id)] }), {
      FIRESTORE_SYNC: '1',
    } as DistrictEnv)
    expect(response.status).toBe(200)

    const write = calls.find((call) => call.method === 'POST')
    expect(write?.url ?? '').toContain(`/clinics/clinic-test/referrals?documentId=${id}`)
    expect((await queueOf(app)).referrals.some((row) => row.id === id)).toBe(true)
  })

  test('only mode writes Firestore and skips the district document tables', async () => {
    const calls = stubFetch(({ method }) =>
      method === 'GET' ? new Response('{}', { status: 404 }) : undefined,
    )
    const app = makeApp()
    const id = `ref-${uid()}`

    const response = await post(app, batch({ referrals: [referral(id)] }), {
      FIRESTORE_SYNC: 'only',
    } as DistrictEnv)
    expect(response.status).toBe(200)
    expect(calls.filter((call) => call.method === 'POST')).toHaveLength(1)
    expect((await queueOf(app)).referrals.some((row) => row.id === id)).toBe(false)
  })

  test('after a restart, the stored document answers a resend instead of re-creating it', async () => {
    const id = `ref-${uid()}`
    const acks = { receivedAt: '2026-11-26T09:42:00.000Z', clinicAck: 'Chikwanda · received 09:42' }

    // The Worker has no receipt in memory for this id — it only has Firestore.
    const calls = stubFetch(({ method }) =>
      method === 'GET' ? storedDocument(acks) : undefined,
    )
    const app = makeApp()

    const response = await post(app, batch({ referrals: [referral(id)] }), {
      FIRESTORE_SYNC: 'only',
    } as DistrictEnv)
    const body = (await response.json()) as {
      referrals: { status: string; clinicAck?: string; receivedAt?: string }[]
    }

    expect(body.referrals[0].status).toBe('duplicate')
    expect(body.referrals[0].clinicAck).toBe(acks.clinicAck)
    expect(body.referrals[0].receivedAt).toBe(acks.receivedAt)
    expect(calls.some((call) => call.method === 'POST')).toBe(false)
  })

  test('a stored second opinion is replayed from Firestore, not re-answered', async () => {
    const id = `esc-${uid()}`
    const answer = { impression: 'Stored reply', urgency: 'same-day', actions: ['Go to the clinic'] }

    stubFetch(({ method }) =>
      method === 'GET'
        ? storedDocument({ answeredAt: '2026-11-26T12:22:00.000Z', answer })
        : undefined,
    )
    const app = makeApp()

    const response = await post(app, batch({ escalations: [escalation(id)] }), {
      FIRESTORE_SYNC: 'only',
    } as DistrictEnv)
    const body = (await response.json()) as {
      escalations: { status: string; answeredAt?: string; answer?: { impression: string } }[]
    }

    expect(body.escalations[0].status).toBe('duplicate')
    expect(body.escalations[0].answer?.impression).toBe(answer.impression)
  })

  test('a refused Firestore write answers 502 so the phone keeps the item queued', async () => {
    stubFetch(({ method }) =>
      method === 'GET' ? new Response('{}', { status: 404 }) : new Response('{}', { status: 403 }),
    )
    const app = makeApp()
    const response = await post(app, batch({ referrals: [referral(`ref-${uid()}`)] }), {
      FIRESTORE_SYNC: '1',
    } as DistrictEnv)
    expect(response.status).toBe(502)
  })

  test('a receipt lookup that is refused also stops the batch rather than risking a duplicate', async () => {
    stubFetch(() => new Response('{}', { status: 403 }))
    const app = makeApp()
    const response = await post(app, batch({ referrals: [referral(`ref-${uid()}`)] }), {
      FIRESTORE_SYNC: 'only',
    } as DistrictEnv)
    expect(response.status).toBe(502)
  })

  test('only mode serves the desk queue from the Firestore documents', async () => {
    const home = HOUSEHOLDS[0]
    const refId = `ref-${uid()}`
    const escId = `esc-${uid()}`
    const referralDoc = {
      id: refId,
      visitId: `visit-${refId}`,
      householdId: home.id,
      distanceKm: 4.2,
      dangerSign: 'Not feeding',
      urgency: 'immediate',
      note: 'Offer expressed breast milk by cup.',
      createdAt: '2026-11-26T09:42:00.000Z',
      receivedAt: '2026-11-26T09:45:00.000Z',
      clinicId: 'clinic-test',
    }
    const escalationDoc = {
      id: escId,
      visitId: `visit-${escId}`,
      householdId: home.id,
      summary: 'Growth visit, 18 months old, fever for two days.',
      flags: ['Fever for two days'],
      createdAt: '2026-11-26T12:22:00.000Z',
      receivedAt: '2026-11-26T12:24:00.000Z',
      answer: { impression: 'Stored provisional reply', urgency: 'same-day', actions: ['Go'] },
    }

    const calls = stubFetch(({ url, method }) => {
      if (method !== 'GET') return undefined
      if (url.includes('/referrals?')) return listResponse([referralDoc])
      if (url.includes('/escalations?')) return listResponse([escalationDoc])
      return new Response('{}', { status: 200 })
    })

    const queue = await queueOf(makeApp(), { FIRESTORE_SYNC: 'only' } as DistrictEnv)

    const item = queue.referrals.find((row) => row.id === refId)
    expect(item?.householdLabel).toBe(home.id)
    expect(item?.village).toBe('')
    expect(item?.location).toBe('')
    expect(item?.stage).toBe('new')
    expect(item?.nurse).toBeNull()

    const opinion = queue.escalations.find((row) => row.id === escId)
    expect(opinion?.summary).toContain('fever for two days')
    expect(opinion?.flags).toEqual(['Fever for two days'])
    expect(opinion?.simulated?.impression).toBe('Stored provisional reply')

    // After authorization the desk reads its own clinic through the server's IAM token.
    expect(calls).toHaveLength(2)
    for (const call of calls) {
      expect(call.url).toContain('/clinics/clinic-test/')
      expect((call.init?.headers as Record<string, string>).authorization).toBe(
        'Bearer storage-token',
      )
    }
  })

  test('a desk action works in only mode and shows on the Firestore queue', async () => {
    const home = HOUSEHOLDS[0]
    const id = `ref-${uid()}`
    const document = {
      id,
      visitId: `visit-${id}`,
      householdId: home.id,
      distanceKm: 1.5,
      dangerSign: 'Convulsion',
      urgency: 'immediate',
      note: 'Go now.',
      createdAt: '2026-11-26T09:42:00.000Z',
      receivedAt: '2026-11-26T09:45:00.000Z',
    }

    stubFetch(({ url, method }) => {
      if (method === 'GET' && url.includes('/referrals?')) return listResponse([document])
      if (method === 'GET' && url.includes('/escalations?')) return listResponse([])
      if (method === 'GET' && url.includes(`/referrals/${id}`)) {
        return new Response(JSON.stringify({ fields: toFirestoreFields(document) }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      return undefined
    })

    const app = makeApp()
    const env = { ...storageEnv, FIRESTORE_SYNC: 'only' } as DistrictEnv
    const response = await app.fetch(
      new Request(`http://local.test/api/clinic/referrals/${id}/claim`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer clinic-token' },
        body: '{}',
      }),
      env,
    )
    expect(response.status).toBe(200)

    const queue = await queueOf(app, env)
    const item = queue.referrals.find((row) => row.id === id)
    expect(item?.stage).toBe('claimed')
    expect(item?.nurse).toBe('Test Nurse')
  })

  test('a refused Firestore queue read answers 502', async () => {
    stubFetch(({ method }) => (method === 'GET' ? new Response('{}', { status: 403 }) : undefined))
    const app = makeApp()
    const response = await app.fetch(
      new Request('http://local.test/api/clinic/queue', {
        headers: { authorization: 'Bearer clinic-token' },
      }),
      { ...storageEnv, FIRESTORE_SYNC: 'only' } as DistrictEnv,
    )
    expect(response.status).toBe(502)
  })

  test('with Firestore off nothing is written and the batch still works', async () => {
    const calls = stubFetch()
    const app = makeApp()
    const response = await post(app, batch({ referrals: [referral(`ref-${uid()}`)] }), {} as DistrictEnv)
    expect(response.status).toBe(200)
    expect(calls).toHaveLength(0)
  })
})
