/**
 * Firebase web SDK, shared by the three surfaces: landing (`index.html`), the field
 * app (`app.html`) and the clinic desk (`clinic.html`).
 *
 * The per-platform identifiers below are this web app's own (apiKey, appId,
 * measurementId — all public identifiers, not secrets). The project identity is
 * read at build time from `google-services.json`, the native config for the same
 * project, so the two platforms cannot disagree about which project they use.
 *
 * The SDK is imported lazily: the field app has to start on a device with no
 * signal, so the analytics payload must never hold up first paint. Analytics is
 * best-effort — a blocked script, an unsupported browser or an offline device
 * leaves the app untouched.
 */

import { appUrl } from './api'
import { isNativeApp } from './native'
import {
  nativeGoogleConfigured,
  nativeGoogleIdToken,
  nativeGoogleSignOut,
} from './nativeGoogle'

export const firebaseConfig = {
  // Web app registration.
  apiKey: 'AIzaSyBOUwcqXL1momjrO_j9nHdjpuLMUU6TCUA',
  appId: '1:960362054271:web:353132c2ea32693df6754a',
  measurementId: 'G-G261ZMHQ10',
  // Project identity, from google-services.json (the Android app's config).
  // Its `current_key` is registered for the Android package, so the web app keeps
  // its own apiKey above.
  projectId: __FIREBASE_NATIVE__.projectId,
  authDomain: `${__FIREBASE_NATIVE__.projectId}.firebaseapp.com`,
  storageBucket: __FIREBASE_NATIVE__.storageBucket,
  messagingSenderId: __FIREBASE_NATIVE__.projectNumber,
} as const

if (import.meta.env.DEV && !firebaseConfig.appId.startsWith(`1:${firebaseConfig.messagingSenderId}:`)) {
  console.warn(
    `[firebase] web appId ${firebaseConfig.appId} does not belong to project ${firebaseConfig.projectId}`,
  )
}

export type Surface = 'landing' | 'field' | 'clinic'

export interface SignedInUser {
  uid: string
  email: string
  /** False until the worker opens the verification link Firebase sent. */
  emailVerified: boolean
}

let booted: Promise<void> | null = null
let appPromise: Promise<import('firebase/app').FirebaseApp> | null = null
let authSdk: Promise<typeof import('firebase/auth')> | null = null

const loadAuth = () => (authSdk ??= (async () => {
  const sdk = await import('firebase/auth')
  if (__MUNDA_DEMO_AUTH__) sdk.connectAuthEmulator(sdk.getAuth(await firebaseApp()), __MUNDA_DEMO_AUTH__.origin, { disableWarnings: true })
  return sdk
})())

/** The one Firebase app for this page, created on first use. */
export async function firebaseApp() {
  appPromise ??= (async () => {
    const { getApps, initializeApp } = await import('firebase/app')
    return getApps()[0] ?? initializeApp(__MUNDA_DEMO_AUTH__
      ? { projectId: __MUNDA_DEMO_AUTH__.projectId, apiKey: 'munda-demo' }
      : firebaseConfig)
  })()
  return appPromise
}

/**
 * The worker's Firebase session. Auth keeps it in the browser's own storage, so
 * on a device that has signed in once `currentUser` is restored with no network —
 * that is what keeps the field app usable offline.
 */
export async function watchAuthUser(
  onChange: (user: SignedInUser | null) => void,
): Promise<() => void> {
  const [{ getAuth, onAuthStateChanged }] = await Promise.all([loadAuth(), firebaseApp()])
  return onAuthStateChanged(getAuth(await firebaseApp()), (user) =>
    onChange(
      user ? { uid: user.uid, email: user.email ?? '', emailVerified: user.emailVerified } : null,
    ),
  )
}

export type SignInOutcome = { ok: true; email: string } | { ok: false; message: string }

