import { test, expect } from '@playwright/test'
import { provision, signIn, stubFirebase, unlock, WORKER_EMAIL, WORKER_TOKEN } from './support/field-sign-in'

/**
 * The offline claim, proven in a real browser with the network actually cut:
 *
 *   sign in with a district account → choose the field passcode → service worker
 *   installed → cold start with no network → the Firebase session comes back
 *   from local storage → the passcode unlocks the encrypted vault → a visit and
 *   a referral are recorded → the signal returns and the batch reaches the
 *   district, where the clinic queue has it, and a resend of the same batch
 *   creates nothing twice.
 *
 * Firebase Auth is not enabled in this project, so the identity provider is
 * stubbed at the network boundary (`context.route`); the browser still keeps a
 * genuine Firebase session in IndexedDB, which is what survives the cold start.
 * The dev server accepts the corresponding tokens only when E2E_TOKEN /
 * E2E_CLINIC_TOKEN are set, reads the roster from MUNDA_ROSTER, and serves the
 * round in `tests/e2e/round.json` only when E2E_ROUND is set (`vite.config.ts`).
 * None of that seam exists in the deployed Worker.
 */

const CLINIC_TOKEN = 'e2e-clinic-token'
const FONT_FILES = ['/fonts/Satoshi-Variable.woff2', '/fonts/Satoshi-VariableItalic.woff2']

interface SyncBody {
  batchId: string
  visits: { id: string }[]
  referrals: { id: string }[]
  escalations: { id: string }[]
}

