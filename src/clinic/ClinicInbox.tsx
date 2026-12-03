import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { Analytics } from '@vercel/analytics/react'
import type {
  ClinicActionName,
  ClinicEscalationItem,
  ClinicItemKind,
  ClinicQueue,
  ClinicReferralItem,
  ReferralOutcome,
} from '../lib/clinic'
import {
  clinicErrorMessage,
  ClinicRequestError,
  decideClinicProposal,
  fetchClinicProposals,
  fetchClinicQueue,
  fetchClinicTeam,
  REFERRAL_OUTCOMES,
  sendClinicAction,
  setDeviceWipe,
  setClinicAccountActive,
  type ClinicProposal,
  type ClinicTeam,
} from '../lib/clinic'
import { clock, relative, waitingLabel, waitingMinutes } from '../lib/time'
import { RoundEditor } from './RoundEditor'
import { ClinicNavDrawer, type ClinicTab } from './ClinicNavDrawer'
import { ClinicSidebar } from './ClinicSidebar'
import { AuthShell } from '../components/AuthShell'
import { DeskLock } from '../components/DeskLock'
import { useIdleLock } from '../lib/deskLock'
import { GoogleMark } from '../components/GoogleMark'
import { AssistantBubble } from '../components/AssistantBubble'
import { Icon } from '../components/Icon'
import { SignInRoleSwitcher } from '../components/SignInRoleSwitcher'
import { UseCredentials } from '../components/UseCredentials'
import { LanguagePicker } from '../components/LanguagePicker'
import { DEFAULT_LOCALE, t } from '../lib/i18n'
import { useReviewedDeskLocale } from '../lib/packReview'
import { readSignInFields } from '../lib/credentials'
import {
  currentIdToken,
  refreshAuthUser,
  requestPasswordReset,
  resendVerificationEmail,
  signInWithEmail,
  signInWithGoogle,
  signOutFirebase,
  watchAuthUser,
  type SignedInUser,
} from '../lib/firebase'
import { useDistrictRole } from '../lib/access'
import { readThemePreference, useDocumentTheme, useSharedThemePreference, type Theme } from '../lib/theme'

type Tab = ClinicTab
type ClinicLanguage = ReturnType<typeof useReviewedDeskLocale>

/**
 * An unclaimed immediate case needs a nurse within this window; past it the
 * card says so plainly instead of waiting for someone to notice the clock.
 */
const SLA_MINUTES = 30



function WaitingBadge({ item, urgent }: { item: { receivedAt: string | null; createdAt: string | null }; urgent: boolean }) {
  const minutes = waitingMinutes(item)
  if (minutes === null) return null
  const late = urgent && minutes > SLA_MINUTES
  return (
    <span className={`inbox-waiting${late ? ' late' : ''}`} role="status">
      Unclaimed · waiting {waitingLabel(minutes)}{late ? ' — overdue' : ''}
    </span>
  )
}

/**
 * The desk is gated on a clinic account. The queue holds named households, so it
 * is staff-only; the Worker derives the nurse from this token, not from anything
 * the browser sends.
 */
export function ClinicInbox() {
  const [user, setUser] = useState<SignedInUser | null | undefined>(undefined)
  // Same preference and storage key as the field app: a theme chosen on one
  // portal carries to the other on this device.
  const [theme, setTheme] = useState<Theme>(() => readThemePreference() ?? 'light')
  useDocumentTheme(theme)
  useSharedThemePreference(setTheme)
  const deskLocale = useReviewedDeskLocale('clinic')
  const { language } = deskLocale
  const access = useDistrictRole('clinic', user)
  const [refused, setRefused] = useState<{ uid: string; message: string } | null>(null)
  // Set while the desk is locked. The session is ended, so this is the only
  // thing standing between the lock screen and the queue.
  const [lockedEmail, setLockedEmail] = useState<string | null>(null)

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

  const signOut = useCallback(() => {
    setUser(null)
    setRefused(null)
    void signOutFirebase().catch(() => {})
  }, [])

  const denyAccess = useCallback((uid: string, message: string) => setRefused({ uid, message }), [])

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

  if (user === undefined) {
    return (
      <AuthShell role="clinic">
        <p className="auth-lede" lang={language}>{t(language, 'clinic.checking')}</p>
      </AuthShell>
    )
  }

  if (lockedEmail) {
    return (
      <DeskLock
        role="clinic"
        email={lockedEmail}
        tools={<LanguagePicker language={language} reviewed={deskLocale.reviewed} onChange={deskLocale.onLanguageChange} showLabel />}
        onUseDifferent={() => setLockedEmail(null)}
      />
    )
  }

  if (!user) return <ClinicSignIn {...deskLocale} />

  if (!user.emailVerified) {
    return (
      <ClinicVerify user={user} onSignOut={signOut} onVerified={setUser} />
    )
  }

  const denied = refused?.uid === user.uid ? refused.message : null
  if (access.status !== 'allowed' || denied) {
    return (
      <AuthShell role="clinic">
        <p className="auth-kicker">Clinic access</p>
        <h1 className="auth-title">Waiting for the roster.</h1>
        <p className="auth-lede" role="status">
          {denied ?? (access.status === 'checking' ? 'Checking clinic access…' : access.status === 'allowed' ? '' : access.message)}
        </p>
        <button className="auth-switch" lang={language} onClick={signOut}>{t(language, 'common.otherAccount')}</button>
      </AuthShell>
    )
  }

  return (
    <>
      <ClinicBoard
        key={user.uid}
        user={user}
        onSignOut={signOut}
        onLock={lock}
        onDenied={denyAccess}
        theme={theme}
        onTheme={setTheme}
        {...deskLocale}
      />
      <Analytics />
    </>
  )
}

