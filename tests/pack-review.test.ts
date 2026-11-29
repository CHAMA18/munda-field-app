import { Database } from 'bun:sqlite'
import { afterAll, describe, expect, test } from 'bun:test'
import { createApp } from '../src/server/app'
import { listPackReviews } from '../src/server/languageStore'
import type { DistrictEnv } from '../src/server/store'
import { d1Adapter } from './roster'

/**
 * A pack is translated once, but it is only offered in the field app after a
 * district reviewer marks it reviewed. These tests hold both halves: the review
 * is durable, and the list the picker reads follows it.
 */

const roster = {
  'worker@example.test': {
    role: 'worker', workerId: 'review-worker', clinicId: 'review-clinic',
    clinicName: 'Review Clinic', district: 'Review District', name: 'Review Worker',
  },
  'admin@example.test': { role: 'admin', name: 'Admin', clinicIds: ['review-clinic'] },
}

const db = new Database(':memory:')
afterAll(() => db.close())

const env: DistrictEnv = { DB: d1Adapter(db), MUNDA_ROSTER: JSON.stringify(roster) }

const verify = async (token: string) => {
  const who = token.trim()
  const emails: Record<string, string> = { admin: 'admin@example.test', worker: 'worker@example.test' }
  const email = emails[who]
  if (!email) return null
  return { uid: `uid-${who}`, email, emailVerified: true, authTime: Math.floor(Date.now() / 1000) }
}

const app = createApp(verify)
const call = (path: string, init: RequestInit = {}, bindings: DistrictEnv = env) => app.request(path, init, bindings)
const as = (token: string): RequestInit => ({ headers: { authorization: `Bearer ${token}` } })
const post = (body: unknown, token: string, bindings: DistrictEnv = env) => call('/api/admin/languages', {
  method: 'POST',
  headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
  body: JSON.stringify(body),
}, bindings)

const reviewedList = async (bindings: DistrictEnv = env) =>
  (await (await call('/api/languages/reviewed', {}, bindings)).json() as { reviewed: string[] }).reviewed

describe('language review', () => {
  test('a district with no review store and no configuration offers no pack', async () => {
    expect(await listPackReviews({})).toEqual([])
    const response = await call('/api/languages/reviewed', {}, {})
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ reviewed: [] })
  })

  test('a configured deployment serves its reviewed packs and refuses to change them', async () => {
    const configured: DistrictEnv = {
      MUNDA_ROSTER: JSON.stringify(roster),
      MUNDA_REVIEWED_PACKS: 'ny, ve, en, not-a-pack, ny',
      ROSTER_READ_ONLY: true,
    }
    // English and unknown ids are not reviews, and a repeated id is one review.
    expect((await listPackReviews(configured)).map((review) => review.locale)).toEqual(['ny', 've'])
    expect(await reviewedList(configured)).toEqual(['ny', 've'])

    const state = await call('/api/admin/languages', as('admin'), configured)
    expect(await state.json()).toMatchObject({ canReview: false })
    expect((await post({ locale: 'ny', reviewed: false }, 'admin', configured)).status).toBe(503)
  })

  test('a reviewer marks a pack and the field list follows, then withdraws it', async () => {
    expect(await reviewedList()).toEqual([])

    expect((await post({ locale: 'ny', reviewed: true }, 'worker')).status).toBe(403)

    const marked = await post({ locale: 'ny', reviewed: true }, 'admin')
    expect(marked.status).toBe(200)
    expect((await marked.json() as { reviewed: { locale: string }[] }).reviewed.map((row) => row.locale)).toEqual(['ny'])
    expect(await reviewedList()).toEqual(['ny'])

    const state = await (await call('/api/admin/languages', as('admin'))).json() as {
      canReview: boolean
      reviewed: { locale: string; reviewedBy: string; reviewedAt: string | null }[]
    }
    expect(state.canReview).toBe(true)
    expect(state.reviewed).toHaveLength(1)
    expect(state.reviewed[0]).toMatchObject({ locale: 'ny', reviewedBy: 'Admin' })
    expect(typeof state.reviewed[0].reviewedAt).toBe('string')

    expect((await post({ locale: 'ny', reviewed: false }, 'admin')).status).toBe(200)
    expect(await reviewedList()).toEqual([])
  })

  test('English, unknown ids and a missing status are refused', async () => {
    for (const locale of ['en', 'zz', '']) {
      expect((await post({ locale, reviewed: true }, 'admin')).status).toBe(400)
    }
    expect((await post({ locale: 'ny' }, 'admin')).status).toBe(400)
    expect((await call('/api/admin/languages')).status).toBe(401)
    expect((await call('/api/admin/languages', as('worker'))).status).toBe(403)
    expect(await reviewedList()).toEqual([])
  })
})
