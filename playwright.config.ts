import { defineConfig } from '@playwright/test'

/**
 * The offline proof runs against the Vite dev server because the district API is
 * served by the dev middleware. The E2E_* values below are a local auth seam in
 * `vite.config.ts` only — the deployed Worker still verifies real Firebase tokens.
 * Port 5181 keeps this run separate from the dev server a human may have open.
 */
export default defineConfig({
  testDir: './tests/e2e',
  timeout: 180_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: 'http://localhost:5181',
    viewport: { width: 1280, height: 900 },
  },
  webServer: {
    command: 'bunx vite --host localhost --port 5181 --strictPort',
    url: 'http://localhost:5181/app.html',
    reuseExistingServer: false,
    timeout: 120_000,
    env: {
      VITE_E2E: '1',
      E2E_TOKEN: 'e2e-id-token',
      E2E_CLINIC_TOKEN: 'e2e-clinic-token',
      E2E_ADMIN_TOKEN: 'e2e-admin-token',
      E2E_EMAIL: 'tendai@chikwanda.munda.health',
      E2E_CLINIC_EMAIL: 'desk@chikwanda.munda.health',
      E2E_ADMIN_EMAIL: 'admin@chikwanda.munda.health',
      E2E_ROUND: 'tests/e2e/round.json',
      MUNDA_ROSTER: JSON.stringify({
        'tendai@chikwanda.munda.health': {
          role: 'worker',
          workerId: 'chw-e2e',
          clinicId: 'clinic-e2e',
          clinicName: 'Chikwanda Clinic',
          district: 'Chikwanda District',
          name: 'Tendai Moyo',
        },
        'desk@chikwanda.munda.health': {
          role: 'clinic',
          clinicId: 'clinic-e2e',
          clinicName: 'Chikwanda Clinic',
          name: 'Sister Rudo',
        },
        'admin@chikwanda.munda.health': {
          role: 'admin',
          clinicIds: ['clinic-e2e'],
          name: 'District Officer',
        },
      }),
    },
  },
})
