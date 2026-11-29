import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { Icon } from '../components/Icon'
import { LanguagePicker } from '../components/LanguagePicker'
import { SignInRoleSwitcher } from '../components/SignInRoleSwitcher'
import { UseCredentials } from '../components/UseCredentials'
import { useDistrictRole } from '../lib/access'
import { readSignInFields } from '../lib/credentials'
import { DEFAULT_LOCALE, t } from '../lib/i18n'
import { useReviewedDeskLocale } from '../lib/packReview'
import {
  refreshAuthUser,
  requestPasswordReset,
  resendVerificationEmail,
  signInWithEmail,
  signOutFirebase,
  watchAuthUser,
  type SignedInUser,
} from '../lib/firebase'
import { Brand, Workspace } from './Workspace'
import { Appearance } from './Appearance'

export function AdminApp() {
  const [user, setUser] = useState<SignedInUser | null | undefined>(undefined)
  const [refused, setRefused] = useState<{ uid: string; message: string } | null>(null)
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
    void signOutFirebase().catch(() => {})
  }

  const denial = user && refused?.uid === user.uid ? refused.message : null
  if (user && access.status === 'allowed' && !denial) {
    return <Workspace key={user.uid} uid={user.uid} onSignOut={signOut} onDenied={deny} />
  }
  const message = denial ?? ('message' in access ? access.message : null)

  return (
    <div className="admin-gate">
      <aside className="admin-gate-cover">
        <Brand />
        <div className="admin-gate-caption">
          <Icon name="shield" size={25} />
          <h1>District administration</h1>
          <p>Manage access for the people who keep your clinics and field rounds running.</p>
        </div>
        <a href="/">Back to Munda <Icon name="refer" size={16} /></a>
      </aside>
      <main className="admin-gate-main">
        <div className="admin-gate-tools"><Appearance /></div>
        {user === undefined ? <p role="status">Checking your session…</p> : user === null ? <Login /> : (
          <section className="admin-login">
            <h2>{!user.emailVerified ? 'Verify your email' : message ? 'District access' : 'Checking access…'}</h2>
            {!user.emailVerified ? <VerifyEmail email={user.email} onVerified={setUser} /> : (
              <p role="status">{message ?? 'Confirming your administrator role.'}</p>
            )}
            <button className="admin-button admin-button--quiet" onClick={signOut}>Use a different account</button>
          </section>
        )}
      </main>
    </div>
  )
}

function Login() {
  const { language, reviewed, onLanguageChange } = useReviewedDeskLocale('admin')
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
    <form className="admin-login" onSubmit={submit}>
      <span className="admin-login-icon"><Icon name="lock" size={22} /></span>
      <h2 lang={language}>{language === DEFAULT_LOCALE ? 'Sign in to Munda' : t(language, 'common.signIn')}</h2>
      <p>Use the account assigned to you by your district.</p>
      <SignInRoleSwitcher role="admin" />
      <LanguagePicker language={language} reviewed={reviewed} onChange={onLanguageChange} showLabel />
      <UseCredentials role="admin" disabled={busy} onFill={(address, secret) => {
        setEmail(address)
        setPassword(secret)
        setError('')
        setNotice('')
      }} />
      <label htmlFor="admin-email">Administrator email</label>
      <input id="admin-email" name="username" type="email" autoComplete="username" required value={email} onChange={(event) => setEmail(event.target.value)} placeholder="you@district.org" />
      <div className="admin-password-label">
        <label htmlFor="admin-password" lang={language}>{t(language, 'common.password')}</label>
        <button type="button" lang={language} onClick={(event) => void reset(event.currentTarget.form)} disabled={busy}>{t(language, 'common.forgotPassword')}</button>
      </div>
      <input id="admin-password" name="password" type="password" autoComplete="current-password" required value={password} onChange={(event) => setPassword(event.target.value)} />
      {error && <p className="admin-alert" role="alert">{error}</p>}
      {notice && <p className="admin-feedback" role="status">{notice}</p>}
      <button className="admin-button admin-button--primary" disabled={busy} type="submit" lang={busy ? 'en' : language}>
        {busy ? 'Please wait…' : t(language, 'common.signIn')} <Icon name="refer" size={17} />
      </button>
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
    <p>Open the verification link sent to <strong>{email}</strong>.</p>
    <button className="admin-button admin-button--primary" disabled={busy} onClick={() => void verify(false)}>Check verification</button>
    <button className="admin-button admin-button--quiet" disabled={busy} onClick={() => void verify(true)}>Resend email</button>
    {notice && <p role="status">{notice}</p>}
  </>
}
