import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { Analytics } from '@vercel/analytics/react'
import { AuthShell } from '../components/AuthShell'
import { Icon } from '../components/Icon'
import { SignInRoleSwitcher } from '../components/SignInRoleSwitcher'
import { UseCredentials } from '../components/UseCredentials'
import { useDistrictRole } from '../lib/access'
import { readSignInFields } from '../lib/credentials'
import { DeskLock } from '../components/DeskLock'
import { GoogleMark } from '../components/GoogleMark'
import { useIdleLock } from '../lib/deskLock'
import { DEFAULT_LOCALE, t } from '../lib/i18n'
import { useReviewedDeskLocale } from '../lib/packReview'
import {
  refreshAuthUser,
  requestPasswordReset,
  resendVerificationEmail,
  signInWithEmail,
  signInWithGoogle,
  signOutFirebase,
  watchAuthUser,
  type SignedInUser,
} from '../lib/firebase'
import { Workspace } from './Workspace'

export function AdminApp() {
  const [user, setUser] = useState<SignedInUser | null | undefined>(undefined)
  const deskLocale = useReviewedDeskLocale('admin')
  const [refused, setRefused] = useState<{ uid: string; message: string } | null>(null)
  // Set while the desk is locked. The session is ended, so this is the only
  // thing standing between the lock screen and the roster.
  const [lockedEmail, setLockedEmail] = useState<string | null>(null)
  const access = useDistrictRole('admin', user)
  const uid = user?.uid
  const deny = useCallback((message: string) => {
    if (uid) setRefused({ uid, message })
  }, [uid])

  useEffect(() => {
    let live = true
    let stop: (() => void) | undefined
    void watchAuthUser((next) => { if (live) setUser(next) }).then((unsubscribe) => {
      if (live) stop = unsubscribe
      else unsubscribe()
    }).catch(() => { if (live) setUser(null) })
    return () => { live = false; stop?.() }
  }, [])

  const signOut = () => {
    setUser(null)
    setRefused(null)
    setLockedEmail(null)
    void signOutFirebase().catch(() => {})
  }

  /** Ends the session and hands the desk to the lock screen. */
  const lock = useCallback(() => {
    const email = user?.email
    if (!email) return
    setLockedEmail(email)
    setUser(null)
    setRefused(null)
    void signOutFirebase().catch(() => {})
  }, [user?.email])
  useIdleLock(Boolean(user?.emailVerified && !lockedEmail), lock)
  // Signing in again from the lock screen resolves the lock.
  useEffect(() => {
    if (user && lockedEmail) setLockedEmail(null)
  }, [user, lockedEmail])

  const denial = user && refused?.uid === user.uid ? refused.message : null
  if (lockedEmail) {
    return (
      <DeskLock
        role="admin"
        email={lockedEmail}
        onUseDifferent={() => setLockedEmail(null)}
      />
    )
  }
  if (user && access.status === 'allowed' && !denial) {
    return <Workspace key={user.uid} uid={user.uid} onSignOut={signOut} onLock={lock} onDenied={deny} />
  }
  const message = denial ?? ('message' in access ? access.message : null)

  return (
    <AuthShell role="admin">
      {user === undefined ? (
        <>
          <p className="auth-kicker">District sign-in</p>
          <h1 className="auth-title">Checking your session…</h1>
          <p className="auth-lede">The district keeps the session on this device until you sign out.</p>
        </>
      ) : user === null ? (
        <Login {...deskLocale} />
      ) : (
        <>
          <p className="auth-kicker">{user.emailVerified ? 'District access' : 'One step left'}</p>
          <h1 className="auth-title">
            {!user.emailVerified
              ? 'Confirm your email.'
              : message
                ? 'The district has decided.'
                : 'Checking access…'}
          </h1>
          {!user.emailVerified ? (
            <VerifyEmail email={user.email} onVerified={setUser} />
          ) : (
            <p className="auth-lede" role="status">{message ?? 'Confirming your administrator role.'}</p>
          )}
          <button className="auth-switch" onClick={signOut}>Use a different account</button>
        </>
      )}
      <Analytics />
    </AuthShell>
  )
}

