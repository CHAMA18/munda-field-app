import { describe, expect, test } from 'bun:test'
import { listDistrictAccounts, lookupAccount, rosterWritable, saveAdminAccount } from '../src/server/rosterStore'

/**
 * The local demo runs without D1. Roster edits there live in the dev server's
 * memory, behind an explicit flag, so "Add person" works in the demo while a
 * deployment with no database still refuses writes instead of forgetting them.
 */

const ADMIN = { email: 'admin@munda.test', name: 'Dana District', role: 'admin' as const, clinicIds: ['clinic-test'], active: true, revokedBefore: null, updatedAt: null, revision: 0 }

const demoEnv = {
  MUNDA_ROSTER: JSON.stringify({
    [ADMIN.email]: { role: 'admin', name: ADMIN.name, clinicIds: ['clinic-test'] },
    'desk@munda.test': { role: 'clinic', clinicId: 'clinic-test', clinicName: 'Test Clinic', name: 'Test Nurse' },
  }),
  MUNDA_DEMO_ROSTER: '1',
}

describe('roster writing without a database', () => {
  test('a deployment without D1 or the demo flag is read only', () => {
    expect(rosterWritable({ ...demoEnv, MUNDA_DEMO_ROSTER: undefined })).toBe(false)
    expect(rosterWritable({ ...demoEnv, ROSTER_READ_ONLY: true })).toBe(false)
    expect(rosterWritable(demoEnv)).toBe(true)
  })

  test('the demo adds a field worker and lists them under their clinic', async () => {
    const email = `new.worker.${Date.now()}@munda.test`
    const result = await saveAdminAccount(demoEnv, ADMIN, {
      operation: 'save', email, name: 'New Worker', role: 'worker', clinicIds: ['clinic-test'], expectedRevision: null,
    })
    if (!result.ok) throw new Error(`expected the demo roster to accept a new person: ${result.error}`)

    const saved = await lookupAccount(demoEnv, email)
    expect(saved?.role).toBe('worker')
    expect(saved?.name).toBe('New Worker')
    if (saved?.role === 'worker') expect(saved.workerId).toMatch(/^chw-/)
    expect(saved?.revision).toBeGreaterThan(0)

    const listed = await listDistrictAccounts(demoEnv)
    expect(listed.some((row) => row.email === email && row.role === 'worker')).toBe(true)
  })

  test('a stale revision is refused so two administrators cannot overwrite each other', async () => {
    const email = `stale.${Date.now()}@munda.test`
    const first = await saveAdminAccount(demoEnv, ADMIN, {
      operation: 'save', email, name: 'First Name', role: 'clinic', clinicIds: ['clinic-test'], expectedRevision: null,
    })
    if (!first.ok) throw new Error('expected the first save to succeed')
    const stale = await saveAdminAccount(demoEnv, ADMIN, {
      operation: 'save', email, name: 'Second Name', role: 'clinic', clinicIds: ['clinic-test'], expectedRevision: null,
    })
    expect(stale.ok).toBe(false)
    if (!stale.ok) expect(stale.status).toBe(409)
    expect((await lookupAccount(demoEnv, email))?.name).toBe('First Name')
  })
})