function ClinicSignIn({ language, reviewed, onLanguageChange }: ClinicLanguage) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    setError('')
    setNote('')
    const fields = readSignInFields(event.currentTarget)
    const result = await signInWithEmail(fields.email, fields.password)
    setBusy(false)
    if (!result.ok) setError(result.message)
  }

  const forgot = async (form: HTMLFormElement | null) => {
    if (busy) return
    setError('')
    setNote('')
    const address = form ? readSignInFields(form).email : email.trim()
    if (!address) {
      setError('Enter the clinic email above, then ask for the reset link.')
      return
    }
    setBusy(true)
    const result = await requestPasswordReset(address)
    setBusy(false)
    if (!result.ok) setError(result.message)
    else setNote(`A reset link is on its way to ${result.email}.`)
  }

  const google = async () => {
    if (busy) return
    setBusy(true)
    setError('')
    const result = await signInWithGoogle()
    setBusy(false)
    if (!result.ok) setError(result.message)
  }

  return (
    <AuthShell
      role="clinic"
      tools={<LanguagePicker language={language} reviewed={reviewed} onChange={onLanguageChange} showLabel />}
    >
      <form onSubmit={submit}>
        <p className="auth-kicker">Clinic sign-in</p>
        <h1 className="auth-title" lang={language}>{t(language, 'clinic.signIn')}</h1>
        <p className="auth-lede">
          The queue holds named households, so it needs a clinic account — not the field
          worker's device login.
        </p>
        {language !== DEFAULT_LOCALE && (
          <p className="auth-lede" lang={language}>{t(language, 'language.draft')}</p>
        )}

        <SignInRoleSwitcher role="clinic" />
        <UseCredentials role="clinic" disabled={busy} onFill={(address, secret) => {
          setEmail(address)
          setPassword(secret)
          setError('')
          setNote('')
        }} />

        <div className="auth-field">
          <label className="auth-label" htmlFor="clinic-email" lang={language}>
            {t(language, 'clinic.email')}
          </label>
          <input
            id="clinic-email"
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
              setError('')
            }}
          />
        </div>

        <div className="auth-field">
          <div className="auth-label-row">
            <label className="auth-label" htmlFor="clinic-password" lang={language}>
              {t(language, 'common.password')}
            </label>
            <button
              type="button"
              lang={language}
              className="auth-link auth-forgot"
              onClick={(event) => void forgot(event.currentTarget.form)}
              disabled={busy}
            >
              {t(language, 'common.forgotPassword')}
            </button>
          </div>
          <input
            id="clinic-password"
            name="password"
            className="auth-input"
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(event) => {
              setPassword(event.target.value)
              setError('')
            }}
          />
        </div>

        {note && (
          <p className="auth-reset-sent" role="status">
            <Icon name="check" size={14} />
            <span>{note}</span>
          </p>
        )}

        {error && (
          <p className="auth-error" role="alert">
            {error}
          </p>
        )}

        <button
          className="auth-submit auth-submit--solid"
          type="submit"
          lang={language}
          disabled={busy}
        >
          <Icon name="lock" size={16} />
          {t(language, busy ? 'common.signingIn' : 'common.signIn')}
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
          The account is checked by Firebase Auth against the clinic roster. The queue keeps
          named households, so the desk never opens on a field passcode.
        </p>
      </form>
    </AuthShell>
  )
}

/** A clinic account exists but its address has not been confirmed yet. */
function ClinicVerify({
  user,
  onSignOut,
  onVerified,
}: {
  user: SignedInUser
  onSignOut: () => void
  onVerified: (user: SignedInUser) => void
}) {
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)

  const resend = async () => {
    setBusy(true)
    const result = await resendVerificationEmail()
    setBusy(false)
    setNote(result.ok ? 'A fresh link is on its way.' : result.message)
  }

  const check = async () => {
    setBusy(true)
    const next = await refreshAuthUser()
    setBusy(false)
    if (!next) {
      setNote('Sign in again to confirm this email.')
      return
    }
    if (!next.emailVerified) {
      setNote('Not confirmed yet. Open the link in the email, then try again.')
      return
    }
    onVerified(next)
  }

  return (
    <AuthShell role="clinic">
      <p className="auth-kicker">One step left</p>
      <h1 className="auth-title">Confirm {user.email}.</h1>
      <p className="auth-lede">
        The desk holds named households, so it waits for the confirmation email before it opens.
        Open the link, then check again.
      </p>
        {note && (
          <p className="auth-note" role="status">
            <Icon name="shield" size={14} />
            <span>{note}</span>
          </p>
        )}
        <button className="auth-submit auth-submit--solid" onClick={() => void check()} disabled={busy}>
          <Icon name="check" size={16} /> I have confirmed — continue
        </button>
        <button className="auth-submit auth-submit--ghost" onClick={() => void resend()} disabled={busy}>
          Send the link again
        </button>
        <button className="auth-switch" onClick={onSignOut}>
          Use a different account
        </button>
    </AuthShell>
  )
}

/**
 * The clinic desk: the other end of the handoff.
 *
 * A referral that leaves a device at the signal point lands here, where a nurse
 * claims it, acknowledges it with a note the field worker can act on, and marks
 * the household as arrived. Second opinions land here too, so the clinician —
 * not only the simulated desk — can answer.
 */
