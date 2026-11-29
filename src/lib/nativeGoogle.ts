/**
 * Google sign-in inside the installed app.
 *
 * Google refuses OAuth inside an embedded WebView (`disallowed_useragent`), so
 * the browser's popup/redirect path can never work in the Capacitor shell. The
 * supported flow is the native account picker:
 *
 *   Google Sign-In SDK / Credential Manager  →  Google ID token
 *        →  Firebase `signInWithCredential(GoogleAuthProvider.credential(idToken))`
 *
 * The exchange happens in the Firebase *web* SDK, which the rest of the app
 * already uses. That matters: the session keeps the same shape and persistence,
 * `watchAuthUser` and `currentIdToken()` are untouched, and the district Worker
 * still verifies an ordinary Firebase ID token. No native Firebase SDK and no
 * `google-services.json` for this bundle id are needed.
 *
 * Configuration is build-time (see NATIVE.md):
 * - `VITE_GOOGLE_WEB_CLIENT_ID` — the OAuth **web** client id of the Firebase
 *   project. Android's Credential Manager expects it as the server client id.
 * - `VITE_GOOGLE_IOS_CLIENT_ID` — the OAuth **iOS** client id, plus its reversed
 *   form as a URL scheme in Info.plist.
 *
 * Everything is imported lazily so the browser build never loads the native
 * plugin, and a build without these values simply reports that Google is not
 * configured instead of failing at startup.
 */

const WEB_CLIENT_ID = String(import.meta.env.VITE_GOOGLE_WEB_CLIENT_ID ?? '').trim()
const IOS_CLIENT_ID = String(import.meta.env.VITE_GOOGLE_IOS_CLIENT_ID ?? '').trim()

/** Whether this build has a Google client id at all. */
export const nativeGoogleConfigured = (): boolean => Boolean(WEB_CLIENT_ID)

let ready: Promise<typeof import('@capgo/capacitor-social-login')> | null = null

async function socialLogin() {
  ready ??= (async () => {
    const sdk = await import('@capgo/capacitor-social-login')
    await sdk.SocialLogin.initialize({
      google: {
        webClientId: WEB_CLIENT_ID,
        mode: 'online',
        ...(IOS_CLIENT_ID
          ? { iOSClientId: IOS_CLIENT_ID, iOSServerClientId: WEB_CLIENT_ID }
          : {}),
      },
    })
    return sdk
  })()
  return ready
}

/**
 * Run the native account picker and return the Google ID token.
 * Throws with `code === 'USER_CANCELLED'` when the worker closes it.
 */
export async function nativeGoogleIdToken(): Promise<string> {
  const { SocialLogin } = await socialLogin()
  const login = await SocialLogin.login({ provider: 'google', options: {} })
  const result = login.result
  const idToken = result.responseType === 'online' ? result.idToken : null
  if (!idToken) throw new Error('Google did not return an ID token.')
  return idToken
}

/**
 * Forget the Google account on this device, so "Sign out" means signed out:
 * without this the picker would offer the last account again on one tap.
 */
export async function nativeGoogleSignOut(): Promise<void> {
  if (!nativeGoogleConfigured()) return
  const { SocialLogin } = await socialLogin()
  await SocialLogin.logout({ provider: 'google' })
}