function authMessage(error: unknown): string {
  const code = (error as { code?: string })?.code ?? ''
  if (import.meta.env.DEV) console.warn('[auth]', code, error)
  switch (code) {
    case 'auth/configuration-not-found':
    case 'auth/operation-not-allowed':
      return 'Email/password sign-in is not enabled for this Firebase project yet.'
    case 'auth/network-request-failed':
      return 'No signal. This device needs the district once before it can open offline.'
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
    case 'auth/user-not-found':
      return 'That email and password do not match a district account.'
    case 'auth/invalid-email':
      return 'That email address is not valid.'
    case 'auth/too-many-requests':
      return 'Too many attempts. Wait a moment, then try again.'
    case 'auth/popup-closed-by-user':
      return 'Google sign-in was closed before it finished.'
    case 'auth/popup-blocked':
    case 'auth/cancelled-popup-request':
      return 'This browser blocked the Google window. Allow pop-ups for this site and try again.'
    case 'auth/unauthorized-domain':
      // The origin, not the provider, is missing from Firebase's allowlist.
      return `This address (${window.location.origin}) is not authorized for sign-in. Open the app at localhost in development, or add this domain under Authentication → Settings → Authorized domains in the Firebase console.`
    case 'auth/account-exists-with-different-credential':
      return 'That email already signs in another way. Use its password, or ask the clinic for help.'
    case 'auth/email-already-in-use':
      return 'That email already has an account — sign in instead.'
    case 'auth/weak-password':
      return 'Use at least eight characters for the password.'
    case 'auth/user-disabled':
      return 'That account has been disabled. Ask the clinic.'
    default:
      return 'Sign-in failed. Try again when you have signal.'
  }
}

export async function signInWithEmail(email: string, password: string): Promise<SignInOutcome> {
  const [{ getAuth, signInWithEmailAndPassword }] = await Promise.all([loadAuth(), firebaseApp()])
  try {
    const credential = await signInWithEmailAndPassword(
      getAuth(await firebaseApp()),
      email.trim(),
      password,
    )
    return { ok: true, email: credential.user.email ?? email.trim() }
  } catch (error) {
    return { ok: false, message: authMessage(error) }
  }
}

/**
 * Continue with Google. A popup is the normal path; when the browser blocks it
 * the SDK redirects instead, and the session is restored by `watchAuthUser`
 * when the page comes back.
 */
/**
 * The installed app's Google path.
 *
 * The native picker (Google Sign-In SDK on iOS, Credential Manager on Android)
 * returns a Google ID token. The Firebase web SDK accepts that token as a
 * credential, which produces exactly the session the email/password path
 * produces — so the passcode gate, the vault and the district's token check all
 * keep working unchanged. No Google page is ever opened inside the WebView,
 * which is what Google refuses.
 */
async function signInWithGoogleNative(): Promise<SignInOutcome> {
  if (!nativeGoogleConfigured()) {
    return {
      ok: false,
      message:
        'Google sign-in is not set up in this build. Use your district email and password, or ask the clinic for a build with a Google client id.',
    }
  }

  try {
    const idToken = await nativeGoogleIdToken()
    const [{ GoogleAuthProvider, getAuth, signInWithCredential }] = await Promise.all([
      loadAuth(),
      firebaseApp(),
    ])
    const signedIn = await signInWithCredential(
      getAuth(await firebaseApp()),
      GoogleAuthProvider.credential(idToken),
    )
    return { ok: true, email: signedIn.user.email ?? '' }
  } catch (error) {
    const code = (error as { code?: string })?.code ?? ''
    if (import.meta.env.DEV) console.warn('[auth] google native', code, error)

    // The worker closing the account picker is not a failure to report as one.
    if (code === 'USER_CANCELLED') {
      return { ok: false, message: 'Google sign-in was closed before it finished.' }
    }
    return { ok: false, message: nativeAuthMessage(error) }
  }
}

/**
 * The native picker fails in ways the Firebase codes do not describe: a device
 * with no Google account, a build Google does not recognise, or a flat signal.
 * Each one has a different next step for the worker, so say which it is.
 */