function ClinicBoard({ user, onSignOut, onLock, onDenied, theme, onTheme, language, reviewed, onLanguageChange }: ClinicLanguage & {
  user: SignedInUser
  onSignOut: () => void
  onLock: () => void
  onDenied: (uid: string, message: string) => void
  theme: Theme
  onTheme: (theme: Theme) => void
}) {
  const [queue, setQueue] = useState<ClinicQueue | null>(null)
  const [proposals, setProposals] = useState<ClinicProposal[]>([])
  const [proposalNote, setProposalNote] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [tab, setTab] = useState<Tab>('referrals')
  const [navOpen, setNavOpen] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [editor, setEditor] = useState<string | null>(null)
  const [draft, setDraft] = useState<Record<string, string>>({})

  const load = useCallback(async () => {
    try {
      const token = await currentIdToken(user.uid)
      if (!token) {
        onSignOut()
        return
      }
      // The proposals ride along with the queue, so a draft the assistant filed
      // mid-conversation shows up on the same refresh without its own timer.
      const [next, pending] = await Promise.all([
        fetchClinicQueue(token),
        // A failed read keeps the cards already on screen: a transient district
        // error must not look like "nothing to approve", least of all under a
        // nurse's cursor.
        fetchClinicProposals(token).catch(() => null),
      ])
      setQueue(next)
      if (pending) setProposals(pending)
      setError(null)
    } catch (cause) {
      if (cause instanceof ClinicRequestError && cause.status === 403) {
        onDenied(user.uid, cause.message)
        return
      }
      const message = clinicErrorMessage(cause, onSignOut)
      if (message) setError(message)
    }
  }, [onSignOut, onDenied, user.uid])

  useEffect(() => {
    void load()
    // The field app syncs when it finds signal; keep the desk current without
    // making the nurse reload.
    const timer = window.setInterval(() => void load(), 15000)
    return () => window.clearInterval(timer)
  }, [load])

  const run = async (kind: ClinicItemKind, id: string, action: ClinicActionName, note?: string, reviewerEmail?: string, outcome?: ReferralOutcome) => {
    const key = `${id}:${action}`
    setBusy(key)
    try {
      const token = await currentIdToken(user.uid)
      if (!token) {
        onSignOut()
        return
      }
      await sendClinicAction(token, { kind, id, action, note, reviewerEmail, outcome })
      setEditor(null)
      setDraft((current) => ({ ...current, [id]: '', [`outcome:${id}`]: '' }))
      await load()
    } catch (cause) {
      if (cause instanceof ClinicRequestError && cause.status === 403) {
        onDenied(user.uid, cause.message)
        return
      }
      const message = clinicErrorMessage(cause, onSignOut)
      if (message) setError(message)
    } finally {
      setBusy(null)
    }
  }

  /**
   * Approving runs the desk's acknowledge path on the district; the list then
   * reloads, so a card that another nurse already decided disappears rather
   * than sitting there as a stale button.
   */
  const decide = async (id: string, decision: 'approve' | 'reject') => {
    const key = `proposal:${id}:${decision}`
    setBusy(key)
    setProposalNote('')
    try {
      const token = await currentIdToken(user.uid)
      if (!token) {
        onSignOut()
        return
      }
      await decideClinicProposal(token, id, decision)
      setProposalNote(
        decision === 'approve'
          ? 'Acknowledged — the note and the audit row are on the referral now.'
          : 'Rejected. Nothing was written to the queue.',
      )
      await load()
    } catch (cause) {
      if (cause instanceof ClinicRequestError && cause.status === 403) {
        onDenied(user.uid, cause.message)
        return
      }
      const message = clinicErrorMessage(cause, onSignOut)
      if (message) setError(message)
      // A decision that lost a race is not an error to retry blindly: reload.
      await load()
    } finally {
      setBusy(null)
    }
  }

  const referrals = queue?.referrals ?? []
  const escalations = queue?.escalations ?? []
  const waiting = referrals.filter((item) => item.stage === 'new').length
  const claimed = referrals.filter((item) => item.stage === 'claimed').length
  const acknowledged = referrals.filter((item) => item.stage === 'acknowledged').length
  const arrived = referrals.filter((item) => item.stage === 'arrived').length
  const openOpinions = escalations.filter((item) => item.stage !== 'answered').length

  const active = tab === 'referrals' ? referrals : escalations

  return (
    <div className="clinic">
      <ClinicNavDrawer
        open={navOpen}
        tab={tab}
        onTab={setTab}
        onClose={() => setNavOpen(false)}
        referrals={referrals.length}
        escalations={escalations.length}
        language={language}
        theme={theme}
        onTheme={onTheme}
        onLock={onLock}
        onSignOut={onSignOut}
      />
      <header className="clinic-top">
        {/* Narrow screens only: the same sections the row below holds, one thumb-reach
            from the top of a wrapped header. */}
        <button
          type="button"
          className="clinic-menu"
          onClick={() => setNavOpen(true)}
          aria-haspopup="dialog"
          lang={language}
          aria-label={t(language, 'nav.openSections')}
        >
          <Icon name="menu" size={18} />
        </button>
        <div className="clinic-brand">
          <span className="clinic-mark">
            <Icon name="home" size={17} />
          </span>
          <span>
            <strong>Munda</strong>
            <em lang={language}>{language === DEFAULT_LOCALE ? 'clinic desk' : t(language, 'clinic.desk')}</em>
          </span>
        </div>
        <div className="clinic-identity">
          <span className="clinic-nurse">{queue?.nurse ?? user.email}</span>
          <span className="clinic-place" lang={queue ? undefined : language}>{queue?.clinicName ?? t(language, 'clinic.desk')}</span>
        </div>
        <div className="clinic-links">
          <LanguagePicker language={language} reviewed={reviewed} onChange={onLanguageChange} />
          <a className="clinic-link" href="/app.html" lang={language}>
            {t(language, 'clinic.fieldApp')} <Icon name="chevron" size={13} />
          </a>
          <button type="button" className="clinic-link clinic-link--button" lang={language} onClick={onSignOut}>
            {t(language, 'common.signOut')}
          </button>
        </div>
      </header>

      <div className="clinic-body">
        <ClinicSidebar
          tab={tab}
          onTab={setTab}
          referrals={referrals.length}
          escalations={escalations.length}
          language={language}
          theme={theme}
          onTheme={onTheme}
          onSignOut={onSignOut}
        />

        <main className="clinic-main">
        <div className="clinic-intro">
          <div>
            <p className="eyebrow">Referral intake</p>
            <h1>Today's handoffs</h1>
            <p className="clinic-lede">
              Referrals and hard cases arrive here when a health worker reaches signal. Claim a case
              before you pick it up, acknowledge it with a note on the record, and mark it arrived
              when the household reaches the gate.
            </p>
          </div>
          <button className="btn btn--outline clinic-refresh" lang={language} onClick={() => void load()}>
            <Icon name="sync" size={15} /> {t(language, 'common.refresh')}
          </button>
        </div>

        {language !== DEFAULT_LOCALE && (
          <p className="clinic-lede" lang={language}>{t(language, 'language.draft')}</p>
        )}

        {error && (
          <p className="clinic-error">
            <Icon name="offline" size={14} /> {error}
          </p>
        )}

        <section className="clinic-stats" aria-label="Queue summary">
          <div>
            <strong>{waiting}</strong>
            <span>Waiting to be claimed</span>
          </div>
          <div>
            <strong>{claimed}</strong>
            <span>In hand</span>
          </div>
          <div>
            <strong>{acknowledged}</strong>
            <span>Acknowledged</span>
          </div>
          <div>
            <strong>{arrived}</strong>
            <span>Arrived today</span>
          </div>
          <div>
            <strong>{openOpinions}</strong>
            <span>Opinions open</span>
          </div>
        </section>

        {/* A draft the assistant filed waits here until someone at the desk acts. */}
        {proposalNote && (
          <p className="clinic-success" role="status">
            <Icon name="check" size={14} /> {proposalNote}
          </p>
        )}

        {proposals.length > 0 && (
          <section className="clinic-panel proposal-panel" aria-label="Assistant proposals">
            <header className="section-head">
              <h2>From the assistant</h2>
              <span className="chip chip--neutral chip--xs">{proposals.length} waiting</span>
            </header>
            <p className="clinic-lede">
              Munda drafted these from this desk's own conversation. Nothing is on the record until
              someone here approves it.
            </p>
            {proposals.map((proposal) => (
              <ProposalCard key={proposal.id} proposal={proposal} busy={busy} onDecide={decide} />
            ))}
          </section>
        )}

        <div className="clinic-tabs" role="tablist" lang={language} aria-label={t(language, 'clinic.queues')}>
          <button
            role="tab"
            aria-selected={tab === 'referrals'}
            className={tab === 'referrals' ? 'on' : ''}
            onClick={() => setTab('referrals')}
          >
            {t(language, 'nav.referrals')} <span>{referrals.length}</span>
          </button>
          <button
            role="tab"
            aria-selected={tab === 'escalations'}
            className={tab === 'escalations' ? 'on' : ''}
            onClick={() => setTab('escalations')}
          >
            {t(language, 'clinic.secondOpinions')} <span>{escalations.length}</span>
          </button>
          <button
            role="tab"
            aria-selected={tab === 'handover'}
            className={tab === 'handover' ? 'on' : ''}
            onClick={() => setTab('handover')}
          >
            Shift handover
          </button>
          <button
            role="tab"
            aria-selected={tab === 'setup'}
            className={tab === 'setup' ? 'on' : ''}
            onClick={() => setTab('setup')}
          >
            {t(language, 'clinic.team')}
          </button>
        </div>

        {!queue && !error && <p className="clinic-empty">Opening the queue…</p>}

        {queue && (tab === 'referrals' || tab === 'escalations') && active.length === 0 && (
          <div className="clinic-empty">
            <Icon name="check" size={18} />
            <strong>{tab === 'referrals' ? 'No referrals waiting' : 'No second opinions waiting'}</strong>
            <span>
              {tab === 'referrals'
                ? 'Anything queued on a device appears here at its next sync.'
                : 'Hard cases appear here when a worker asks for a second opinion.'}
            </span>
          </div>
        )}

        {tab === 'setup'
          ? <ClinicSetup onSignOut={onSignOut} uid={user.uid} />
          : tab === 'handover'
          ? queue && <ShiftHandover queue={queue} stale={Boolean(error)} />
          : tab === 'referrals'
          ? referrals.map((item) => (
              <ReferralCard
                key={item.id}
                item={item}
                busy={busy}
                editor={editor}
                draft={draft}
                onEditor={setEditor}
                onDraft={(id, value) => setDraft((current) => ({ ...current, [id]: value }))}
                onAction={run}
              />
            ))
          : escalations.map((item) => (
              <EscalationCard
                key={item.id}
                item={item}
                reviewers={queue?.reviewers ?? []}
                deskEmail={queue?.deskEmail ?? user.email}
                busy={busy}
                editor={editor}
                draft={draft}
                onEditor={setEditor}
                onDraft={(id, value) => setDraft((current) => ({ ...current, [id]: value }))}
                onAction={run}
              />
            ))}

        <p className="clinic-foot">
          Referrals stay on the device until signal, then arrive here in one batch. Nothing is
          auto-closed: a case only moves when someone at this desk touches it.
        </p>
        </main>
      </div>
      <AssistantBubble
        surface="clinic"
        uid={user.uid}
        onOpenFallback={() => setTab('setup')}
        onDenied={(message) => onDenied(user.uid, message)}
      />
    </div>
  )
}