test('cold start with no network keeps the session, the fonts and the queue', async ({
  context,
  page,
  request,
}) => {
  await stubFirebase(context)

  const syncBodies: SyncBody[] = []
  const identityRequests: string[] = []
  const fontResponses: { url: string; fromServiceWorker: boolean; status: number }[] = []
  page.on('request', (req) => {
    const url = req.url()
    if (url.includes('identitytoolkit') || url.includes('securetoken')) identityRequests.push(url)
    if (!url.includes('/api/sync') || req.method() !== 'POST') return
    try {
      syncBodies.push(JSON.parse(req.postData() ?? '{}') as SyncBody)
    } catch {
      // A malformed body would fail the assertions below anyway.
    }
  })
  page.on('response', (res) => {
    if (!res.url().endsWith('.woff2')) return
    fontResponses.push({
      url: res.url(),
      fromServiceWorker: res.fromServiceWorker(),
      status: res.status(),
    })
  })

  // ---- Once, with signal: sign in and create the vault ----------------------
  await page.goto('/app.html')
  await signIn(page)
  await provision(page)

  // The dev server's queue is shared by every spec in this run, so the proof
  // below is "nothing new arrived", not "the queue was empty". Another spec's
  // referral is part of the baseline.
  const baselineQueue = (await (await request.get('/api/clinic/queue', {
    headers: { authorization: `Bearer ${CLINIC_TOKEN}` },
  })).json()) as { referrals: unknown[] }
  const baseline = baselineQueue.referrals.length

  // Let the worker install, then one controlled reload so the module graph is
  // cached by the service worker rather than only by the HTTP cache.
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined))
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null)
  await page.reload()
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null)
  await unlock(page)

  const cachedPaths = await page.evaluate(async () => {
    const paths: string[] = []
    for (const name of await caches.keys()) {
      const cache = await caches.open(name)
      for (const entry of await cache.keys()) paths.push(new URL(entry.url).pathname)
    }
    return paths
  })
  for (const file of FONT_FILES) {
    expect(cachedPaths, `${file} should be precached by the service worker`).toContain(file)
  }

  // ---- Cut the network for real -------------------------------------------
  // Take the identity stubs away too: nothing may be answered by a stand-in for
  // Google during the offline phase. Any auth call now fails like a dead signal.
  await context.unroute('https://identitytoolkit.googleapis.com/**')
  await context.unroute('https://securetoken.googleapis.com/**')
  await context.setOffline(true)
  identityRequests.length = 0
  fontResponses.length = 0
  await page.reload()

  // A cold start that reaches the passcode gate means the Firebase session came
  // back from the browser, not from a server. Nothing signed in again.
  await expect(page.getByRole('heading', { name: 'Unlock this device.' })).toBeVisible()
  await expect(page.getByText(`Signed in as ${WORKER_EMAIL}`)).toBeVisible()
  expect(identityRequests.filter((url) => url.includes(':signInWithPassword'))).toEqual([])

  const rendered = await page.evaluate(async () => {
    await document.fonts.ready
    const heading = document.querySelector('h1') as HTMLElement
    return {
      loaded: document.fonts.check('16px Satoshi'),
      family: getComputedStyle(heading).fontFamily,
    }
  })
  expect(rendered.family).toContain('Satoshi')
  expect(rendered.loaded, 'Satoshi should render from the precache while offline').toBe(true)
  expect(fontResponses.length).toBeGreaterThan(0)
  expect(
    fontResponses.filter((row) => !row.fromServiceWorker || row.status !== 200),
    'every offline font should be answered by the precache, not the network',
  ).toEqual([])

  await unlock(page)

  // ---- Record a visit and queue a referral, still offline ------------------
  const nav = page.locator('nav.side-nav')
  await nav.getByRole('button', { name: 'Today', exact: true }).click()
  await page.locator('button.visit-card', { hasText: '10:30' }).click()

  await page.locator('button.flag', { hasText: 'Bleeding from the vagina' }).click()
  await expect(page.getByRole('button', { name: 'Refer today' })).toBeVisible()
  await page.getByRole('button', { name: 'Refer today' }).click()
  await page.getByRole('button', { name: /Queue/ }).click()
  await expect(page.getByText('Queued on this device')).toBeVisible()
  await page.getByRole('button', { name: 'Close referral' }).click()

  await page.getByRole('button', { name: 'Complete visit' }).click()
  await page.getByRole('button', { name: 'Done' }).click()

  // With no signal the app offers no send at all: the queue simply waits.
  // (The nav button carries the waiting-item badge in its accessible name.)
  await nav.getByRole('button', { name: /^Sync/ }).click()
  await expect(page.getByRole('button', { name: 'Waiting for signal' })).toBeDisabled()
  await expect(page.getByText('2 items waiting to send')).toBeVisible()

  // Nothing reached the district while the signal was gone.
  const queueWhileOffline = await request.get('/api/clinic/queue', {
    headers: { authorization: `Bearer ${CLINIC_TOKEN}` },
  })
  expect(queueWhileOffline.ok()).toBe(true)
  expect(
    ((await queueWhileOffline.json()) as { referrals: unknown[] }).referrals,
    'nothing should reach the clinic while the signal is gone',
  ).toHaveLength(baseline)

  // ---- The signal comes back ----------------------------------------------
  await context.setOffline(false)

  const queueUrl = '/api/clinic/queue'
  await expect
    .poll(
      async () => {
        const response = await request.get(queueUrl, {
          headers: { authorization: `Bearer ${CLINIC_TOKEN}` },
        })
        if (!response.ok()) return -1
        const queue = (await response.json()) as { referrals: { id: string }[] }
        return queue.referrals.length
      },
      { timeout: 45_000 },
    )
    .toBeGreaterThan(0)

  await expect
    .poll(() => syncBodies.filter((body) => body.visits.length && body.referrals.length).length)
    .toBeGreaterThan(0)

  const delivered = syncBodies.filter((body) => body.visits.length && body.referrals.length).at(-1)!
  expect(delivered.visits).toHaveLength(1)
  expect(delivered.referrals).toHaveLength(1)

  const queue = (await (
    await request.get(queueUrl, { headers: { authorization: `Bearer ${CLINIC_TOKEN}` } })
  ).json()) as { referrals: { id: string }[] }
  expect(queue.referrals.map((row) => row.id)).toContain(delivered.referrals[0].id)

  await expect(page.getByText('No uploads waiting')).toBeVisible()

  // ---- The same batch, sent again: every item is a receipt, not a new row --
  const resend = await request.post('/api/sync', {
    headers: {
      authorization: `Bearer ${WORKER_TOKEN}`,
      'content-type': 'application/json',
    },
    data: delivered,
  })
  expect(resend.ok()).toBe(true)
  const receipt = (await resend.json()) as {
    visits: { status: string }[]
    referrals: { status: string }[]
  }
  expect(receipt.visits.map((row) => row.status)).toEqual(['duplicate'])
  expect(receipt.referrals.map((row) => row.status)).toEqual(['duplicate'])

  const queueAfterResend = (await (
    await request.get(queueUrl, { headers: { authorization: `Bearer ${CLINIC_TOKEN}` } })
  ).json()) as { referrals: { id: string }[] }
  expect(queueAfterResend.referrals, 'the resend must not add a row').toHaveLength(baseline + 1)
})
