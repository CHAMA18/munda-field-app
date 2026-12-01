import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import { SIGNED_OUT_KEY, STORAGE_KEY, useApp } from '../store'
import { vaultExists } from '../lib/vault'
import { useDistrictRole } from '../lib/access'
import { getDemoSignIn, readSignInFields } from '../lib/credentials'
import { clearSignOutMark, countsAsSignIn, signedOutOnPurpose } from '../lib/demoSession'
import { t, type Locale } from '../lib/i18n'
import { isNativeApp } from '../lib/native'
import {
  currentIdToken,
  refreshAuthUser,
  registerWithEmail,
  requestPasswordReset,
  resendVerificationEmail,
  signInWithEmail,
  signInWithGoogle,
  signOutFirebase,
  watchAuthUser,
  type SignedInUser,
} from '../lib/firebase'
import { AuthShell } from './AuthShell'
import { GoogleMark } from './GoogleMark'
import { Icon } from './Icon'
import { LanguagePicker } from './LanguagePicker'
import { SignInRoleSwitcher } from './SignInRoleSwitcher'
import { UseCredentials } from './UseCredentials'

const PIN_LENGTH = 4
const EMPTY_PIN = Array(PIN_LENGTH).fill('')

/**
 * A tab that signed out of the demo on purpose is not reopened by the demo: the
 * sign-out would look like a button that does nothing.
 */
function signedOutInThisTab(): boolean {
  return signedOutOnPurpose(window.sessionStorage, SIGNED_OUT_KEY)
}

function initials(name: string) {
  return name
    .split(' ')
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .join('')
}