interface CardProps<T> {
  item: T
  busy: string | null
  editor: string | null
  draft: Record<string, string>
  onEditor: (id: string | null) => void
  onDraft: (id: string, value: string) => void
  onAction: (kind: ClinicItemKind, id: string, action: ClinicActionName, note?: string, reviewerEmail?: string, outcome?: ReferralOutcome) => Promise<void>
}

function ReferralCard({ item, busy, editor, draft, onEditor, onDraft, onAction }: CardProps<ClinicReferralItem>) {
  const isBusy = busy?.startsWith(item.id) ?? false
  const note = draft[item.id] ?? ''
  // The outcome editor drafts under its own key: sharing the acknowledgement
  // draft would carry the worker note into the outcome field (and back).
  const outcomeNote = draft[`outcome:${item.id}`] ?? ''
  const immediate = item.urgency === 'immediate'

  return (
    <article className={`inbox-card${immediate ? ' inbox-card--now' : ''}`}>
      <header className="inbox-head">
        <span className={`inbox-priority${immediate ? ' now' : ''}`}>
          {immediate ? 'Immediate' : 'Same day'}
        </span>
        <span className="inbox-ref">{item.id.replace('ref-', 'R-').toUpperCase()}</span>
        {item.stage === 'new' && <WaitingBadge item={item} urgent={immediate} />}
        <span className="inbox-time">
          queued {clock(item.createdAt)} · arrived {clock(item.receivedAt)} · {relative(item.receivedAt)}
        </span>
      </header>

      <h2>{item.dangerSign}</h2>

      <dl className="inbox-facts">
        <div>
          <dt>Household</dt>
          <dd>
            {item.householdLabel}
            <span>
              {item.village}
              {item.distanceKm !== null ? ` · ${item.distanceKm} km from the clinic` : ''}
            </span>
          </dd>
        </div>
        <div>
          <dt>Landmark</dt>
          <dd>{item.location || '—'}</dd>
        </div>
        {item.note && (
          <div>
            <dt>Field note</dt>
            <dd>{item.note}</dd>
          </div>
        )}
      </dl>

      <Stage strip={stageStrip(item)} />

      <div className="inbox-actions">
        {item.stage === 'new' && (
          <button
            className="btn btn--primary"
            disabled={isBusy}
            onClick={() => void onAction('referral', item.id, 'claim')}
          >
            <Icon name="check" size={15} /> {isBusy ? 'Claiming…' : 'Claim this case'}
          </button>
        )}

        {item.stage !== 'new' && !item.acknowledgedAt && (
          <button
            className="btn btn--outline"
            onClick={() => onEditor(editor === item.id ? null : item.id)}
          >
            <Icon name="book" size={15} /> Acknowledge with a note
          </button>
        )}

        {item.stage === 'acknowledged' && (
          <button
            className="btn btn--primary"
            disabled={isBusy}
            onClick={() => void onAction('referral', item.id, 'arrive')}
          >
            <Icon name="home" size={15} /> {isBusy ? 'Saving…' : 'Mark arrived'}
          </button>
        )}

        {item.stage === 'arrived' && (
          <>
            <span className="inbox-done">
              <Icon name="check" size={14} /> Arrived {clock(item.arrivedAt)}
            </span>
            <button
              className="btn btn--outline"
              onClick={() => onEditor(editor === `outcome:${item.id}` ? null : `outcome:${item.id}`)}
            >
              <Icon name="book" size={15} /> {item.outcome ? 'Update outcome' : 'Record outcome'}
            </button>
          </>
        )}
      </div>

      {item.stage === 'arrived' && item.outcome && (
        <p className="inbox-ack">
          <Icon name="check" size={13} />
          <span>
            <strong>Outcome:</strong> {REFERRAL_OUTCOMES.find((row) => row.code === item.outcome)?.label ?? item.outcome}
            {item.outcomeNote ? ` — ${item.outcomeNote}` : ''}
            {item.outcomeAt ? ` · recorded ${clock(item.outcomeAt)}` : ''}
          </span>
        </p>
      )}

      {item.stage === 'arrived' && editor === `outcome:${item.id}` && (
        <OutcomeEditor
          item={item}
          note={outcomeNote || item.outcomeNote || ''}
          isBusy={isBusy}
          onDraft={(value) => onDraft(`outcome:${item.id}`, value)}
          onSubmit={(code, text) => void onAction('referral', item.id, 'outcome', text, undefined, code)}
        />
      )}

      {editor === item.id && !item.acknowledgedAt && (
        <form
          className="inbox-editor"
          onSubmit={(event) => {
            event.preventDefault()
            if (note.trim()) void onAction('referral', item.id, 'acknowledge', note)
          }}
        >
          <label htmlFor={`ack-${item.id}`}>Note for the health worker</label>
          <textarea
            id={`ack-${item.id}`}
            value={note}
            rows={3}
            maxLength={600}
            placeholder="Seen the referral. Bring her to the antenatal bay; we will take her straight through."
            onChange={(event) => onDraft(item.id, event.target.value)}
          />
          <div className="inbox-editor-foot">
            <span>Saved against this referral on the clinic record.</span>
            <button className="btn btn--primary" type="submit" disabled={isBusy || !note.trim()}>
              {isBusy ? 'Saving…' : 'Acknowledge'}
            </button>
          </div>
        </form>
      )}

      {item.ackNote && (
        <p className="inbox-ack">
          <Icon name="check" size={13} />
          <span>
            <strong>Acknowledgement sent:</strong> {item.ackNote}
          </span>
        </p>
      )}
    </article>
  )
}

