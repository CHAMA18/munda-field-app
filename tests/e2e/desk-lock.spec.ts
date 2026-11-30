import { test, expect } from '@playwright/test'
import { signInDesk, stubDeskFirebase } from './support/desk-sign-in'

/**
 * A shared desk must not sit on named household records with the session open.
 *
 * Two ways in: the drawer's "Lock now" for the nurse who is about to walk away,
 * and the idle timeout for the one who forgot. Both end the Firebase session —
 * unlocking signs the same account in again with its password — so nothing
 * behind the lock screen is reachable until that happens.
 */

const CLINIC = {
  token: 'e2e-clinic-token',
  email: 'desk@chikwanda.munda.health',
  name: 'Sister Rudo',
  uid: 'e2e-clinic-desk',
}
const ADMIN = {
  token: 'e2e-admin-token',
  email: 'admin@chikwanda.munda.health',
  name: 'District Officer',
  uid: 'e2e-district-admin',
}

test('clinic desk: the drawer locks it and the password opens it again', async ({ context, page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await stubDeskFirebase(context, CLINIC)
  await page.goto('/clinic.html')
  await signInDesk(page, CLINIC.email, 'Clinic email')
  await expect(page.locator('.clinic-tabs')).toBeVisible({ timeout: 30_000 })

  await page.locator('.clinic-menu').click()
  await page.getByRole('button', { name: 'Lock now' }).click()

  await expect(page.getByRole('heading', { name: 'Enter your password to unlock.' })).toBeVisible()
  await expect(page.locator('.clinic-tabs')).toHaveCount(0)
  await expect(page.getByText(CLINIC.email)).toBeVisible()

  await page.getByLabel('Password').fill('not-the-password')
  await page.getByRole('button', { name: 'Unlock' }).click()
  await expect(page.locator('.auth-error')).toBeVisible()
  await expect(page.locator('.clinic-tabs')).toHaveCount(0)

  await page.getByLabel('Password').fill('e2e-password')
  await page.getByRole('button', { name: 'Unlock' }).click()
  await expect(page.locator('.clinic-tabs')).toBeVisible({ timeout: 30_000 })
})

test('district desk: ten idle minutes lock it', async ({ context, page }) => {
  await page.clock.install()
  await page.setViewportSize({ width: 390, height: 844 })
  await stubDeskFirebase(context, ADMIN)
  await page.goto('/admin.html')
  await signInDesk(page, ADMIN.email, 'Administrator email')
  await expect(page.locator('.admin-rail')).toBeVisible({ timeout: 30_000 })

  await page.clock.fastForward(10 * 60_000 + 1_000)
  await expect(page.getByRole('heading', { name: 'Enter your password to unlock.' })).toBeVisible({ timeout: 15_000 })
  await expect(page.locator('.admin-rail')).toHaveCount(0)

  await page.getByLabel('Password').fill('e2e-password')
  await page.getByRole('button', { name: 'Unlock' }).click()
  await expect(page.locator('.admin-rail')).toBeVisible({ timeout: 30_000 })
})

test('a lock action ends the session rather than hiding the desk', async ({ context, page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await stubDeskFirebase(context, ADMIN)
  await page.goto('/admin.html')
  await signInDesk(page, ADMIN.email, 'Administrator email')
  await expect(page.locator('.admin-rail')).toBeVisible({ timeout: 30_000 })

  await page.locator('.admin-menu').click()
  await page.getByRole('button', { name: 'Lock now' }).click()
  await expect(page.getByRole('heading', { name: 'Enter your password to unlock.' })).toBeVisible()

  // "Use a different account" leaves the desk signed out, not half-unlocked.
  await page.getByRole('button', { name: 'Use a different account' }).click()
  await expect(page.getByRole('heading', { name: /Sign in/ })).toBeVisible({ timeout: 15_000 })
  await expect(page.locator('.admin-rail')).toHaveCount(0)
})
