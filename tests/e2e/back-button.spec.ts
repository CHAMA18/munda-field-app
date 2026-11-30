import { test, expect, type BrowserContext, type Page } from '@playwright/test'

/**
 * Temporary harness: drives the same handlers Android's back button reaches,
 * against the real signed-in app from the existing E2E fixtures. Android
 * delivers the press through src/lib/native.ts, which calls runBackHandler();
 * this calls that function directly in the page.
 */

const WORKER_TOKEN = 'e2e-id-token'
const WORKER_EMAIL = 'tendai@chikwanda.munda.health'
const PASSCODE = '2011'

async function stubFirebase(context: BrowserContext) {
  const account = {
    localId: 'e2e-field-worker',
    email: WORKER_EMAIL,
    emailVerified: true,
    passwordHash: '',
    providerUserInfo: [],
    validSince: '0',
    lastLoginAt: '1',
    createdAt: '1',
  }

  await context.route('https://identitytoolkit.googleapis.com/**', async (route) => {
    const url = route.request().url()
    if (url.includes(':signInWithPassword')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          kind: 'identitytoolkit#VerifyPasswordResponse',
          ...account,
          displayName: 'Tendai Moyo',
          idToken: WORKER_TOKEN,
          registered: true,
          refreshToken: 'e2e-refresh-token',
          expiresIn: '3600',
        }),
      })
    }
    if (url.includes(':lookup')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ kind: 'identitytoolkit#GetAccountInfoResponse', users: [account] }),
      })
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' })
  })

  await context.route('https://securetoken.googleapis.com/**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        access_token: WORKER_TOKEN,
        expires_in: '3600',
        token_type: 'Bearer',
        refresh_token: 'e2e-refresh-token',
        id_token: WORKER_TOKEN,
        user_id: 'e2e-field-worker',
        project_id: 'munda-bbe80',
      }),
    }),
  )
}

async function signIn(page: Page) {
  await page.getByLabel('Clinic email').fill(WORKER_EMAIL)
  await page.getByLabel('Password', { exact: true }).fill('e2e-password')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
}

async function typePasscode(page: Page) {
  for (const [index, digit] of [...PASSCODE].entries()) {
    await page.getByLabel(`Passcode digit ${index + 1} of 4`).fill(digit)
  }
}

async function provision(page: Page) {
  await expect(page.getByRole('heading', { name: 'Set up this device.' })).toBeVisible()
  await typePasscode(page)
  await expect(page.getByText('Confirm the passcode')).toBeVisible()
  await typePasscode(page)
  await expect(page.locator('nav.side-nav')).toBeVisible({ timeout: 30_000 })
  await expect(
    page.getByRole('button', { name: /Today's round, 0 of 1 recorded/ }),
  ).toBeVisible({ timeout: 30_000 })
}

test('back closes the referral, then the visit, then returns to the previous tab', async ({
  context,
  page,
}) => {
  await stubFirebase(context)
  await page.goto('/app.html')
  await signIn(page)
  await provision(page)

  const back = () =>
    page.evaluate(async () => {
      const module = (await import('/src/lib/back.ts')) as { runBackHandler: () => boolean }
      return module.runBackHandler()
    })

  // A real press at the dashboard has nothing to close: the native layer exits.
  expect(await back()).toBe(false)

  // Dashboard → Today → a visit → its referral sheet.
  await page.locator('nav.side-nav').getByRole('button', { name: 'Today', exact: true }).click()
  await page.locator('button.visit-card', { hasText: '10:30' }).click()
  await expect(page.locator('.sheet-layer')).toHaveCount(1)

  await page.locator('button.flag', { hasText: 'Bleeding from the vagina' }).click()
  await page.getByRole('button', { name: 'Refer today' }).click()
  await expect(page.locator('.sheet-layer')).toHaveCount(2)

  // The referral sheet is on top: it closes, the visit stays.
  expect(await back()).toBe(true)
  await expect(page.locator('.sheet-layer')).toHaveCount(1)
  await expect(page.locator('.sheet-title h2').first()).toBeVisible()

  // Now the visit closes and Today is still the screen.
  expect(await back()).toBe(true)
  await expect(page.locator('.sheet-layer')).toHaveCount(0)
  await expect(page.locator('.side-link--on').first()).toContainText('Today')

  // Back returns to the dashboard, which was the tab before Today.
  expect(await back()).toBe(true)
  await expect(page.locator('.side-link--on').first()).toContainText('Dashboard')

  // At the dashboard nothing claims the press any more.
  expect(await back()).toBe(false)
})