/**
 * What happened after arrival. The code is the record the district counts;
 * the note is the detail a worker on the next round can act on.
 */
function OutcomeEditor({
  item,
  note,
  isBusy,
  onDraft,
  onSubmit,
}: {
  item: ClinicReferralItem
  note: string
  isBusy: boolean
  onDraft: (value: string) => void
  onSubmit: (code: ReferralOutcome, text: string) => void
}) {
  const [code, setCode] = useState<ReferralOutcome>(item.outcome ?? 'seen')
  return (
    <form
      className="inbox-editor"
      onSubmit={(event) => {
        event.preventDefault()
        onSubmit(code, note.trim())
      }}
    >
      <label htmlFor={`outcome-${item.id}`}>What happened after arrival</label>
      <select
        id={`outcome-${item.id}`}
        value={code}
        onChange={(event) => setCode(event.target.value as ReferralOutcome)}
      >
        {REFERRAL_OUTCOMES.map((row) => (
          <option key={row.code} value={row.code}>{row.label}</option>
        ))}
      </select>
      <textarea
        id={`outcome-note-${item.id}`}
        value={note}
        rows={3}
        maxLength={600}
        placeholder="Detail for the record, e.g. admitted to the antenatal bay; newborn volume feeds started."
        onChange={(event) => onDraft(event.target.value)}
      />
      <div className="inbox-editor-foot">
        <span>Closes this referral on the clinic record.</span>
        <button className="btn btn--primary" type="submit" disabled={isBusy}>
          {isBusy ? 'Saving…' : 'Record outcome'}
        </button>
      </div>
    </form>
  )
}