export function SignIn() {
  const online = useApp((state) => state.signal === 'online')
  const signIn = useApp((state) => state.signIn)
  const resetDevice = useApp((state) => state.resetDevice)
  const language = useApp((state) => state.language)
  const reviewed = useApp((state) => state.reviewedPacks)
  const setLanguage = useApp((state) => state.setLanguage)
  const chosenLanguage = useRef<Locale | null>(null)

  function changeLanguage(next: Locale) {
    chosenLanguage.current = next
    setLanguage(next)
  }

  /** undefined while the cached Firebase session is being restored. */
  const [user, setUser] = useState<SignedInUser | null | undefined>(undefined)
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [authError, setAuthError] = useState('')
  const [authBusy, setAuthBusy] = useState(false)
  const [resetting, setResetting] = useState(false)
  const [resetSentTo, setResetSentTo] = useState('')
  const [verifying, setVerifying] = useState(false)
  const [verifyNote, setVerifyNote] = useState('')
  /** Wrong-passcode cooldown: four digits are guessable without one. */
  const [cooldown, setCooldown] = useState(0)
  const failures = useRef(0)
  const [mode, setMode] = useState<'signin' | 'register'>(() =>
    new URLSearchParams(window.location.search).get('mode') === 'register' ? 'register' : 'signin',
  )
  const [confirm, setConfirm] = useState('')

  const [digits, setDigits] = useState<string[]>(EMPTY_PIN)
  /** The demo device's fixed passcode, filled in once it is known. */
  const [demoPin, setDemoPin] = useState<string | null>(null)
  /** The demo device's own account, so a stale session can be handed back. */
  /** The demo credentials route had no passcode, so the screen asks as usual. */
  const [demoPinMissed, setDemoPinMissed] = useState(false)
  const [error, setError] = useState('')
  const [checking, setChecking] = useState(false)
  const [phase, setPhase] = useState<'opening' | 'provisioning'>('opening')
  const [hasRecords, setHasRecords] = useState<boolean | null>(null)
  /* A fresh device sets its passcode twice before the key is created. */
  const [stage, setStage] = useState<'enter' | 'confirm'>('enter')
  const [pendingPin, setPendingPin] = useState('')
  /** The demo worker this device belongs to, from the local demo server. */
  const [demoEmail, setDemoEmail] = useState<string | null>(null)
  const boxes = useRef<Array<HTMLInputElement | null>>([])

  const access = useDistrictRole('worker', user, online)
  /**
   * The demo device belongs to the demo worker. The three workspaces share one
   * origin's session, so a clinic or district sign-in in another tab can land
   * here; unlocking this device's records for that account would leave the screen
   * on "Opening your round…" for a round it can never open.
   */
  const otherDemoAccount = Boolean(
    __MUNDA_DEMO_AUTH__ && demoEmail && user &&
      user.email.trim().toLowerCase() !== demoEmail.trim().toLowerCase(),
  )
  const canUnlock = !otherDemoAccount && hasRecords !== null && (
    access.status === 'allowed' || (access.status === 'offline' && hasRecords)
  )
  const pin = digits.join('')

  // Restores from the browser's own storage with no network, which is what makes
  // a signed-in device usable in the field.
  useEffect(() => {
    let live = true
    let stop: (() => void) | undefined
    void watchAuthUser((next) => {
      if (live) setUser(next)
    })
      .then((unsubscribe) => {
        if (live) stop = unsubscribe
        else unsubscribe()
      })
      .catch(() => {
        if (live) setUser(null)
      })
    return () => {
      live = false
      stop?.()
    }
  }, [])

  // The demo device has one known passcode, so it can be filled in rather than
  // remembered. Only the local demo server answers this route.
  useEffect(() => {
    if (!__MUNDA_DEMO_AUTH__) return
    const request = new AbortController()
    let retry: ReturnType<typeof setTimeout> | undefined
    // A demo server that is still starting is not a demo without a passcode, so
    // a failed look-up is retried before the screen falls back to asking. One
    // failure used to strand the device on the unlock gate for good.
    const load = (attempt: number) => {
      void getDemoSignIn('worker', request.signal)
        .then((saved) => {
          if (request.signal.aborted) return
          setDemoEmail(saved.email)
          // An answer with no passcode is final: only an older demo omits it.
          setDemoPinMissed(!saved.passcode)
          if (saved.passcode) setDemoPin(saved.passcode)
        })
        .catch(() => {
          if (request.signal.aborted) return
          if (attempt < 4) retry = setTimeout(() => load(attempt + 1), 400 * (attempt + 1))
          else setDemoPinMissed(true)
        })
    }
    load(0)
    return () => {
      request.abort()
      if (retry) clearTimeout(retry)
    }
  }, [])

  // The demo device is also its own account: it signs in with the credentials it
  // already holds, so the field app opens on the round instead of a sign-in page.
  const demoSignInDone = useRef(false)
  /**
   * Only a page that opened with no session signs itself in. The three workspaces
   * share this origin's Firebase session, so signing the worker in from here after
   * another desk signed out would take the session away from whoever is using it —
   * the clinic desk would land back on its gate the moment it signed in.
   */
  const demoSignInAllowed = useRef(true)
  /** Whether the session the page opened with has reported yet (see demoSession). */
  const settled = useRef(false)
  useEffect(() => {
    if (user === undefined) return
    const first = !settled.current
    settled.current = true
    if (!user) return
    demoSignInAllowed.current = false
    // Only a real sign-in clears this tab's sign-out, so the demo opens next time.
    if (countsAsSignIn(first, true)) clearSignOutMark(window.sessionStorage, SIGNED_OUT_KEY)
  }, [user])
  useEffect(() => {
    if (!__MUNDA_DEMO_AUTH__ || user !== null || demoSignInDone.current) return
    if (!demoSignInAllowed.current) return
    // Someone who signed out on purpose asked for the sign-in screen, not this.
    if (signedOutInThisTab()) return
    demoSignInDone.current = true
    const request = new AbortController()
    let retry: ReturnType<typeof setTimeout> | undefined
    const signIn = (attempt: number) => {
      void getDemoSignIn('worker', request.signal)
        .then(async (saved) => {
          if (request.signal.aborted) return
          // The three workspaces share this origin's session, so another one may
          // already be signed in. Signing the demo worker in here would take the
          // session away from the desk the person is using.
          if (await currentIdToken().catch(() => null)) return
          const result = await signInWithEmail(saved.email, saved.password)
          if (!result.ok && !request.signal.aborted) setAuthError(result.message)
        })
        .catch(() => {
          // The demo server may still be coming up; a later attempt opens the device.
          if (request.signal.aborted || attempt >= 4) return
          retry = setTimeout(() => signIn(attempt + 1), 400 * (attempt + 1))
        })
    }
    signIn(0)
    return () => {
      request.abort()
      if (retry) clearTimeout(retry)
    }
  }, [user])

  // Prefill the demo passcode on the unlock and setup screens. A failed attempt
  // leaves the boxes empty so a retry is deliberate, not a blind resubmit.
  useEffect(() => {
    if (!__MUNDA_DEMO_AUTH__ || !demoPin || !canUnlock) return
    if (error || checking || cooldown > 0) return
    if (!digits.every((digit) => digit === '')) return
    setDigits(demoPin.slice(0, PIN_LENGTH).split(''))
  }, [demoPin, canUnlock, error, checking, cooldown, digits])

  // Does this device already hold an encrypted record, or is this a fresh one?
  useEffect(() => {
    let live = true
    void vaultExists(STORAGE_KEY).then((exists) => {
      if (live) setHasRecords(exists)
    })
    return () => {
      live = false
    }
  }, [])

  const submitIdentity = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (authBusy) return
    setAuthError('')

    if (mode === 'register') {
      if (password.length < 8) {
        setAuthError('Use at least eight characters for the password.')
        return
      }
      if (password !== confirm) {
        setAuthError('Those two passwords do not match.')
        return
      }
    }

    setAuthBusy(true)
    const fields = readSignInFields(event.currentTarget)
    const result =
      mode === 'register'
        ? await registerWithEmail(email, password)
        : await signInWithEmail(fields.email, fields.password)
    setAuthBusy(false)
    if (!result.ok) {
      setAuthError(result.message)
      return
    }
    // onAuthStateChanged moves the card on to the passcode.
  }

  const submitGoogle = async () => {
    if (authBusy) return
    setAuthBusy(true)
    setAuthError('')
    const result = await signInWithGoogle()
    setAuthBusy(false)
    if (!result.ok) setAuthError(result.message)
    // A successful popup is picked up by onAuthStateChanged; a redirect returns
    // to this page and restores the session the same way.
  }

  /**
   * Firebase sends the reset link to the district account. The email is the
   * only input, so an empty field is answered before a request is made.
   */
  const sendReset = async (form: HTMLFormElement | null) => {
    if (resetting) return
    setAuthError('')
    setResetSentTo('')
    const address = form ? readSignInFields(form).email : email.trim()
    if (!address) {
      setAuthError('Enter your clinic email above, then ask for the reset link.')
      document.getElementById('auth-email')?.focus()
      return
    }

    setResetting(true)
    const result = await requestPasswordReset(address)
    setResetting(false)
    if (!result.ok) {
      setAuthError(result.message)
      return
    }
    setResetSentTo(result.email)
  }

  const switchMode = (next: 'signin' | 'register') => {
    setMode(next)
    setAuthError('')
    setResetSentTo('')
    setPassword('')
    setConfirm('')

    // Keep the link the landing page used in the address bar, so a reload
    // lands on the same form the worker was filling in.
    const url = new URL(window.location.href)
    if (next === 'register') url.searchParams.set('mode', 'register')
    else url.searchParams.delete('mode')
    window.history.replaceState(null, '', url)
  }

  const leaveAccount = async () => {
    setAuthError('')
    setPassword('')
    setVerifyNote('')
    await signOutFirebase().catch(() => {})
  }

  /** Ask Firebase whether the confirmation link has been opened yet. */
  const checkVerified = async () => {
    if (verifying) return
    setVerifying(true)
    setVerifyNote('')
    const next = await refreshAuthUser()
    setVerifying(false)
    if (next) setUser(next)
    if (next && !next.emailVerified) {
      setVerifyNote('Not confirmed yet. Open the link in the email, then try again.')
    }
  }

  const resendVerification = async () => {
    if (verifying) return
    setVerifying(true)
    setVerifyNote('')
    const result = await resendVerificationEmail()
    setVerifying(false)
    setVerifyNote(result.ok ? 'A fresh link is on its way.' : result.message)
  }

  const resetEntry = () => {
    setDigits(EMPTY_PIN)
    boxes.current[0]?.focus()
  }

  useEffect(() => {
    if (cooldown <= 0) return
    const timer = window.setTimeout(() => setCooldown((seconds) => seconds - 1), 1000)
    return () => window.clearTimeout(timer)
  }, [cooldown])

  const submit = async (value: string) => {
    if (value.length !== PIN_LENGTH || checking || !user || !canUnlock) return
    if (cooldown > 0) {
      setError(`Too many tries. Wait ${cooldown}s before trying again.`)
      resetEntry()
      return
    }

    // First run: choose the passcode, then confirm it. A mistyped first entry
    // would otherwise lock the device out of its own new record.
    if (hasRecords === false && stage === 'enter') {
      setPendingPin(value)
      setStage('confirm')
      setError('')
      resetEntry()
      return
    }
    if (hasRecords === false && stage === 'confirm' && value !== pendingPin) {
      setError('Those two passcodes do not match. Choose it again.')
      setPendingPin('')
      setStage('enter')
      resetEntry()
      return
    }

    setChecking(true)
    setError('')
    setPhase(hasRecords ? 'opening' : 'provisioning')

    const result = await signIn(value, user, access.status === 'allowed' ? access.session : null, chosenLanguage.current ?? undefined)
    if (!result.ok) {
      setChecking(false)
      if (result.reason === 'access') {
        // The demo device has exactly one account, so a record left behind by an
        // earlier emulator run belongs to an id that no longer exists. Asking
        // for a passcode could never satisfy that owner — the demo takes the
        // device back instead, once, and provisions itself again.
        if (__MUNDA_DEMO_AUTH__ && !demoRecovered.current) {
          demoRecovered.current = true
          resetDevice()
          return
        }
        setError('Use the worker account that owns this device’s records. Older records need a district connection once to confirm access.')
        resetEntry()
        return
      }
      failures.current += 1
      // Escalating, in-memory delay. Locking the device or wiping data would
      // punish a mistyped digit; a wait makes guessing four digits impractical.
      const wait =
        failures.current >= 6 ? 120 : failures.current >= 4 ? 30 : failures.current >= 2 ? 5 : 0
      if (wait > 0) setCooldown(wait)
      const demoHint = __MUNDA_DEMO_AUTH__
        ? ' If this demo device was set up with another passcode, reset it below.'
        : ''
      setError(
        result.reason === 'unreadable'
          ? 'Those records could not be opened on this device. Ask the clinic before wiping it.'
          : wait > 0
            ? `That passcode does not open this device. Wait ${wait}s, then try again.${demoHint}`
            : `That passcode does not open the records on this device.${demoHint}`,
      )
      setStage('enter')
      setPendingPin('')
      resetEntry()
    }
    // On success the session lands in the store and this screen unmounts.
  }

  /**
   * On the demo device the passcode is known, so there is nothing to ask: the
   * device opens itself and the field screens take over. It only asks when the
   * passcode was refused (an older demo device) or the demo route has none.
   */
  const demoOpening = Boolean(__MUNDA_DEMO_AUTH__ && canUnlock && !error && !demoPinMissed)
  const demoAttempts = useRef(0)
  /** One self-repair per page: a demo device that cannot be reopened starts fresh. */
  const demoRecovered = useRef(false)
  useEffect(() => {
    if (!__MUNDA_DEMO_AUTH__ || !demoPin || !canUnlock || checking || error || cooldown > 0) return
    // Two attempts cover the two demo cases: open an existing record, or set the
    // passcode and confirm it on a fresh one. A failure hands the screen back.
    if (demoAttempts.current >= 2) return
    demoAttempts.current += 1
    void submit(demoPin)
    // `submit` is this render's closure over the same state the guard read.
    // Stage and pending passcode join the deps so a fresh device can confirm
    // its own passcode on the second attempt.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [demoPin, canUnlock, checking, error, cooldown, hasRecords, stage, pendingPin])

  // A prefilled demo passcode must not submit the moment a digit is replaced;
  // the worker presses Unlock instead.
  const autoSubmit = !__MUNDA_DEMO_AUTH__

  const handleChange = (index: number, raw: string) => {
    const clean = raw.replace(/\D/g, '')

    if (!clean) {
      const next = [...digits]
      next[index] = ''
      setDigits(next)
      return
    }

    if (clean.length > 1) {
      const next = Array(PIN_LENGTH).fill('')
      clean
        .slice(0, PIN_LENGTH)
        .split('')
        .forEach((digit, position) => {
          next[position] = digit
        })
      setDigits(next)
      if (clean.length >= PIN_LENGTH) {
        if (autoSubmit) void submit(next.join(''))
      } else boxes.current[Math.min(clean.length, PIN_LENGTH - 1)]?.focus()
      return
    }

    const next = [...digits]
    next[index] = clean.slice(-1)
    setDigits(next)
    setError('')
    if (index < PIN_LENGTH - 1) boxes.current[index + 1]?.focus()
    if (next.every(Boolean) && autoSubmit) void submit(next.join(''))
  }

  const handleKeyDown = (index: number, event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Backspace' && !digits[index] && index > 0) {
      event.preventDefault()
      const next = [...digits]
      next[index - 1] = ''
      setDigits(next)
      boxes.current[index - 1]?.focus()
      return
    }
    if (event.key === 'ArrowLeft' && index > 0) boxes.current[index - 1]?.focus()
    if (event.key === 'ArrowRight' && index < PIN_LENGTH - 1) boxes.current[index + 1]?.focus()
    if (event.key === 'Enter' && pin.length === PIN_LENGTH) void submit(pin)
  }

  const onSubmit = (event: FormEvent) => {
    event.preventDefault()
    void submit(pin)
  }

  const signedIn = Boolean(user)

  // The local demo device knows its own account and passcode, so it opens itself.
  // Only a refused passcode or a missing demo route brings this page back — and
  // never for a session this device does not own, which would wait here for a
  // round it can never open instead of saying so.
  const demoOpeningScreen = __MUNDA_DEMO_AUTH__ && !demoPinMissed && !error && !otherDemoAccount &&
    (signedIn ? demoOpening : demoSignInAllowed.current && !signedOutInThisTab())
  if (demoOpeningScreen) {
    return (
      <AuthShell
        role="worker"
        tools={<LanguagePicker language={language} reviewed={reviewed} onChange={changeLanguage} showLabel />}
      >
        <p className="auth-kicker">Demo device</p>
        <h1 className="auth-title">Opening your round.</h1>
        <p className="auth-lede" role="status">
          Opening the encrypted records on this device…
        </p>
      </AuthShell>
    )
  }

  return (
    <AuthShell
      role="worker"
      tools={<LanguagePicker language={language} reviewed={reviewed} onChange={changeLanguage} showLabel />}
    >

          <p className="auth-kicker">
            {signedIn
              ? user && !user.emailVerified
                ? 'Confirm your email'
                : !canUnlock
                  ? 'District access'
                  : demoOpening ? 'Demo device'
                    : hasRecords === false ? 'First sign-in' : 'Device locked'
              : mode === 'register'
                ? 'New district account'
                : 'Field sign-in'}
          </p>
          <h1 className="auth-title">
            {signedIn
              ? user && !user.emailVerified
                ? 'One step before the round.'
                : !canUnlock
                  ? 'Confirm field access.'
                  : demoOpening ? 'Opening your round.'
                    : hasRecords === false ? 'Set up this device.' : 'Unlock this device.'
              : 'This device works for one clinic.'}
          </h1>
          <p className="auth-lede">
            {signedIn && user && !user.emailVerified
              ? 'Confirm your email before opening district records.'
                              : signedIn && !canUnlock
                  ? otherDemoAccount
                    ? 'This device belongs to the demo worker. Use a different account to open it.'
                    : access.status === 'checking' ? 'Checking district access…' : access.status === 'allowed' ? 'Checking this device…' : access.message
                : signedIn
                  ? demoOpening
                    ? 'This demo device already has its passcode, so it opens straight into the round.'
                    : hasRecords === false
                      ? 'Choose a four-digit passcode to encrypt the records on this device.'
                      : 'Enter your field passcode to unlock the encrypted records on this device.'
                  : mode === 'register'
                    ? 'Create an account with your clinic email. The district then adds you to its roster.'
                    : 'Sign in with your district account. After setup, your passcode unlocks this device offline.'}
          </p>

          {!signedIn && mode === 'signin' && !isNativeApp() ? (
            <SignInRoleSwitcher role="worker" />
          ) : (
            <div className="auth-id">
              <span className="auth-avatar">
                {user ? initials(user.email) : <Icon name="user" size={18} />}
              </span>
              <span className="auth-id-main">
                <strong>{user?.email ?? 'District account'}</strong>
                <span className="auth-id-meta">Field worker sign-in</span>
              </span>
            </div>
          )}

          {user === undefined && <p className="auth-lede auth-lede--quiet">Checking this device…</p>}

          {user === null && (
            <>
              <form onSubmit={submitIdentity} noValidate={mode === 'register'}>
                {mode === 'signin' && <UseCredentials role="worker" disabled={authBusy} onFill={(address, secret) => {
                  setEmail(address)
                  setPassword(secret)
                  setAuthError('')
                  setResetSentTo('')
                }} />}
                <div className="auth-field">
                  <label className="auth-label" htmlFor="auth-email" lang={language}>
                    {t(language, 'clinic.email')}
                  </label>
                  <input
                    id="auth-email"
                    name="username"
                    className="auth-input"
                    type="email"
                    inputMode="email"
                    autoComplete="username"
                    autoCapitalize="none"
                    spellCheck={false}
                    required
                    value={email}
                    onChange={(event) => {
                      setEmail(event.target.value)
                      setAuthError('')
                      setResetSentTo('')
                    }}
                  />
                </div>

                <div className="auth-field">
                  <div className="auth-label-row">
                    <label className="auth-label" htmlFor="auth-password" lang={language}>
                      {t(language, 'common.password')}
                    </label>
                    {mode === 'signin' && (
                      <button
                        type="button"
                        className="auth-link auth-forgot"
                        lang={resetting || resetSentTo ? 'en' : language}
                        onClick={(event) => void sendReset(event.currentTarget.form)}
                        disabled={resetting}
                      >
                        {resetting
                          ? 'Sending…'
                          : resetSentTo
                            ? 'Send again'
                            : t(language, 'common.forgotPassword')}
                      </button>
                    )}
                  </div>
                  <input
                    id="auth-password"
                    name="password"
                    className="auth-input"
                    type="password"
                    required
                    autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
                    value={password}
                    onChange={(event) => {
                      setPassword(event.target.value)
                      setAuthError('')
                    }}
                  />
                </div>

                {mode === 'register' && (
                  <div className="auth-field">
                    <label className="auth-label" htmlFor="auth-confirm">
                      Confirm password
                    </label>
                    <input
                      id="auth-confirm"
                      className="auth-input"
                      type="password"
                      autoComplete="new-password"
                      value={confirm}
                      onChange={(event) => {
                        setConfirm(event.target.value)
                        setAuthError('')
                      }}
                    />
                  </div>
                )}

                {resetSentTo && (
                  <p className="auth-reset-sent" role="status">
                    <Icon name="check" size={14} />
                    <span>
                      A reset link is on its way to <strong>{resetSentTo}</strong>. Open it on a
                      connection to choose a new password.
                    </span>
                  </p>
                )}

                {authError && (
                  <p className="auth-error" role="alert">
                    {authError}
                  </p>
                )}

                <button
                  className="auth-submit auth-submit--solid"
                  type="submit"
                  lang={mode === 'signin' ? language : 'en'}
                  disabled={
                    authBusy || (mode === 'register' && (!email.trim() || !password || !confirm))
                  }
                >
                  <Icon name="lock" size={16} />
                  {mode === 'register'
                    ? authBusy
                      ? 'Creating account…'
                      : 'Create account'
                    : authBusy
                      ? t(language, 'common.signingIn')
                      : t(language, 'common.signIn')}
                </button>
              </form>

              <div className="auth-divider" role="separator" aria-label="Or">
                <span>or</span>
              </div>

              <button
                type="button"
                className="auth-submit auth-submit--ghost"
                onClick={() => void submitGoogle()}
                disabled={authBusy}
              >
                <GoogleMark /> Continue with Google
              </button>

              <p className="auth-switch-line">
                {mode === 'register' ? (
                  <>
                    Already registered?{' '}
                    <button
                      type="button"
                      className="auth-link"
                      onClick={() => switchMode('signin')}
                    >
                      Sign in
                    </button>
                  </>
                ) : (
                  <>
                    New to the district?{' '}
                    <button
                      type="button"
                      className="auth-link"
                      onClick={() => switchMode('register')}
                    >
                      Create an account
                    </button>
                  </>
                )}
              </p>

              {mode === 'register' && (
                <p className="auth-note">
                  <Icon name="shield" size={14} />
                  <span>
                    Registration creates your sign-in. The clinic then adds this email to its roster
                    before a round loads — ask them once you have signed up.
                  </span>
                </p>
              )}

              <p className="auth-note">
                <Icon name="offline" size={14} />
                <span>
                  Signed in once, this device keeps its session and opens offline. Until then it
                  needs the district to confirm who it works for.
                </span>
              </p>

              <p className="auth-fine">
                The account is checked by Firebase Auth against the district roster. The passcode
                that follows never leaves the device — it only unlocks the encrypted records here.
              </p>
            </>
          )}

          {signedIn && user && !user.emailVerified && (
            <>
              <p className="auth-lede">
                Firebase sent a confirmation link to <strong>{user.email}</strong>. Open it once:
                the district only loads a round for a confirmed address, because the roster is
                keyed by that email.
              </p>

              {verifyNote && (
                <p className="auth-note" role="status">
                  <Icon name="shield" size={14} />
                  <span>{verifyNote}</span>
                </p>
              )}

              <button
                type="button"
                className="auth-submit auth-submit--solid"
                onClick={() => void checkVerified()}
                disabled={verifying}
              >
                <Icon name="check" size={16} />
                {verifying ? 'Checking…' : 'I have confirmed — continue'}
              </button>

              <button
                type="button"
                className="auth-submit auth-submit--ghost"
                onClick={() => void resendVerification()}
                disabled={verifying}
              >
                Send the link again
              </button>

              <button type="button" className="auth-switch" onClick={() => void leaveAccount()}>
                Use a different account
              </button>

              <p className="auth-fine">
                The link can be opened on any device. This device keeps working offline only after
                the address is confirmed and the field passcode is set.
              </p>
            </>
          )}

          {signedIn && user?.emailVerified && !canUnlock && (
            <button type="button" className="auth-switch" onClick={() => void leaveAccount()}>
              Use a different account
            </button>
          )}

          {signedIn && user?.emailVerified && canUnlock && (demoOpening ? (
            <p className="auth-lede auth-lede--quiet" role="status">Opening the encrypted records on this device…</p>
          ) : (
            <>
              <form onSubmit={onSubmit} noValidate>
                <label className="auth-label" htmlFor="pin-1">
                  {hasRecords === false
                    ? stage === 'confirm'
                      ? 'Confirm the passcode'
                      : 'Choose a field passcode'
                    : 'Field passcode'}
                </label>

                <div className={`pin-row${error ? ' pin-row--error' : ''}`}>
                  {digits.map((digit, index) => (
                    <input
                      key={index}
                      id={`pin-${index + 1}`}
                      ref={(element) => {
                        boxes.current[index] = element
                      }}
                      className="pin-box"
                      type="password"
                      inputMode="numeric"
                      autoComplete="off"
                      maxLength={1}
                      value={digit}
                      onChange={(event) => handleChange(index, event.target.value)}
                      onKeyDown={(event) => handleKeyDown(index, event)}
                      aria-label={`Passcode digit ${index + 1} of ${PIN_LENGTH}`}
                      aria-invalid={Boolean(error)}
                      aria-describedby={error ? 'pin-error' : undefined}
                    />
                  ))}
                </div>

                {error && (
                  <p className="auth-error" id="pin-error" role="alert">
                    {error}
                  </p>
                )}

                {__MUNDA_DEMO_AUTH__ && demoPin && (
                  <p className="auth-note">
                    <Icon name="key" size={14} />
                    <span>
                      Demo device. The passcode is filled in for you — press{' '}
                      {hasRecords === false ? 'Continue' : 'Unlock'} if it does not open by itself.
                    </span>
                  </p>
                )}

                <button
                  className="auth-submit auth-submit--solid"
                  type="submit"
                  disabled={pin.length !== PIN_LENGTH || checking}
                >
                  <Icon name="lock" size={16} />
                  {checking
                    ? phase === 'provisioning'
                      ? 'Provisioning…'
                      : 'Opening…'
                    : hasRecords === false
                      ? stage === 'confirm'
                        ? 'Confirm passcode'
                        : 'Continue'
                      : 'Unlock'}
                </button>
              </form>

              {__MUNDA_DEMO_AUTH__ && hasRecords === true && (
                <button type="button" className="auth-switch auth-switch--stacked" onClick={resetDevice}>
                  Reset this demo device
                </button>
              )}

              {hasRecords === false && (
                <p className="auth-note">
                  <Icon name="lock" size={14} />
                  <span>
                    {stage === 'confirm'
                      ? 'Enter the same four digits again. This code is the only key to the records on this device.'
                      : 'No records on this device yet. Choose four digits you will remember: they create the key, and a forgotten passcode means wiping the device.'}
                  </span>
                </p>
              )}

              <p className="auth-hint">
                <span className="auth-hint-dot" />
                <span>
                  Signed in as <strong>{user?.email}</strong>
                </span>
              </p>

              <button type="button" className="auth-switch" onClick={() => void leaveAccount()}>
                Sign out of this account
              </button>

              <p className="auth-fine">
                Records on this device are encrypted with AES-256 under a key derived from your
                passcode. The sign-in session is cached here so the device opens without signal; no
                record leaves it until you sync.
              </p>
            </>
          ))}
    </AuthShell>
  )
}
