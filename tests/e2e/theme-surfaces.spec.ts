import { test, expect } from '@playwright/test'
import { provision, signIn as signInField, stubFirebase, WORKER_EMAIL } from './support/field-sign-in'
import { signInDesk, stubDeskFirebase } from './support/desk-sign-in'
import { expectDarkSurfaces } from './support/theme-audit'

/**
 * The dark theme, checked in a real browser on every portal.
 *
 * Each test signs in for real, applies the dark theme, and then asserts two
 * things about the live DOM: no panel-sized surface is still painted light, and
 * no text falls below a readable contrast against what is actually behind it.
 * The second check is what catches the failure mode we hit twice — a cream
 * sidebar with pale ink on it, and white labels on the light clay fill.
 *
 * The light-theme equivalent needs no test: light is the design's default and
 * every surface is proven there by the other specs.
 */

const DARK = () => {
  try {
    localStorage.setItem('munda-theme', 'dark')
  } catch {}
}

test('field app: dark mode leaves no light panel or unreadable text', async ({ context, page }) => {
  await context.addInitScript(DARK)
  await stubFirebase(context)
  await page.goto('/app.html')
  await signInField(page)
  await provision(page)
  await expect(page.locator('.side')).toBeVisible()
  await expectDarkSurfaces(page, 'field app')
})

test('clinic desk: dark mode leaves no light panel or unreadable text', async ({ context, page }) => {
  await context.addInitScript(DARK)
  await stubDeskFirebase(context, {
    token: 'e2e-clinic-token',
    email: 'desk@chikwanda.munda.health',
    name: 'Sister Rudo',
    uid: 'e2e-clinic-desk',
  })
  await page.goto('/clinic.html')
  await signInDesk(page, 'desk@chikwanda.munda.health', 'Clinic email')
  // Desk width: the sections live in the sidebar rail.
  await expect(page.locator('.clinic-sidebar')).toBeVisible({ timeout: 30_000 })
  await expectDarkSurfaces(page, 'clinic desk')
})

test('district: dark mode leaves no light panel or unreadable text', async ({ context, page }) => {
  await context.addInitScript(DARK)
  await stubDeskFirebase(context, {
    token: 'e2e-admin-token',
    email: 'admin@chikwanda.munda.health',
    name: 'District Officer',
    uid: 'e2e-district-admin',
  })
  await page.goto('/admin.html')
  await signInDesk(page, 'admin@chikwanda.munda.health', 'Administrator email')
  await expect(page.locator('.admin-rail')).toBeVisible({ timeout: 30_000 })
  await expectDarkSurfaces(page, 'district')
})

test('the field worker email is the one the roster names', async () => {
  // Keeps the worker fixture and the roster in step: a silent rename would make
  // the sign-in above fail with an unhelpful district 403.
  expect(WORKER_EMAIL).toBe('tendai@chikwanda.munda.health')
})