function proposalTitle(proposal: ClinicProposal) {
  return proposal.tool === 'acknowledge_referral'
    ? `Acknowledge ${proposal.targetId.replace('ref-', 'R-').toUpperCase()}`
    : proposal.tool
}

/**
 * One proposal, with the two things a nurse can do about it.
 *
 * The note is shown exactly as the assistant captured it, because this is the
 * last place it can be read before it lands on the referral.
 */
function ProposalCard({
  proposal,
  busy,
  onDecide,
}: {
  proposal: ClinicProposal
  busy: string | null
  onDecide: (id: string, decision: 'approve' | 'reject') => Promise<void>
}) {
  const approving = busy === `proposal:${proposal.id}:approve`
  const rejecting = busy === `proposal:${proposal.id}:reject`
  return (
    <article className="proposal-card">
      <header className="proposal-head">
        <strong>{proposalTitle(proposal)}</strong>
        <span className="proposal-meta">
          drafted by {proposal.accountName} · {relative(proposal.createdAt)}
        </span>
      </header>
      <dl className="proposal-facts">
        <div>
          <dt>Referral</dt>
          <dd>{proposal.targetId.replace('ref-', 'R-').toUpperCase()}</dd>
        </div>
        <div>
          <dt>Note for the record</dt>
          <dd>{proposal.note}</dd>
        </div>
      </dl>
      <div className="proposal-actions">
        <button
          className="btn btn--primary"
          disabled={Boolean(busy)}
          onClick={() => void onDecide(proposal.id, 'approve')}
        >
          <Icon name="check" size={15} /> {approving ? 'Approving…' : 'Approve and acknowledge'}
        </button>
        <button
          className="btn btn--outline"
          disabled={Boolean(busy)}
          onClick={() => void onDecide(proposal.id, 'reject')}
        >
          {rejecting ? 'Rejecting…' : 'Reject'}
        </button>
      </div>
      {proposal.error && (
        <p className="clinic-error">
          <Icon name="offline" size={14} /> {proposal.error}
        </p>
      )}
    </article>
  )
}

function ShiftHandover({ queue, stale }: { queue: ClinicQueue; stale: boolean }) {
  const referrals = queue.referrals.filter((item) => item.stage !== 'arrived')
  const opinions = queue.escalations.filter((item) => item.stage !== 'answered')
  const activeReviewers = new Set(queue.reviewers?.map((reviewer) => reviewer.email))
  return (
    <section className="clinic-panel" aria-label="Shift handover">
      <h2>Shift handover</h2>
      <p role="status">{stale ? 'Queue refresh failed. Last confirmed' : 'Queue checked'} {clock(queue.generatedAt)}</p>
      <h3>Referrals awaiting arrival ({referrals.length})</h3>
      {referrals.length > 0 ? <ul>
        {referrals.map((item) => (
          <li key={item.id}>
            <strong>{item.urgency === 'immediate' ? 'Immediate · ' : ''}{item.householdLabel}</strong>
            {' · '}{item.stage === 'new' ? 'Needs triage' : item.stage === 'claimed' ? 'Needs acknowledgement' : 'Awaiting arrival'}
            {' · '}{item.nurse ?? 'Unclaimed'} · received {clock(item.receivedAt)}
            {item.ackNote && <p>{item.ackNote}</p>}
          </li>
        ))}
      </ul> : <p>No referrals awaiting arrival.</p>}
      <h3>Second opinions awaiting a reply ({opinions.length})</h3>
      {opinions.length > 0 ? <ul>
        {opinions.map((item) => (
          <li key={item.id}>
            <strong>{item.id}</strong> · {item.reviewer
              ? `${item.reviewer.name}${activeReviewers.has(item.reviewer.email) ? '' : ' (reassign)'}`
              : 'Needs a reviewer'} · received {clock(item.receivedAt)}
            <p>{item.summary}</p>
          </li>
        ))}
      </ul> : <p>No second opinions awaiting a reply.</p>}
    </section>
  )
}

