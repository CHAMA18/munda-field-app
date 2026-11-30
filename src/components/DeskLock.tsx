import { useState, type FormEvent, type ReactNode } from 'react'
import { AuthShell, type AuthRole } from './AuthShell'
import { Icon } from './Icon'
import { signInWithEmail } from '../lib/firebase'

/**
 * The lock screen a shared desk falls back to.
 *
 * Locking ends the Firebase session, so the records behind it are gone from the
 * page until someone proves who they are: the email is fixed to the account
 * that locked the desk, and only the password is asked for. Signing in again is
 * the re-authentication — nothing is unlocked by a local flag alone.
 */
export function DeskLock({
  role,
  email,
  tools,
  onUseDifferent,
}: {
  role: Extract<AuthRole, 'clinic' | 'admin'>
  email: string
  tools?: ReactNode
  onUseDifferent: () => void
}) {
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const result = await signInWithEmail(email, password)
      // On success the auth watcher hands the user back and the portal drops the
      // lock; a failure keeps the desk closed with the reason shown.
      if (!result.ok) setError(result.message)
    } catch {
      setError('Unlocking is unavailable. Try again shortly.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <AuthShell role={role} tools={tools}>
      <form onSubmit={submit}>
        <p className="auth-kicker">Desk locked</p>
        <h1 className="auth-title">Enter your password to unlock.</h1>
        <p className="auth-lede">
          This desk locks after ten minutes without use, so a shared machine cannot sit on an open
          queue. Unlocking signs <strong>{email}</strong> back in.
        </p>
        <div className="auth-field">
          <label className="auth-label" htmlFor="desk-lock-password">Password</label>
          <input
            className="auth-input"
            id="desk-lock-password"
            name="password"
            type="password"
            autoComplete="current-password"
            autoFocus
            required
            value={password}
            onChange={(event) => {
              setPassword(event.target.value)
              setError('')
            }}
          />
        </div>
        {error && <p className="auth-error" role="alert">{error}</p>}
        <button className="auth-submit auth-submit--solid" type="submit" disabled={busy}>
          <Icon name="lock" size={16} /> {busy ? 'Unlocking…' : 'Unlock'}
        </button>
        <button type="button" className="auth-switch" onClick={onUseDifferent} disabled={busy}>
          Use a different account
        </button>
      </form>
    </AuthShell>
  )
}
