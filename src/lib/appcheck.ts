import type { AppCheck } from 'firebase/app-check'

/**
 * Firebase App Check for the two surfaces that talk to the district.
 *
 * The site key is public (it is the reCAPTCHA Enterprise key registered in the
 * Firebase console), so it is a build-time value, not a secret. With no key the
 * app still runs; the Worker decides whether it accepts an unattested caller
 * (`APP_CHECK_REQUIRED`).
 *
 * On localhost, set `VITE_FIREBASE_APPCHECK_DEBUG_TOKEN` to the debug token the
 * Firebase console prints (or `true` to print a fresh one). The SDK only reads
 * the global below before it is initialised, so it is set immediately before.
 */

const SITE_KEY = (import.meta.env.VITE_FIREBASE_APPCHECK_SITE_KEY ?? '').trim()
const DEBUG_TOKEN = (import.meta.env.VITE_FIREBASE_APPCHECK_DEBUG_TOKEN ?? '').trim()

/** Whether this build has an App Check provider at all. */
export const appCheckConfigured = (): boolean => Boolean(SITE_KEY)

let instance: Promise<AppCheck | null> | null = null

function appCheck(): Promise<AppCheck | null> {
  instance ??= (async () => {
    if (!SITE_KEY) return null
    // Imported only when a site key exists, so builds without App Check (and
    // tests) never load the Firebase app module at all.
    const [{ initializeAppCheck, ReCaptchaEnterpriseProvider }, { firebaseApp }] = await Promise.all([
      import('firebase/app-check'),
      import('./firebase'),
    ])
    const app = await firebaseApp()

    if (import.meta.env.DEV && DEBUG_TOKEN) {
      const scope = self as unknown as { FIREBASE_APPCHECK_DEBUG_TOKEN?: string | boolean }
      scope.FIREBASE_APPCHECK_DEBUG_TOKEN = DEBUG_TOKEN === 'true' ? true : DEBUG_TOKEN
    }

    return initializeAppCheck(app, {
      provider: new ReCaptchaEnterpriseProvider(SITE_KEY),
      isTokenAutoRefreshEnabled: true,
    })
  })().catch(() => null)

  return instance
}

/**
 * A short-lived App Check token for one district request, or null when App Check
 * is not configured here. A failed attestation is not fatal to the local app:
 * the request goes without the header and the Worker answers as it sees fit.
 */
export async function appCheckToken(): Promise<string | null> {
  const check = await appCheck()
  if (!check) return null

  try {
    const { getToken } = await import('firebase/app-check')
    const { token } = await getToken(check, false)
    return token
  } catch {
    return null
  }
}
