import { useEffect, useRef, useState } from 'react'
import { useApp, useCounts } from '../store'
import { clock, relative, shortDate } from '../lib/time'
import { useOfflineReadiness } from './OfflineReadiness'
import { Icon } from './Icon'
import { PackProvenanceLine } from './PackProvenance'
import { ThemeToggle } from './ThemeToggle'
import { DEFAULT_LOCALE, localeLabel, t } from '../lib/i18n'
import { LanguagePicker } from './LanguagePicker'

/**
 * The profile: who this device works for, what it is holding, and the three
 * ways out. It is the account surface the sidebar footer hints at, with room
 * for the details a worker or a supervisor may need to read aloud: the worker
 * code, the clinic, the session, the pack that is speaking, and the state of
 * the encrypted record.
 *
 * Nothing here is invented locally. Name, role, clinic and district only come
 * from the district's morning sync; until then the screen shows the signed-in
 * account and says so.
 */

const initials = (name: string) =>
  name
    .split(' ')
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .join('') || '—'

export function ProfileScreen({ onOpenSync }: { onOpenSync: () => void }) {
  const worker = useApp((state) => state.worker)
  const session = useApp((state) => state.session)
  const signal = useApp((state) => state.signal)
  const protocol = useApp((state) => state.protocol)
  const visits = useApp((state) => state.visits)
  const referrals = useApp((state) => state.referrals)
  const escalations = useApp((state) => state.escalations)
  const lastSyncAt = useApp((state) => state.lastSyncAt)
  const lockDevice = useApp((state) => state.lockDevice)
  const changePasscode = useApp((state) => state.changePasscode)
  const showToast = useApp((state) => state.showToast)
  const language = useApp((state) => state.language)
  const reviewed = useApp((state) => state.reviewedPacks)
  const setLanguage = useApp((state) => state.setLanguage)
  const signOut = useApp((state) => state.signOut)
  const wipeDevice = useApp((state) => state.wipeDevice)
  const offline = useOfflineReadiness()
  const counts = useCounts()

  const [confirm, setConfirm] = useState<'signout' | 'wipe' | null>(null)
  const cancelRef = useRef<HTMLButtonElement>(null)
  const [changing, setChanging] = useState(false)
  const [currentPin, setCurrentPin] = useState('')
  const [nextPin, setNextPin] = useState('')
  const [confirmPin, setConfirmPin] = useState('')
  const [pinError, setPinError] = useState('')
  const [pinNote, setPinNote] = useState('')
  const [pinBusy, setPinBusy] = useState(false)

  const digitsOnly = (value: string) => value.replace(/\D/g, '').slice(0, 4)

  const closePasscode = () => {
    setChanging(false)
    setCurrentPin('')
    setNextPin('')
    setConfirmPin('')
    setPinError('')
    setPinBusy(false)
  }

  const submitPasscode = async () => {
    if (pinBusy) return
    setPinError('')
    if (nextPin.length !== 4 || currentPin.length !== 4) {
      setPinError('Both passcodes are four digits.')
      return
    }
    if (nextPin !== confirmPin) {
      setPinError('The new passcode and its confirmation do not match.')
      return
    }
    setPinBusy(true)
    const result = await changePasscode(currentPin, nextPin)
    setPinBusy(false)
    if (!result.ok) {
      setPinError(result.message ?? 'The passcode could not be changed.')
      return
    }
    closePasscode()
    setPinNote('Field passcode changed. The record was re-encrypted on this device.')
    showToast('Field passcode changed.', 'ok')
  }

  /* Escape backs out of a confirmation, the same as the sidebar menu. */
  useEffect(() => {
    if (!confirm) return
    cancelRef.current?.focus()
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setConfirm(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [confirm])

  const name = worker?.name ?? session?.email ?? 'Signed-in account'
  const code = worker?.id ? worker.id.toUpperCase() : '—'
  const waiting = counts.waiting

  return (
    <div className="screen-body profile">
      <section className="profile-hero" aria-label="Field profile">
        <span className="profile-avatar" aria-hidden="true">
          {initials(name)}
        </span>
        <div className="profile-ident">
          <p className="profile-eyebrow">Field profile</p>
          <h2>{name}</h2>
          <p className="profile-role">
            {worker?.role ?? 'District account'}
            {worker && (
              <>
                <span className="profile-role-dot" aria-hidden="true" />
                <span className="profile-code">{code}</span>
              </>
            )}
          </p>
          <p className="profile-place">
            {worker ? `${worker.clinicName} · ${worker.district}` : 'Waiting for the district profile'}
          </p>
        </div>
        <div className="profile-hero-chips">
          <span className="profile-chip">
            <Icon name="shield" size={12} /> {offline.label}
          </span>
          <span className={`profile-chip profile-chip--${signal === 'online' ? 'online' : 'offline'}`}>
            <span className="profile-chip-dot" aria-hidden="true" />
            {signal === 'online' ? 'Connected' : 'No connection'}
          </span>
        </div>
      </section>

      {!worker && (
        <section className="card profile-callout">
          <p className="eyebrow">Account only</p>
          <h3>This device is signed in, but the round is not here yet.</h3>
          <p className="hint">
            The session opens offline with its passcode. The district still has to send the worker
            profile, the clinic and the round — that happens at the morning sync.
          </p>
          <button className="btn btn--primary btn--full" onClick={onOpenSync}>
            <Icon name="sync" size={15} /> Run morning sync
          </button>
        </section>
      )}

      <section className="profile-section" aria-label={t(language, 'nav.account')}>
        <header className="section-head">
          <h2 lang={language}>{t(language, 'nav.account')}</h2>
          <span className="chip chip--neutral chip--xs">District account</span>
        </header>
        <dl className="detail-list detail-list--tight profile-list">
          <div>
            <dt>Signed in</dt>
            <dd>
              {session?.email ?? '—'}
              <span>Checked by the district at sign-in; the passcode opens it offline</span>
            </dd>
          </div>
          <div>
            <dt>Worker</dt>
            <dd>
              {worker?.name ?? 'Not loaded yet'}
              <span>{worker ? `${worker.role} · ${code}` : 'Arrives with the morning sync'}</span>
            </dd>
          </div>
          <div>
            <dt>Clinic</dt>
            <dd>
              {worker?.clinicName ?? 'Not loaded yet'}
              <span>{worker?.district ?? 'The district confirms who this device works for'}</span>
            </dd>
          </div>
          <div>
            <dt>Session</dt>
            <dd>
              {session ? clock(session.signedInAt) : '—'}
              <span>
                {session
                  ? `Opened ${relative(session.signedInAt)} on this device`
                  : 'No session on this device'}
              </span>
            </dd>
          </div>
        </dl>
      </section>

      <section className="profile-section" aria-label="Today on this device">
        <header className="section-head">
          <h2>Today on this device</h2>
          <span className={`chip chip--xs ${waiting > 0 ? 'chip--warn' : 'chip--ok'}`}>
            {waiting > 0 ? `${waiting} waiting` : counts.rejected ? `${counts.rejected} refused` : counts.drafts ? `${counts.drafts} draft visits` : 'No uploads waiting'}
          </span>
        </header>
        <div className="stat-grid">
          <div className="stat">
            <span className="stat-num">
              {counts.completed}
              <em>/{counts.total}</em>
            </span>
            <span className="stat-label">Visits recorded</span>
          </div>
          <div className="stat">
            <span className="stat-num">{counts.referralsSent}</span>
            <span className="stat-label">Referrals received</span>
          </div>
          <div className="stat">
            <span className="stat-num">{counts.opinionsPending}</span>
            <span className="stat-label">Opinions pending</span>
          </div>
          <div className="stat">
            <span className="stat-num">{waiting}</span>
            <span className="stat-label">Items waiting for signal</span>
          </div>
        </div>
      </section>

      <section className="profile-section" aria-label="The record on this device">
        <header className="section-head">
          <h2>The record</h2>
          <span className="chip chip--ok chip--xs">
            <Icon name="lock" size={11} /> AES-256
          </span>
        </header>
        <div className="card profile-rows">
          <div className="profile-row">
            <span className="profile-row-main">
              <strong>
                Protocol {protocol.version} · {protocol.rules.length} rules
              </strong>
              <span>Everything on this device is governed by this pack, including offline.</span>
            </span>
            <span className="chip chip--neutral chip--xs">{shortDate(protocol.publishedAt)}</span>
          </div>
          <PackProvenanceLine pack={protocol} />
          <div className="profile-row">
            <span className="profile-row-main">
              <strong>On this device</strong>
              <span>
                {visits.length} visit{visits.length === 1 ? '' : 's'} · {referrals.length} referral
                {referrals.length === 1 ? '' : 's'} · {escalations.length} second opinion
                {escalations.length === 1 ? '' : 's'}
              </span>
            </span>
            <span className="chip chip--neutral chip--xs">Encrypted</span>
          </div>
          <div className="profile-row">
            <span className="profile-row-main">
              <strong>Last district sync</strong>
              <span>
                {lastSyncAt
                  ? `${relative(lastSyncAt)} · ${clock(lastSyncAt)}`
                  : 'Not yet today — the queue is safe on this device'}
              </span>
            </span>
            <span className={`chip chip--xs ${signal === 'online' ? 'chip--info' : 'chip--neutral'}`}>
              {signal === 'online' ? 'Signal here' : 'Needs signal'}
            </span>
          </div>
        </div>
      </section>

      <section className="profile-section" aria-label={t(language, 'profile.appearance')}>
        <header className="section-head">
          <h2 lang={language}>{t(language, 'profile.appearance')}</h2>
        </header>
        <div className="card">
          <div className="pref-row profile-theme">
            <span className="pref-label">
              <strong>Theme</strong>
              <span>Auto follows the desk’s own light or dark setting</span>
            </span>
            <ThemeToggle />
          </div>
        </div>
      </section>

      <section className="profile-section" aria-label={t(language, 'language.title')}>
        <header className="section-head">
          <h2 lang={language}>{t(language, 'language.title')}</h2>
          <span className="chip chip--neutral chip--xs">{localeLabel(language)}</span>
        </header>
        <div className="card profile-language">
          <p className="profile-lede" lang={language}>
            {t(language, language === DEFAULT_LOCALE ? 'languages.lede' : 'language.draft')}
          </p>
          <LanguagePicker language={language} reviewed={reviewed} onChange={setLanguage} />
        </div>
      </section>

      <section className="profile-section" aria-label="This device and its passcode">
        <header className="section-head">
          <h2>This device</h2>
          <span className="chip chip--neutral chip--xs">Field passcode</span>
        </header>
        <p className="profile-lede">
          The four digits you chose on this device derive the key for its records. They are never
          stored or sent, so the passcode works with no signal — and a wrong one cannot open the
          record.
        </p>

        {pinNote && (
          <p className="auth-reset-sent" role="status">
            <Icon name="check" size={14} />
            <span>{pinNote}</span>
          </p>
        )}

        {changing ? (
          <form
            className="profile-form"
            onSubmit={(event) => {
              event.preventDefault()
              void submitPasscode()
            }}
          >
            <p className="profile-form-title">Change the field passcode</p>
            <p className="hint">
              The current passcode opens the record, then everything is re-encrypted under the new
              one. Nothing leaves this device.
            </p>
            <div className="profile-form-grid">
              <label>
                Current
                <input
                  type="password"
                  inputMode="numeric"
                  autoComplete="off"
                  maxLength={4}
                  value={currentPin}
                  onChange={(event) => setCurrentPin(digitsOnly(event.target.value))}
                />
              </label>
              <label>
                New
                <input
                  type="password"
                  inputMode="numeric"
                  autoComplete="new-password"
                  maxLength={4}
                  value={nextPin}
                  onChange={(event) => setNextPin(digitsOnly(event.target.value))}
                />
              </label>
              <label>
                Again
                <input
                  type="password"
                  inputMode="numeric"
                  autoComplete="new-password"
                  maxLength={4}
                  value={confirmPin}
                  onChange={(event) => setConfirmPin(digitsOnly(event.target.value))}
                />
              </label>
            </div>
            {pinError && (
              <p className="auth-error" role="alert">
                {pinError}
              </p>
            )}
            <div className="profile-form-actions">
              <button type="button" className="btn btn--outline" onClick={closePasscode}>
                Cancel
              </button>
              <button
                type="submit"
                className="btn btn--clay"
                disabled={pinBusy || currentPin.length !== 4 || nextPin.length !== 4 || confirmPin.length !== 4}
              >
                {pinBusy ? 'Re-encrypting…' : 'Change passcode'}
              </button>
            </div>
          </form>
        ) : (
          <div className="profile-actions">
            <button
              className="btn btn--outline"
              onClick={() => {
                setPinNote('')
                setChanging(true)
              }}
            >
              <Icon name="lock" size={15} /> Change passcode
            </button>
          </div>
        )}

        <div className="profile-actions">
          <button className="btn btn--outline" onClick={lockDevice}>
            <Icon name="lock" size={15} /> Lock now
          </button>
          <button className="btn btn--outline" onClick={() => setConfirm('signout')}>
            <Icon name="logout" size={15} /> Sign out
          </button>
          <button
            className="btn btn--danger profile-wipe"
            onClick={() => setConfirm('wipe')}
          >
            <Icon name="offline" size={15} /> Wipe this device
          </button>
        </div>

        {confirm && (
          <div
            className="profile-confirm"
            role="alertdialog"
            aria-label={confirm === 'wipe' ? 'Confirm wipe' : 'Confirm sign out'}
          >
            <strong>{confirm === 'wipe' ? 'Wipe this device?' : 'Sign out of this device?'}</strong>
            <p>
              {confirm === 'wipe'
                ? 'Deletes the encrypted records and their salt from this device, then reloads into a fresh device. What already reached the district stays at the clinic. This cannot be undone.'
                : waiting > 0
                  ? `${waiting} item${waiting === 1 ? ' is' : 's are'} still waiting for signal. They stay on this device, encrypted, and only this passcode opens them again. The district session ends now.`
                  : 'The district session ends and the key is dropped. The records stay here, encrypted, until the next sign-in and passcode.'}
            </p>
            {confirm === 'wipe' && (waiting > 0 || counts.rejected > 0 || counts.drafts > 0) && (
              <p role="alert">{waiting} queued, {counts.rejected} refused, and {counts.drafts} unfinished.
                Review the Sync screen or record the remaining work with your clinic before wiping.</p>
            )}
            <div className="profile-confirm-actions">
              <button ref={cancelRef} className="btn btn--outline" onClick={() => setConfirm(null)}>
                Cancel
              </button>
              <button
                className="btn btn--clay"
                onClick={() => {
                  if (confirm === 'wipe') void wipeDevice()
                  else {
                    signOut()
                    setConfirm(null)
                  }
                }}
              >
                {confirm === 'wipe' ? 'Wipe this device' : 'Sign out'}
              </button>
            </div>
          </div>
        )}

        <p className="hint">
          Lock keeps the session and drops the key. Sign out ends the district session. Wiping
          deletes the device’s copy — synced records are untouched at the clinic.
        </p>
      </section>

      <p className="screen-foot-note">
        <Icon name="shield" size={14} /> The district decides who this device works for and what
        round it carries. Your name, clinic and code are read back from that profile, never typed
        here.
      </p>
    </div>
  )
}
