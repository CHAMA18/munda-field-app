import { expect, type BrowserContext, type Page } from '@playwright/test'

export const WORKER_TOKEN = 'e2e-id-token'
export const WORKER_EMAIL = 'tendai@chikwanda.munda.health'
const PASSCODE = '2011'
export async function stubFirebase(context: BrowserContext) {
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

export async function signIn(page: Page) {
  await page.getByLabel('Clinic email').fill(WORKER_EMAIL)
  await page.getByLabel('Password', { exact: true }).fill('e2e-password')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
}

async function typePasscode(page: Page) {
  for (const [index, digit] of [...PASSCODE].entries()) {
    await page.getByLabel(`Passcode digit ${index + 1} of 4`).fill(digit)
  }
}

/** First run: choose the passcode, then confirm it. */
export async function provision(page: Page) {
  await expect(page.getByRole('heading', { name: 'Set up this device.' })).toBeVisible()
  await typePasscode(page)
  await expect(page.getByText('Confirm the passcode')).toBeVisible({ timeout: 30_000 })
  await typePasscode(page)
  // The header, not the sidebar: a phone deliberately has no sidebar, and this
  // helper is used at both desk and phone viewports.
  await expect(page.locator('.app-header')).toBeVisible({ timeout: 30_000 })
  // Provisioning pulls the round in the background: let it land before the
  // reload below, or the in-flight morning sync is aborted. The count is read
  // from the round itself rather than the sidebar button, which a phone does
  // not have.
  await expect(
    page.getByText('0 of 1 recorded').first(),
  ).toBeVisible({ timeout: 30_000 })
}

export async function unlock(page: Page) {
  await expect(page.getByRole('heading', { name: 'Unlock this device.' })).toBeVisible()
  await typePasscode(page)
  await expect(page.locator('nav.side-nav')).toBeVisible({ timeout: 30_000 })
}