function nativeAuthMessage(error: unknown): string {
  const message = String((error as { message?: string })?.message ?? '')
  if (/no credentials available/i.test(message)) {
    return 'No Google account is on this device yet. Add the district account in the device settings, then try again — or use your email and password.'
  }
  if (/DEVELOPER_ERROR|ApiException: 10/i.test(message)) {
    return 'Google does not recognise this build yet (package name and signing key), or Google sign-in is not enabled for the project. Use your district email and password for now.'
  }
  if (/network|timeout|unable to resolve host/i.test(message)) {
    return 'No signal. This device needs the district once before it can open offline.'
  }
  return authMessage(error)
}

export async function signInWithGoogle(): Promise<SignInOutcome> {
  if (__MUNDA_DEMO_AUTH__) return { ok: false, message: 'Select Use Credentials to sign in with a local demo account.' }
  const [{ getAuth, GoogleAuthProvider, signInWithPopup, signInWithRedirect }] =
    await Promise.all([loadAuth(), firebaseApp()])
  // Google blocks OAuth in an embedded WebView, so the installed app uses the
  // native picker and exchanges its ID token for this same Firebase session.
  // Built without a client id, the build says so rather than failing silently.
  if (isNativeApp()) return signInWithGoogleNative()

  const auth = getAuth(await firebaseApp())
  const provider = new GoogleAuthProvider()
  provider.setCustomParameters({ prompt: 'select_account' })

  try {
    const credential = await signInWithPopup(auth, provider)
    return { ok: true, email: credential.user.email ?? '' }
  } catch (error) {
    const code = (error as { code?: string })?.code ?? ''
    if (import.meta.env.DEV) console.warn('[auth] google', code, error)

    if (code === 'auth/operation-not-allowed') {
      return { ok: false, message: 'Google sign-in is not enabled for this Firebase project yet.' }
    }
    if (code === 'auth/popup-blocked') {
      try {
        await signInWithRedirect(auth, provider)
        return { ok: true, email: '' }
      } catch (redirectError) {
        return { ok: false, message: authMessage(redirectError) }
      }
    }
    return { ok: false, message: authMessage(error) }
  }
}

/**
 * Create a Firebase account with a clinic email. This only creates the login:
 * the clinic still adds the email to its roster (`MUNDA_ROSTER`) before a round
 * or queue will load for it.
 */
export async function registerWithEmail(
  email: string,
  password: string,
): Promise<SignInOutcome> {
  const [{ getAuth, createUserWithEmailAndPassword }] = await Promise.all([
    loadAuth(),
    firebaseApp(),
  ])

  try {
    const credential = await createUserWithEmailAndPassword(
      getAuth(await firebaseApp()),
      email.trim(),
      password,
    )
    // The account is usable only once this address is confirmed: the district
    // roster is keyed by email, so an unconfirmed address could otherwise be
    // claimed by whoever typed it first.
    const { sendEmailVerification } = await import('firebase/auth')
    await sendEmailVerification(credential.user, {
      url: appUrl('/app.html'),
    }).catch(() => {
      // The verification card can resend it; the account still exists.
    })
    return { ok: true, email: credential.user.email ?? email.trim() }
  } catch (error) {
    return { ok: false, message: authMessage(error) }
  }
}

type AuthReturnPath = '/app.html' | '/admin.html'

/** Send the confirmation email again, for an account that has not opened it. */
export async function resendVerificationEmail(returnPath: AuthReturnPath = '/app.html'): Promise<SignInOutcome> {
  const [{ getAuth, sendEmailVerification }] = await Promise.all([loadAuth(), firebaseApp()])
  const user = getAuth(await firebaseApp()).currentUser
  if (!user) return { ok: false, message: 'Sign in again to confirm this email.' }
  try {
    await sendEmailVerification(user, { url: appUrl(returnPath) })
    return { ok: true, email: user.email ?? '' }
  } catch (error) {
    const code = (error as { code?: string })?.code ?? ''
    if (code === 'auth/too-many-requests') {
      return { ok: false, message: 'A link was just sent. Wait a minute before asking again.' }
    }
    return { ok: false, message: authMessage(error) }
  }
}