function Login({ language }: Pick<ReturnType<typeof useReviewedDeskLocale>, 'language'>) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const fields = readSignInFields(event.currentTarget)
      const result = await signInWithEmail(fields.email, fields.password)
      if (!result.ok) setError(result.message)
    } catch {
      setError('Sign-in is unavailable. Try again shortly.')
    } finally {
      setBusy(false)
    }
  }

  async function google() {
    if (busy) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const result = await signInWithGoogle()
      if (!result.ok) setError(result.message)
    } catch {
      setError('Google sign-in is unavailable. Try again shortly.')
    } finally {
      setBusy(false)
    }
  }

  async function reset(form: HTMLFormElement | null) {
    const address = form ? readSignInFields(form).email : email.trim()
    if (!address) {
      setError('Enter your administrator email to reset your password.')
      return
    }
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const result = await requestPasswordReset(address, '/admin.html')
      if (result.ok) setNotice('Check your email for a password reset link.')
      else setError(result.message)
    } catch {
      setError('The reset email could not be requested. Try again shortly.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={submit}>
      <p className="auth-kicker">District sign-in</p>
      <h1 className="auth-title" lang={language}>
        {language === DEFAULT_LOCALE ? 'Sign in to Munda.' : t(language, 'common.signIn')}
      </h1>
      <p className="auth-lede">Use the account assigned to you by your district roster.</p>
      <SignInRoleSwitcher role="admin" />
      <UseCredentials role="admin" disabled={busy} onFill={(address, secret) => {
        setEmail(address)
        setPassword(secret)
        setError('')
        setNotice('')
      }} />
      <div className="auth-field">
        <label className="auth-label" htmlFor="admin-email">Administrator email</label>
        <input
          className="auth-input"
          id="admin-email"
          name="username"
          type="email"
          autoComplete="username"
          required
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          placeholder="you@district.org"
        />
      </div>
      <div className="auth-field">
        <div className="auth-label-row">
          <label className="auth-label" htmlFor="admin-password" lang={language}>{t(language, 'common.password')}</label>
          <button
            type="button"
            className="auth-link auth-forgot"
            lang={language}
            onClick={(event) => void reset(event.currentTarget.form)}
            disabled={busy}
          >
            {t(language, 'common.forgotPassword')}
          </button>
        </div>
        <input
          className="auth-input"
          id="admin-password"
          name="password"
          type="password"
          autoComplete="current-password"
          required
          value={password}
          onChange={(event) => setPassword(event.target.value)}
        />
      </div>
      {error && <p className="auth-error" role="alert">{error}</p>}
      {notice && (
        <p className="auth-reset-sent" role="status">
          <Icon name="check" size={14} />
          <span>{notice}</span>
        </p>
      )}
      <button className="auth-submit auth-submit--solid" disabled={busy} type="submit" lang={busy ? 'en' : language}>
        {busy ? 'Please wait…' : t(language, 'common.signIn')} <Icon name="refer" size={16} />
      </button>
      <div className="auth-divider" role="separator" aria-label="Or">
        <span>or</span>
      </div>
      <button
        type="button"
        className="auth-submit auth-submit--ghost"
        onClick={() => void google()}
        disabled={busy}
      >
        <GoogleMark /> Continue with Google
      </button>
      <p className="auth-fine">
        The account is checked by Firebase Auth against the district roster. Administrator actions
        are recorded in the access history.
      </p>
    </form>
  )
}

function VerifyEmail({ email, onVerified }: { email: string; onVerified: (user: SignedInUser) => void }) {
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  async function verify(resend: boolean) {
    setBusy(true)
    try {
      if (resend) {
        const result = await resendVerificationEmail('/admin.html')
        setNotice(result.ok ? 'Verification email sent.' : result.message)
      } else {
        const refreshed = await refreshAuthUser()
        if (refreshed?.emailVerified) onVerified(refreshed)
        else setNotice('Open the verification link in your email, then check again.')
      }
    } catch {
      setNotice('Email verification is temporarily unavailable.')
    } finally {
      setBusy(false)
    }
  }
  return <>
    <p className="auth-lede">
      Open the verification link sent to <strong>{email}</strong>, then check again.
    </p>
    <button className="auth-submit auth-submit--solid" disabled={busy} onClick={() => void verify(false)}>
      <Icon name="check" size={16} /> Check verification
    </button>
    <button className="auth-submit auth-submit--ghost" disabled={busy} onClick={() => void verify(true)}>
      Resend email
    </button>
    {notice && <p className="auth-note" role="status"><span>{notice}</span></p>}
  </>
}
