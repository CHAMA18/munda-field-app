import { test, expect } from '@playwright/test'
import { signInDesk, stubDeskFirebase } from './support/desk-sign-in'
import { WORKER_TOKEN } from './support/field-sign-in'

/**
 * The acknowledgement and outcome editors on a referral card must keep
 * separate drafts: the note a nurse typed for the health worker must not
 * carry over into the outcome field, and vice versa.
 */

const CLINIC = {
  token: 'e2e-clinic-token',
  email: 'desk@chikwanda.munda.health',
  name: 'Sister Rudo',
  uid: 'e2e-clinic-desk',
}
const REFERRAL = 'ref-e2e-drafts'
const ACK_TEXT = 'Ack note for the health worker'
const OUTCOME_TEXT = 'Admitted; volume feeds started'

test.use({ serviceWorkers: 'block' })

test('the acknowledgement and outcome editors keep separate drafts', async ({ context, page, request }) => {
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
  await page.goto('/clinic.html')
  await signInDesk(page, CLINIC.email, 'Clinic email')
  await expect(page.locator('.clinic-sidebar')).toBeVisible({ timeout: 30_000 })

  const card = page.locator('.inbox-card', { hasText: REFERRAL.replace('ref-', 'R-').toUpperCase() })
  await expect(card).toBeVisible({ timeout: 30_000 })

  // Claim it so the acknowledge editor opens, then type the worker note.
  await card.getByRole('button', { name: 'Claim this case' }).click()
  await card.getByRole('button', { name: 'Acknowledge with a note' }).click()
  const ackField = page.locator(`#ack-${REFERRAL}`)
  await ackField.fill(ACK_TEXT)
  await card.getByRole('button', { name: 'Acknowledge', exact: true }).click()
  await expect(card.getByText('Acknowledgement sent:')).toBeVisible({ timeout: 15_000 })

  // Arrive, then open the outcome editor: its field starts empty, not with
  // the acknowledgement draft.
  await card.getByRole('button', { name: 'Mark arrived' }).click()
  await card.getByRole('button', { name: 'Record outcome' }).click()
  const outcomeField = page.locator(`#outcome-note-${REFERRAL}`)
  await expect(outcomeField).toBeVisible()
  await expect(outcomeField).toHaveValue('')

  // Typing in the outcome draft stays in the outcome draft.
  await outcomeField.fill(OUTCOME_TEXT)
  // The first match is the editor toggle; the second is the form's submit.
  await card.getByRole('button', { name: 'Record outcome' }).first().click()
  await expect(outcomeField).toHaveCount(0)
  await card.getByRole('button', { name: 'Record outcome' }).first().click()
  await expect(outcomeField).toHaveValue(OUTCOME_TEXT)
})
