import type { Database, SQLQueryBindings } from 'bun:sqlite'
import type { DistrictEnv } from '../src/server/store'

/**
 * The district roster these tests run against. It is configuration, not app
 * data: production reads the same JSON from the `MUNDA_ROSTER` environment
 * variable, and the application ships with an empty roster.
 */

export const TEST_WORKER_EMAIL = 'worker@munda.test'
export const TEST_CLINIC_EMAIL = 'desk@munda.test'

export const TEST_ENV: DistrictEnv = {
  MUNDA_ROSTER: JSON.stringify({
    [TEST_WORKER_EMAIL]: {
      role: 'worker',
      workerId: 'chw-test',
      clinicId: 'clinic-test',
      clinicName: 'Test Clinic',
      district: 'Test District',
      name: 'Test Worker',
    },
    [TEST_CLINIC_EMAIL]: {
      role: 'clinic',
      clinicId: 'clinic-test',
      clinicName: 'Test Clinic',
      name: 'Test Nurse',
    },
  }),
}

/**
 * The executor counts tool calls per turn, so every call has to name one. These
 * suites call the route directly and name a turn after the call id; the cap
 * tests in `assistantLimits.test.ts` pick their own turns deliberately.
 */
export function withTurnId(body: unknown): unknown {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return body
  const row = body as { callId?: unknown; turnId?: unknown }
  if (typeof row.callId !== 'string' || row.turnId !== undefined) return body
  return { ...row, turnId: `turn-${row.callId}` }
}

export function d1Adapter(db: Database): NonNullable<DistrictEnv['DB']> {
  return {
    prepare(sql) {
      const statement = db.query(sql)
      const bind = (...values: SQLQueryBindings[]) => ({
        bind: (...next: unknown[]) => bind(...next as SQLQueryBindings[]),
        run: async () => statement.run(...values),
        all: async () => ({ results: statement.all(...values) as Record<string, unknown>[] }),
      })
      return bind()
    },
  }
}
