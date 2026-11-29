import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import { STORAGE_KEY, useApp } from '../store'
import { vaultExists } from '../lib/vault'
import { useDistrictRole } from '../lib/access'
import { getDemoSignIn, readSignInFields } from '../lib/credentials'
import { t, type Locale } from '../lib/i18n'
import { isNativeApp } from '../lib/native'
import {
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
import { Icon } from './Icon'
import { LanguagePicker } from './LanguagePicker'
import { SignInRoleSwitcher } from './SignInRoleSwitcher'
import { UseCredentials } from './UseCredentials'

const PIN_LENGTH = 4
const EMPTY_PIN = Array(PIN_LENGTH).fill('')

/* The mark, drawn inline so this screen does not depend on the landing styles. */
function Mark({ size = 38 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 96 96" role="img" aria-label="Munda">
      <circle cx="48" cy="48" r="46" fill="#F4E8D3" />
      <path
        d="M22 66 L22 44 A 10 10 0 0 1 42 44 L42 66 M42 44 A 10 10 0 0 1 62 44 L62 66"
        fill="none"
        stroke="#22301F"
        strokeWidth="7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="74" cy="64" r="4.8" fill="#B8482B" />
    </svg>
  )
}

/* Google's mark, inline so the button needs no remote asset. */
function GoogleMark() {
  return (
    <svg width="16" height="16" viewBox="0 0 48 48" aria-hidden="true" focusable="false">
      <path
        fill="#4285F4"
        d="M45.1 24.5c0-1.6-.1-2.8-.4-4.1H24v7.5h12c-.2 2-1.5 5-4.4 7l6.7 5.2c4-3.7 6.8-9.1 6.8-15.6z"
      />
      <path
        fill="#34A853"
        d="M24 46c5.9 0 10.9-2 14.5-5.4l-6.9-5.4c-1.9 1.3-4.4 2.2-7.6 2.2-5.8 0-10.7-3.8-12.4-9l-7.1 5.5C8.1 41 15.4 46 24 46z"
      />
      <path
        fill="#FBBC05"
        d="M11.6 28.4c-.5-1.4-.8-2.9-.8-4.4s.3-3 .8-4.4l-7.1-5.5C3 17.2 2 20.5 2 24s1 6.8 2.5 9.9l7.1-5.5z"
      />
      <path
        fill="#EA4335"
        d="M24 9.5c4.1 0 6.9 1.8 8.5 3.3l6.2-6C34.9 3.2 29.9 1 24 1 15.4 1 8.1 6 4.5 14.1l7.1 5.5c1.7-5.2 6.6-10.1 12.4-10.1z"
      />
    </svg>
  )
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
  /** The demo phone's fixed passcode, filled in once it is known. */
  const [demoPin, setDemoPin] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [checking, setChecking] = useState(false)
  const [phase, setPhase] = useState<'opening' | 'provisioning'>('opening')
  const [hasRecords, setHasRecords] = useState<boolean | null>(null)
  /* A fresh phone sets its passcode twice before the key is created. */
  const [stage, setStage] = useState<'enter' | 'confirm'>('enter')
  const [pendingPin, setPendingPin] = useState('')
  const boxes = useRef<Array<HTMLInputElement | null>>([])

  const access = useDistrictRole('worker', user, online)
  const canUnlock = hasRecords !== null && (
    access.status === 'allowed' || (access.status === 'offline' && hasRecords)
  )
  const pin = digits.join('')

  // Restores from the browser's own storage with no network, which is what makes
  // a signed-in phone usable in the field.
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

  // The demo phone has one known passcode, so it can be filled in rather than
  // remembered. Only the local demo server answers this route.
  useEffect(() => {
    if (!__MUNDA_DEMO_AUTH__) return
    const request = new AbortController()
    void getDemoSignIn('worker', request.signal)
      .then((saved) => {
        if (!request.signal.aborted && saved.passcode) setDemoPin(saved.passcode)
      })
      .catch(() => {})
    return () => request.abort()
  }, [])

  // Prefill the demo passcode on the unlock and setup screens. A failed attempt
  // leaves the boxes empty so a retry is deliberate, not a blind resubmit.
  useEffect(() => {
    if (!__MUNDA_DEMO_AUTH__ || !demoPin || !canUnlock) return
    if (error || checking || cooldown > 0) return
    if (!digits.every((digit) => digit === '')) return
    setDigits(demoPin.slice(0, PIN_LENGTH).split(''))
  }, [demoPin, canUnlock, error, checking, cooldown, digits])

  // Does this phone already hold an encrypted record, or is this a fresh one?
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
    // would otherwise lock the phone out of its own new record.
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
        setError('Use the worker account that owns this phone’s records. Older records need a district connection once to confirm access.')
        resetEntry()
        return
      }
      failures.current += 1
      // Escalating, in-memory delay. Locking the phone or wiping data would
      // punish a mistyped digit; a wait makes guessing four digits impractical.
      const wait =
        failures.current >= 6 ? 120 : failures.current >= 4 ? 30 : failures.current >= 2 ? 5 : 0
      if (wait > 0) setCooldown(wait)
      const demoHint = __MUNDA_DEMO_AUTH__
        ? ' If this demo phone was set up with another passcode, reset it below.'
        : ''
      setError(
        result.reason === 'unreadable'
          ? 'Those records could not be opened on this phone. Ask the clinic before wiping it.'
          : wait > 0
            ? `That passcode does not open this phone. Wait ${wait}s, then try again.${demoHint}`
            : `That passcode does not open the records on this phone.${demoHint}`,
      )
      setStage('enter')
      setPendingPin('')
      resetEntry()
    }
    // On success the session lands in the store and this screen unmounts.
  }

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

  return (
    <div className="auth">
      <aside className="auth-story">
        <div className="auth-brand">
          <Mark />
          <span className="auth-word">
            Munda<span>.</span>
          </span>
        </div>

        <div className="auth-story-copy">
          <p className="auth-eyebrow">Field sign-in</p>
          <h2 className="auth-story-title">
            The record keeps
            <br />
            walking.
          </h2>
          <p className="auth-story-sub">
            One phone, one worker, one round at a time — the protocol pack on the device, the
            referral queued with a timestamp, the signal wherever you find it.
          </p>
        </div>

        <div className="auth-story-foot">
          <p>
            Guidance supports a trained health worker's judgment. It is not a diagnosis, and it
            never replaces the walk to the clinic.
          </p>
        </div>
      </aside>

      <main className="auth-panel">
        <div className="auth-card">
          <div className="auth-gate-tools">
            <a className="auth-back" href="/">
              <Icon name="back" size={14} /> Back to the site
            </a>
            <LanguagePicker language={language} reviewed={reviewed} onChange={changeLanguage} showLabel />
          </div>

          <p className="eyebrow">
            {signedIn
              ? user && !user.emailVerified
                ? 'Confirm your email'
                : !canUnlock
                  ? 'District access'
                  : hasRecords === false ? 'First sign-in' : 'Phone locked'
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
                  : hasRecords === false ? 'Set up this phone.' : 'Unlock this phone.'
              : 'This phone works for one clinic.'}
          </h1>
          <p className="auth-lede">
            {signedIn && user && !user.emailVerified
              ? 'Confirm your email before opening district records.'
              : signedIn && !canUnlock
                ? access.status === 'checking' ? 'Checking district access…' : access.status === 'allowed' ? 'Checking this phone…' : access.message
                : signedIn
                  ? hasRecords === false
                    ? 'Choose a four-digit passcode to encrypt the records on this phone.'
                    : 'Enter your field passcode to unlock the encrypted records on this phone.'
                  : mode === 'register'
                    ? 'Create an account with your clinic email. The district then adds you to its roster.'
                    : 'Sign in with your district account. After setup, your passcode unlocks this phone offline.'}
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

          {user === undefined && <p className="auth-lede auth-lede--quiet">Checking this phone…</p>}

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
                  className="btn btn--clay btn--full auth-submit"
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
                className="btn btn--outline btn--full auth-google"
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
                  Signed in once, this phone keeps its session and opens offline. Until then it
                  needs the district to confirm who it works for.
                </span>
              </p>

              <p className="auth-fine">
                The account is checked by Firebase Auth against the district roster. The passcode
                that follows never leaves the phone — it only unlocks the encrypted records here.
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
                className="btn btn--clay btn--full auth-submit"
                onClick={() => void checkVerified()}
                disabled={verifying}
              >
                <Icon name="check" size={16} />
                {verifying ? 'Checking…' : 'I have confirmed — continue'}
              </button>

              <button
                type="button"
                className="btn btn--outline btn--full auth-google"
                onClick={() => void resendVerification()}
                disabled={verifying}
              >
                Send the link again
              </button>

              <button type="button" className="auth-switch" onClick={() => void leaveAccount()}>
                Use a different account
              </button>

              <p className="auth-fine">
                The link can be opened on any device. This phone keeps working offline only after
                the address is confirmed and the field passcode is set.
              </p>
            </>
          )}

          {signedIn && user?.emailVerified && !canUnlock && (
            <button type="button" className="auth-switch" onClick={() => void leaveAccount()}>
              Use a different account
            </button>
          )}

          {signedIn && user?.emailVerified && canUnlock && (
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
                      Demo phone. The field passcode is filled in for you — press{' '}
                      {hasRecords === false ? 'Continue' : 'Unlock'} to open it.
                    </span>
                  </p>
                )}

                <button
                  className="btn btn--clay btn--full auth-submit"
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
                  Reset this demo phone
                </button>
              )}

              {hasRecords === false && (
                <p className="auth-note">
                  <Icon name="lock" size={14} />
                  <span>
                    {stage === 'confirm'
                      ? 'Enter the same four digits again. This code is the only key to the records on this phone.'
                      : 'No records on this phone yet. Choose four digits you will remember: they create the key, and a forgotten passcode means wiping the phone.'}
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
                Records on this phone are encrypted with AES-256 under a key derived from your
                passcode. The sign-in session is cached here so the phone opens without signal; no
                record leaves it until you sync.
              </p>
            </>
          )}
        </div>
      </main>
    </div>
  )
}
