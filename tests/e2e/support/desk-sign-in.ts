import { type BrowserContext, type Page } from '@playwright/test'

/**
 * Firebase Auth is not enabled for the demo project, so the desk sign-ins stub
 * the identity provider at the network boundary. The browser still keeps a real
 * Firebase session; only the token comes from here. The dev server accepts the
 * tokens named by its own environment (`vite.config.ts`), and the roster in
 * `playwright.config.ts` decides which role that token maps to.
 */

interface DeskAccount {
  token: string
  email: string
  name: string
  /** Must match the uid the dev server's token seam reports for this token. */
  uid: string
}

const account = ({ email, name, uid }: DeskAccount) => ({
  localId: uid,
  email,
  emailVerified: true,
  displayName: name,
  passwordHash: '',
  providerUserInfo: [],
  validSince: '0',
  lastLoginAt: '1',
  createdAt: '1',
})

export async function stubDeskFirebase(context: BrowserContext, details: DeskAccount) {
  const user = account(details)
  await context.route('https://identitytoolkit.googleapis.com/**', async (route) => {
    const url = route.request().url()
    if (url.includes(':signInWithPassword')) {
      // Reject a wrong password, so the lock screen's failure path is real.
      const body = route.request().postData() ?? ''
      if (body.includes('not-the-password') || body.includes('wrong')) {
        return route.fulfill({
          status: 400,
          contentType: 'application/json',
          body: JSON.stringify({ error: { code: 400, message: 'INVALID_PASSWORD' } }),
        })
      }
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          kind: 'identitytoolkit#VerifyPasswordResponse',
          ...user,
          idToken: details.token,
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
        body: JSON.stringify({ kind: 'identitytoolkit#GetAccountInfoResponse', users: [user] }),
      })
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' })
  })
  await context.route('https://securetoken.googleapis.com/**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        access_token: details.token,
        expires_in: '3600',
        token_type: 'Bearer',
        refresh_token: 'e2e-refresh-token',
        id_token: details.token,
        user_id: user.localId,
        project_id: 'munda-bbe80',
      }),
    }),
  )
}

/** Fills the desk sign-in form and signs in. */
export async function signInDesk(page: Page, email: string, emailLabel: string) {
  await page.getByLabel(emailLabel).fill(email)
  await page.getByLabel('Password', { exact: true }).fill('e2e-password')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
}