function EscalationCard({
  item,
  reviewers,
  deskEmail,
  busy,
  editor,
  draft,
  onEditor,
  onDraft,
  onAction,
}: CardProps<ClinicEscalationItem> & { reviewers: ClinicQueue['reviewers']; deskEmail: string }) {
  const isBusy = busy?.startsWith(item.id) ?? false
  const note = draft[item.id] ?? ''
  const [reviewerEmail, setReviewerEmail] = useState('')
  const canAnswer = item.stage !== 'answered' && item.reviewer?.email === deskEmail
  const reviewerAvailable = reviewers.some((reviewer) => reviewer.email === item.reviewer?.email)

  return (
    <article className="inbox-card">
      <header className="inbox-head">
        <span className="inbox-priority">Second opinion</span>
        <span className="inbox-ref">{item.id.replace('esc-', 'E-').toUpperCase()}</span>
        {item.stage === 'new' && <WaitingBadge item={item} urgent />}
        <span className="inbox-time">asked {clock(item.createdAt)} · arrived {clock(item.receivedAt)}</span>
      </header>

      <h2>{item.flags[0] ?? 'Hard case for the desk'}</h2>

      <p className="inbox-summary">{item.summary}</p>

      {item.flags.length > 0 && (
        <ul className="inbox-flags">
          {item.flags.map((flag) => (
            <li key={flag}>{flag}</li>
          ))}
        </ul>
      )}

      {item.simulated && !item.answerNote && (
        <p className="inbox-simulated">
          <Icon name="cloud" size={13} />
          <span>
            <strong>Provisional reply already sent:</strong> {item.simulated.impression} It is
            marked “Simulated reply” on her device until a clinician answers here.
          </span>
        </p>
      )}

      <Stage strip={escalationStrip(item)} />

      {item.stage !== 'answered' && (
        <form className="inbox-editor" onSubmit={(event) => {
          event.preventDefault()
          if (reviewerEmail) void onAction('escalation', item.id, 'assign', undefined, reviewerEmail)
        }}>
          <label className="clinic-field">
            <span>{item.reviewer ? `Reviewer: ${item.reviewer.name}${reviewerAvailable ? '' : ' (inactive)'}` : 'Assign a reviewer'}</span>
            <select value={reviewerEmail} onChange={(event) => setReviewerEmail(event.target.value)}>
              <option value="">Choose an active clinic reviewer</option>
              {reviewers.map(({ email, name }) => <option key={email} value={email}>{name} ({email})</option>)}
            </select>
          </label>
          <button className="btn btn--outline" type="submit" disabled={isBusy || !reviewerEmail || reviewerEmail === item.reviewer?.email}>
            {item.reviewer ? 'Reassign' : 'Assign'}
          </button>
        </form>
      )}

      <div className="inbox-actions">
        {item.stage !== 'answered' && !item.reviewer && (
          <button
            className="btn btn--primary"
            disabled={isBusy}
            onClick={() => void onAction('escalation', item.id, 'claim')}
          >
            <Icon name="check" size={15} /> {isBusy ? 'Claiming…' : 'Take this case'}
          </button>
        )}
        {canAnswer && (
          <button
            className="btn btn--outline"
            onClick={() => onEditor(editor === item.id ? null : item.id)}
          >
            <Icon name="book" size={15} /> Answer with a note
          </button>
        )}
        {item.stage === 'answered' && (
          <span className="inbox-done">
            <Icon name="check" size={14} /> Answered {clock(item.answeredAt)}
          </span>
        )}
      </div>

      {editor === item.id && canAnswer && (
        <form
          className="inbox-editor"
          onSubmit={(event) => {
            event.preventDefault()
            if (note.trim()) void onAction('escalation', item.id, 'answer', note)
          }}
        >
          <label htmlFor={`ans-${item.id}`}>Clinical reply</label>
          <textarea
            id={`ans-${item.id}`}
            value={note}
            rows={3}
            maxLength={600}
            placeholder="Bring the baby in today. We will see her at the under-five desk when she arrives."
            onChange={(event) => onDraft(item.id, event.target.value)}
          />
          <div className="inbox-editor-foot">
            <span>Recorded as the clinician's answer for this case.</span>
            <button className="btn btn--primary" type="submit" disabled={isBusy || !note.trim()}>
              {isBusy ? 'Saving…' : 'Answer'}
            </button>
          </div>
        </form>
      )}

      {item.answerNote && (
        <p className="inbox-ack">
          <Icon name="check" size={13} />
          <span>
            <strong>Clinician's reply:</strong> {item.answerNote}
          </span>
        </p>
      )}
    </article>
  )
}

function Stage({ strip }: { strip: { label: string; at?: string | null }[] }) {
  return (
    <ol className="inbox-stage">
      {strip.map((step) => (
        <li key={step.label} className={step.at ? 'done' : ''}>
          <span className="inbox-dot" />
          {step.label}
          {step.at && <em>{clock(step.at)}</em>}
        </li>
      ))}
    </ol>
  )
}

function stageStrip(item: ClinicReferralItem) {
  return [
    { label: 'Queued on the device', at: item.createdAt },
    { label: 'Received at the clinic', at: item.receivedAt },
    { label: item.nurse ? `Claimed by ${item.nurse}` : 'Not claimed yet', at: item.claimedAt },
    { label: 'Acknowledged', at: item.acknowledgedAt },
    { label: 'Arrived', at: item.arrivedAt },
  ]
}

function escalationStrip(item: ClinicEscalationItem) {
  return [
    { label: 'Asked from the device', at: item.createdAt },
    { label: 'Received at the clinic', at: item.receivedAt },
    { label: item.nurse ? `Taken by ${item.nurse}` : 'Not taken yet', at: item.claimedAt },
    { label: 'Clinician answered', at: item.answeredAt },
  ]
}

/**
 * Team and round setup.
 *
 * The roster starts as district configuration, but a clinic has to be able to
 * stop a lost device and assign tomorrow's households without a deploy. Both
 * writes are staff-only on the Worker; this panel only calls those routes.
 */