/**
 * Re-read the account from Firebase. Opening the verification link happens in
 * another tab, so the device has to ask again rather than trust its cached user.
 */
export async function refreshAuthUser(): Promise<SignedInUser | null> {
  const { getAuth } = await loadAuth()
  const user = getAuth(await firebaseApp()).currentUser
  if (!user) return null
  try {
    await user.reload()
  } catch {
    // Offline: keep the cached state; the district gate will answer when online.
  }
  return { uid: user.uid, email: user.email ?? '', emailVerified: user.emailVerified }
}

/**
 * Send the Firebase password-reset email and return to the requesting workspace.
 */
export async function requestPasswordReset(email: string, returnPath: AuthReturnPath = '/app.html'): Promise<SignInOutcome> {
  const [{ getAuth, sendPasswordResetEmail }] = await Promise.all([loadAuth(), firebaseApp()])
  try {
    await sendPasswordResetEmail(getAuth(await firebaseApp()), email.trim(), {
      url: appUrl(returnPath),
    })
    return { ok: true, email: email.trim() }
  } catch (error) {
    const code = (error as { code?: string })?.code ?? ''
    if (import.meta.env.DEV) console.warn('[auth] reset', code, error)
    switch (code) {
      case 'auth/user-not-found':
        return {
          ok: false,
          message: 'There is no district account with that email. Ask the clinic to add you.',
        }
      case 'auth/invalid-email':
        return { ok: false, message: 'That email address is not valid.' }
      case 'auth/network-request-failed':
        return {
          ok: false,
          message: 'No signal. Ask for the reset link where this device has a connection.',
        }
      case 'auth/too-many-requests':
        return { ok: false, message: 'Too many reset requests. Wait a few minutes, then try again.' }
      case 'auth/operation-not-allowed':
      case 'auth/configuration-not-found':
        return { ok: false, message: 'Password reset is not enabled for this project yet.' }
      default:
        return {
          ok: false,
          message: 'The reset link could not be sent. Try again when you have signal.',
        }
    }
  }
}

export async function signOutFirebase(): Promise<void> {
  const [{ getAuth, signOut }] = await Promise.all([loadAuth(), firebaseApp()])
  await signOut(getAuth(await firebaseApp()))
  // The installed app must also forget the native Google account, or the next
  // tap on the button would silently pick the worker who just signed out.
  if (isNativeApp()) await nativeGoogleSignOut().catch(() => {})
}

/**
 * The bearer token for the district API, or null when nobody is signed in.
 * Throws when the cached token has expired and cannot be refreshed without
 * signal — the caller treats that like any other dropped connection.
 */
export async function currentIdToken(expectedUid?: string): Promise<string | null> {
  const { getAuth } = await loadAuth()
  const user = getAuth(await firebaseApp()).currentUser
  if (!user || (expectedUid && user.uid !== expectedUid)) return null
  return user.getIdToken()
}

/** Initialise Firebase once per page and record a surface-tagged page view. */
export function initFirebase(surface: Surface): Promise<void> {
  if (__MUNDA_DEMO_AUTH__ || typeof window === 'undefined') return Promise.resolve()

  booted ??= (async () => {
    const analytics = await import('firebase/analytics')

    const app = await firebaseApp()
    if (!firebaseConfig.measurementId) return
    if (!(await analytics.isSupported())) return

    analytics.logEvent(analytics.getAnalytics(app), 'page_view', {
      page_title: document.title,
      page_location: window.location.href,
      page_surface: surface,
    })
  })().catch(() => {
    // Offline, blocked or unsupported: the demo works without analytics.
  })

  return booted
}
