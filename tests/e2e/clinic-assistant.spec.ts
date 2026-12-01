import { test, expect } from '@playwright/test'
import { signInDesk, stubDeskFirebase } from './support/desk-sign-in'
import { WORKER_TOKEN } from './support/field-sign-in'
import { answerFor, emitNapster, fakeNapster } from './support/fake-napster'

/**
 * The desk's assistant, end to end across roles.
 *
 * A referral the field worker synced is read by the assistant through the
 * executor (not by the browser), proposed for acknowledgement, and approved by
 * the nurse at the desk — which is the only act that writes to the record. The
 * assistant never writes; it files a proposal, and the card is the nurse's.
 */

const CLINIC = {
  token: 'e2e-clinic-token',
  email: 'desk@chikwanda.munda.health',
  name: 'Sister Rudo',
  uid: 'e2e-clinic-desk',
}
const REFERRAL = 'ref-e2e-desk-assistant'
const NOTE = 'Called the family; coming in this afternoon'

/** Same reason as the field assistant spec: the worker hides /api from routes. */
test.use({ serviceWorkers: 'block' })

test('the desk assistant reads the queue, proposes, and the nurse approves', async ({ context, page, request }) => {
  // The field worker's referral reaches the district first.
  const synced = await request.post('/api/sync', {
    headers: { authorization: `Bearer ${WORKER_TOKEN}`, 'content-type': 'application/json' },
    data: {
      workerId: 'chw-e2e',
      clinicId: 'clinic-e2e',
      clientTime: new Date().toISOString(),
      batchId: `batch-${REFERRAL}`,
      visits: [],
      escalations: [],
      referrals: [{
        id: REFERRAL,
        visitId: `visit-${REFERRAL}`,
        householdId: 'h-1',
        distanceKm: 2.4,
        dangerSign: 'Bleeding',
        urgency: 'same-day',
        note: 'Sent from the field',
        createdAt: new Date().toISOString(),
      }],
    },
  })
  expect(synced.ok(), await synced.text()).toBe(true)

  await stubDeskFirebase(context, CLINIC)
  await fakeNapster(page)
  await page.route('**/api/clinic/assistant/status', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ configured: true, channels: { chat: true, video: false } }),
    }),
  )
  await page.route('**/api/clinic/assistant/connection', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ channel: 'chat', url: 'ws://fake-napster/session?token=test' }),
    }),
  )

  await page.goto('/clinic.html')
  await signInDesk(page, CLINIC.email, 'Clinic email')
  // A desk window shows the sidebar; the tab strip is the phone layout.
  await expect(page.locator('.clinic-sidebar')).toBeVisible({ timeout: 30_000 })

  await page.getByRole('button', { name: 'Start Munda video' }).click()
  const panel = page.locator('.assistant-bubble-panel')
  await expect(panel).toBeVisible()
  await panel.getByRole('button', { name: 'Start chat' }).click()
  await expect(panel.getByText('Connected to Napster')).toBeVisible()

  // 1. Reading the queue runs on the district, where the referral lives.
  const readPosted = page.waitForRequest((post) =>
    post.method() === 'POST' && post.url().includes('/api/assistant/tools/list_open_referrals'))
  await emitNapster(page, {
    event: 'function_implicitly_called',
    data: { item_id: 'item_1', call_id: 'call_read', name: 'list_open_referrals', arguments: {} },
  })
  await readPosted
  await expect.poll(() => answerFor(page, 'call_read')).toContain(`${REFERRAL}: new, same-day`)

  // 2. The write is a proposal: the assistant files it, and says so.
  const writePosted = page.waitForRequest((post) =>
    post.method() === 'POST' && post.url().includes('/api/assistant/tools/acknowledge_referral'))
  await emitNapster(page, {
    event: 'function_implicitly_called',
    data: {
      item_id: 'item_2',
      call_id: 'call_write',
      name: 'acknowledge_referral',
      arguments: { referralId: REFERRAL, note: NOTE },
    },
  })
  await writePosted
  await expect.poll(() => answerFor(page, 'call_write')).toContain(`Proposed: acknowledge ${REFERRAL}`)

  // Nothing is on the record until the nurse acts.
  const untouched = (await (await request.get('/api/clinic/queue', {
    headers: { authorization: `Bearer ${CLINIC.token}` },
  })).json()) as { referrals: { id: string; stage: string }[] }
  expect(untouched.referrals.find((row) => row.id === REFERRAL)?.stage).toBe('new')

  // 3. The card waits on the desk, and the nurse approves it there.
  await page.keyboard.press('Escape')
  await expect(panel).toHaveCount(0)
  // The card shows the reference as the desk reads it: `ref-…` rewritten and
  // uppercased, so the queue id is not a substring of what the nurse sees.
  const card = page.locator('.proposal-card', { hasText: REFERRAL.replace('ref-', 'R-').toUpperCase() })
  // The desk refreshes its queue and proposals every fifteen seconds.
  await expect(card).toBeVisible({ timeout: 30_000 })
  await expect(card).toContainText(NOTE)

  // A failed proposals read keeps the card on screen: a transient district
  // error is not the nurse's decision, and the card must not vanish under her
  // cursor. (This used to fall back to an empty list.)
  await page.route('**/api/clinic/assistant/proposals', (route) =>
    route.fulfill({
      status: 503,
      contentType: 'application/json',
      body: JSON.stringify({ error: 'District store unavailable' }),
    }),
  )
  const refreshed = page.waitForResponse((response) => response.url().includes('/api/clinic/queue'))
  await page.getByRole('button', { name: 'Refresh' }).click()
  await refreshed
  await page.waitForTimeout(500)
  await expect(card).toBeVisible()
  await page.unroute('**/api/clinic/assistant/proposals')

  await card.getByRole('button', { name: 'Approve and acknowledge' }).click()
  await expect(page.getByText('Acknowledged — the note and the audit row are on the referral now.'))
    .toBeVisible({ timeout: 15_000 })

  // 4. The record carries the note, and the assistant's card is gone.
  await expect.poll(async () => {
    const response = await request.get('/api/clinic/queue', {
      headers: { authorization: `Bearer ${CLINIC.token}` },
    })
    const queue = (await response.json()) as { referrals: { id: string; stage: string; ackNote: string | null }[] }
    return queue.referrals.find((row) => row.id === REFERRAL)?.stage
  }).toBe('acknowledged')

  const decided = (await (await request.get('/api/clinic/queue', {
    headers: { authorization: `Bearer ${CLINIC.token}` },
  })).json()) as { referrals: { id: string; ackNote: string | null }[] }
  expect(decided.referrals.find((row) => row.id === REFERRAL)?.ackNote).toBe(NOTE)
  await expect(card).toHaveCount(0)
})