function ClinicSetup({ onSignOut, uid }: { onSignOut: () => void; uid: string }) {
  const [team, setTeam] = useState<ClinicTeam | null>(null)
  const [workerId, setWorkerId] = useState('')
  const [error, setError] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState('')
  useEffect(() => {
    let cancelled = false
    const load = async () => {
      try {
        const token = await currentIdToken(uid)
        if (!token) {
          onSignOut()
          return
        }
        const next = await fetchClinicTeam(token)
        if (cancelled) return
        setTeam(next)
        const worker = next.accounts.find((row) => row.role === 'worker' && row.active)
        if (worker?.workerId) setWorkerId(worker.workerId)
      } catch (cause) {
        const message = clinicErrorMessage(cause, onSignOut)
        if (message && !cancelled) setError(message)
      }
    }
    void load()
    return () => {
      cancelled = true
    }
  }, [onSignOut, uid])

  /** One busy/error/note dance for both team actions; only the call differs. */
  const runTeamAction = async (
    email: string,
    action: (token: string) => Promise<void>,
    apply: (current: ClinicTeam) => ClinicTeam,
    note: string,
  ) => {
    setBusy(email)
    setError('')
    setNote('')
    try {
      const token = await currentIdToken(uid)
      if (!token) return onSignOut()
      await action(token)
      setTeam((current) => (current ? apply(current) : current))
      setNote(note)
    } catch (cause) {
      const message = clinicErrorMessage(cause, onSignOut)
      if (message) setError(message)
    } finally {
      setBusy('')
    }
  }

  const switchAccount = (email: string, active: boolean) =>
    runTeamAction(
      email,
      (token) => setClinicAccountActive(token, email, active),
      (current) => ({
        ...current,
        accounts: current.accounts.map((row) =>
          row.email === email ? { ...row, active } : row,
        ),
      }),
      active
        ? `${email} can use the field app again at its next request.`
        : `${email} is switched off. Its open session stops on the next request.`,
    )

  const requestWipe = (workerId: string, email: string, wipe: boolean) =>
    runTeamAction(
      email,
      (token) => setDeviceWipe(token, workerId, wipe),
      (current) => ({
        ...current,
        accounts: current.accounts.map((row) =>
          row.workerId === workerId ? { ...row, wipePending: wipe } : row,
        ),
      }),
      wipe
        ? `${email}'s device will erase itself at its next sync.`
        : `The wipe request for ${email}'s device is cancelled.`,
    )

  const workers = team?.accounts.filter((row) => row.role === 'worker') ?? []

  return (
    <div className="clinic-setup">
      {error && (
        <p className="clinic-error">
          <Icon name="offline" size={14} /> {error}
        </p>
      )}
      {note && (
        <p className="clinic-success" role="status">
          <Icon name="check" size={14} /> {note}
        </p>
      )}

      <section className="clinic-panel" aria-label="Clinic team">
        <header className="section-head">
          <h2>Team</h2>
          <span className="chip chip--neutral chip--xs">
            {team ? `${team.accounts.filter((row) => row.active).length} active` : 'Loading…'}
          </span>
        </header>
        <p className="clinic-lede">
          Switching an account off stops that device at its next request, including a session that
          signed in before the change. The district roster still seeds who exists; this only decides
          who is allowed today.
        </p>
        {team?.accounts.map((row) => (
          <div className="clinic-team-row" key={row.email}>
            <span className="clinic-team-main">
              <strong>{row.name}</strong>
              <em>
                {row.email} · {row.role === 'worker' ? 'field worker' : 'clinic desk'}
              </em>
            </span>
            <span className={`chip chip--xs ${row.active ? 'chip--ok' : 'chip--warn'}`}>
              {row.active ? 'Active' : 'Switched off'}
            </span>
            {row.role === 'worker' && row.wipePending && (
              <span className="chip chip--xs chip--danger">Wipe pending</span>
            )}
            {team.canManageAccess !== false && row.role === 'worker' && (
              <button
                className="btn btn--outline"
                disabled={busy === row.email}
                onClick={() => void switchAccount(row.email, !row.active)}
              >
                {row.active ? 'Switch off' : 'Switch on'}
              </button>
            )}
            {team.canManageAccess !== false && row.role === 'worker' && row.workerId && (
              <button
                className="btn btn--outline"
                disabled={busy === row.email}
                onClick={() => row.workerId && void requestWipe(row.workerId, row.email, !row.wipePending)}
              >
                {row.wipePending ? 'Cancel wipe' : 'Request wipe'}
              </button>
            )}
          </div>
        ))}
        {team && team.accounts.length === 0 && (
          <p className="clinic-empty">No accounts are on this clinic's roster yet.</p>
        )}
      </section>

      <section className="clinic-panel" aria-label="Worker round">
        <header className="section-head">
          <h2>Round</h2>
          <span className="chip chip--neutral chip--xs">{workers.length} workers</span>
        </header>
        {workers.length > 0 ? (
          <>
            <label className="clinic-field">
              <span>Worker</span>
              <select value={workerId} onChange={(event) => setWorkerId(event.target.value)}>
                <option value="">Choose a worker</option>
                {workers.map((row) => (
                  <option key={row.workerId ?? row.email} value={row.workerId ?? ''}>
                    {row.name}{row.active ? '' : ' (switched off)'}
                  </option>
                ))}
              </select>
            </label>
            {workerId && <RoundEditor key={workerId} workerId={workerId} uid={uid} onSignOut={onSignOut} />}
          </>
        ) : (
          <p className="clinic-empty">Add a field worker to the roster before assigning a round.</p>
        )}
      </section>
    </div>
  )
}
