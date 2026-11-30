import { useEffect, useRef, useState } from 'react'
import { Mark } from '../landing/Logo'
import { useApp, useCounts } from '../store'
import { evaluateProtocol } from '../lib/engine'
import { clock, relative } from '../lib/time'
import { Icon } from './Icon'
import { ThemeToggle } from './ThemeToggle'
import { TAB_GROUPS, TABS } from './TabBar'
import { t } from '../lib/i18n'
import type { Tab } from '../App'

/**
 * The desktop sidebar: the round as it stands before the first door, the
 * sections themselves, and the device footer. Signal is status here — the
 * header pill is the one control that moves it.
 */

const initials = (name: string) =>
  name
    .split(' ')
    .slice(0, 2)
    .map((part) => part[0])
    .join('')

/** The shortcut this desk uses, for the toggle's tooltip and aria hint. */
const IS_MAC = typeof navigator !== 'undefined' && /Mac|iDevice|iPad/.test(navigator.userAgent)
const SHORTCUT = IS_MAC ? '⌘B' : 'Ctrl+B'
const SHORTCUT_HINT = `${SHORTCUT} or [`

/**
 * The worker block is the account menu: who this device works for, which clinic,
 * and the three ways out. Lock keeps the session and drops the key; sign out
 * ends the district session; wipe deletes the records. The last two ask first.
 */
function WorkerMenu() {
  const { waiting, rejected, drafts } = useCounts()
  const language = useApp((state) => state.language)
  const worker = useApp((state) => state.worker)
  const session = useApp((state) => state.session)
  const signOut = useApp((state) => state.signOut)
  const lockDevice = useApp((state) => state.lockDevice)
  const wipeDevice = useApp((state) => state.wipeDevice)

  const [open, setOpen] = useState(false)
  const [confirm, setConfirm] = useState<'signout' | 'wipe' | null>(null)
  const trigger = useRef<HTMLButtonElement>(null)

  /* Until a district sync returns the profile, the account email is the identity. */
  const name = worker?.name ?? session?.email ?? 'Signed-in account'
  const role = worker?.role ?? 'District account'
  const code = worker?.id ? worker.id.toUpperCase() : '—'
  const clinic = worker?.clinicName ?? 'Not loaded yet'
  const district = worker?.district ?? '—'

  const close = () => {
    setOpen(false)
    setConfirm(null)
  }

  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      setOpen(false)
      setConfirm(null)
      trigger.current?.focus()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])

  return (
    <>
      <button
        ref={trigger}
        className="side-worker side-worker--trigger"
        onClick={() => (open ? close() : setOpen(true))}
        aria-expanded={open}
        aria-haspopup="dialog"
      >
        <span className="side-avatar">{initials(name)}</span>
        <span className="side-worker-name">
          <strong>{name}</strong>
          <span>
            {role} · {code}
          </span>
        </span>
        <Icon name="chevron" size={13} className="side-chev" />
      </button>

      {open && (
        <>
          <button className="side-menu-scrim" aria-label="Close the device menu" onClick={close} />
          <div className="side-menu" role="dialog" aria-label="Account, clinic and this device">
            {confirm ? (
              <div className="side-menu-confirm">
                <strong>{confirm === 'wipe' ? 'Wipe this device?' : 'Sign out of this device?'}</strong>
                <p>
                  {confirm === 'wipe'
                    ? 'The encrypted records and their salt are deleted. Nothing on this device can be recovered afterwards.'
                    : waiting > 0
                      ? `${waiting} item${waiting === 1 ? ' is' : 's are'} still waiting for signal. They stay on this device, encrypted, and only this passcode opens them again.`
                      : 'The district session ends and the key is dropped. The records stay here, encrypted, until the next sign-in.'}
                </p>
                {confirm === 'wipe' && (waiting > 0 || rejected > 0 || drafts > 0) && (
                  <p role="alert">{waiting} queued, {rejected} refused, and {drafts} unfinished.
                    Review Sync or record the remaining work with your clinic before wiping.</p>
                )}
                <div className="side-menu-buttons">
                  <button className="btn btn--outline" onClick={() => setConfirm(null)}>
                    Cancel
                  </button>
                  <button
                    className="btn btn--clay"
                    onClick={() => {
                      if (confirm === 'wipe') void wipeDevice()
                      else {
                        signOut()
                        close()
                      }
                    }}
                  >
                    {confirm === 'wipe' ? 'Wipe this device' : 'Sign out'}
                  </button>
                </div>
              </div>
            ) : (
              <>
                <div className="side-menu-head">
                  <span className="side-avatar">{initials(name)}</span>
                  <span className="side-worker-name">
                    <strong>{name}</strong>
                    <span>{role}</span>
                  </span>
                  <button className="icon-btn" onClick={close} aria-label="Close">
                    <Icon name="close" size={14} />
                  </button>
                </div>

                <dl className="side-menu-rows">
                  <div>
                    <dt>Account</dt>
                    <dd>{code}</dd>
                  </div>
                  {session && (
                    <div>
                      <dt>Signed in</dt>
                      <dd>{clock(session.signedInAt)}</dd>
                    </div>
                  )}
                  <div>
                    <dt>Clinic</dt>
                    <dd>{clinic}</dd>
                  </div>
                  <div>
                    <dt>District</dt>
                    <dd>{district}</dd>
                  </div>
                </dl>

                <div className="side-menu-actions">
                  <button
                    className="side-menu-action"
                    onClick={() => {
                      lockDevice()
                      close()
                    }}
                  >
                    <Icon name="lock" size={15} /> Lock now
                  </button>
                  <button
                    className="side-menu-action side-menu-action--danger"
                    onClick={() => setConfirm('wipe')}
                  >
                    <Icon name="offline" size={15} /> Wipe this device
                  </button>
                  <button
                    className="side-menu-action side-menu-action--danger"
                    onClick={() => setConfirm('signout')}
                  >
                    <Icon name="logout" size={15} /> <span lang={language}>{t(language, 'common.signOut')}</span>
                  </button>
                </div>
              </>
            )}
          </div>
        </>
      )}
    </>
  )
}

export function Sidebar({
  tab,
  onChange,
  rail,
  onToggleRail,
}: {
  tab: Tab
  onChange: (tab: Tab) => void
  rail: boolean
  onToggleRail: () => void
}) {
  const language = useApp((state) => state.language)
  const signal = useApp((state) => state.signal)
  const lastSyncAt = useApp((state) => state.lastSyncAt)
  const visits = useApp((state) => state.visits)
  const households = useApp((state) => state.households)
  const schedule = useApp((state) => state.schedule)
  const protocol = useApp((state) => state.protocol)
  const pendingPack = useApp((state) => state.pendingPack)
  const counts = useCounts()

  const progress = counts.total === 0 ? 0 : Math.round((counts.completed / counts.total) * 100)
  const remaining = Math.max(counts.total - counts.completed, 0)

  const householdsById = new Map(households.map((household) => [household.id, household]))
  const timeById = new Map(schedule.map((entry) => [entry.id, entry.time]))
  const rows = visits.flatMap((visit) => {
    if (!timeById.has(visit.id)) return []
    const household = householdsById.get(visit.householdId)
    return household ? [{ visit, household }] : []
  })

  const villages = new Set(rows.map((row) => row.household.village))
  const next = rows
    .filter((row) => !row.visit.completedAt)
    .sort((a, b) =>
      (timeById.get(a.visit.id) ?? '99:99').localeCompare(timeById.get(b.visit.id) ?? '99:99'),
    )[0]

  /**
   * A home is flagged when the pack's own rules call for a referral. An open
   * visit evaluates live, exactly as the visit sheet does, so the count moves
   * while the worker is still answering rather than only after it is recorded.
   */
  const flagged = rows.filter(({ visit }) => {
    const guidance = visit.completedAt
      ? visit.guidance
      : evaluateProtocol(protocol, visit.reason, visit.answers)
    return guidance.some((item) => item.referral)
  }).length

  const badge: Partial<Record<Tab, number>> = {
    today: remaining,
    referrals: counts.referralsQueued + counts.opinionsPending,
    sync: counts.waiting,
  }

  return (
    <aside className="side">
      <div className="side-brand">
        <Mark size={34} />
        <span className="side-word">
          Munda<span>.</span>
        </span>
      </div>

      {/* One control for the whole sidebar: icons only, or names too. */}
      <button
        type="button"
        className="side-collapse"
        onClick={onToggleRail}
        aria-controls="side-nav"
        aria-expanded={!rail}
        aria-keyshortcuts={IS_MAC ? 'Meta+B [' : 'Control+B ['}
        aria-label={`${rail ? 'Expand' : 'Collapse'} the sidebar (${SHORTCUT_HINT})`}
        title={`${rail ? 'Expand' : 'Collapse'} the sidebar (${SHORTCUT_HINT})`}
      >
        <Icon name="chevron" size={15} />
      </button>

      <button
        className="side-round side-round--link"
        onClick={() => onChange('today')}
        aria-label={`Today's round, ${counts.completed} of ${counts.total} recorded, ${villages.size} villages. Open the list.`}
      >
        <span className="side-round-head">
          <span lang={language}>{t(language, 'nav.round')}</span>
          <strong>
            {counts.completed}/{counts.total}
          </strong>
        </span>
        <span className="side-bar" role="presentation">
          <span style={{ width: `${progress}%` }} />
        </span>
        <span className="side-round-line">
          {counts.total === 0
            ? 'No round on this device'
            : remaining === 0
              ? 'Every home recorded'
              : `${remaining} home${remaining === 1 ? '' : 's'} still to visit`}
        </span>
        <span className="side-round-meta">
          {counts.total === 0 ? (
            'Run a morning sync'
          ) : (
            <>
              {villages.size} village{villages.size === 1 ? '' : 's'}
              <span className="dot-sep">·</span>
              {next
                ? `next ${timeById.get(next.visit.id) ?? ''} ${next.household.label}`
                : 'round closed'}
            </>
          )}
        </span>
        {flagged > 0 && (
          <span className="side-round-flag">
            <Icon name="refer" size={11} /> {flagged} flagged
          </span>
        )}
      </button>

      <nav className="side-nav" id="side-nav" lang={language} aria-label={t(language, 'nav.sections')}>
        {TAB_GROUPS.map((group) => (
          <div className="side-group" key={group.label}>
            <p className="side-group-label">{t(language, group.label)}</p>
            {group.ids.map((id) => {
              const entry = TABS.find((row) => row.id === id)
              if (!entry) return null
              const count = badge[id] ?? 0
              const soft = id === 'today' || id === 'referrals'
              const updateReady = id === 'sync' && Boolean(pendingPack)
              return (
                <button
                  key={id}
                  className={`side-link${tab === id ? ' side-link--on' : ''}`}
                  onClick={() => onChange(id)}
                  aria-current={tab === id ? 'page' : undefined}
                  aria-label={t(language, entry.label)}
                  title={updateReady ? `Protocol ${pendingPack?.version} ready` : undefined}
                >
                  <span className="side-link-icon">
                    <Icon name={entry.icon} size={18} />
                  </span>
                  <span className="side-link-label">{t(language, entry.label)}</span>
                  {(count > 0 || updateReady) && (
                    <span className="side-link-tail">
                      {count > 0 && (
                        <span className={`side-badge${soft ? ' side-badge--soft' : ''}`}>
                          <span aria-hidden="true">{count}</span>
                          <span className="sr-only" lang="en">
                            {id === 'today'
                              ? `${count} still to visit`
                              : id === 'referrals'
                                ? `${count} open in the clinic queue`
                                : `${count} waiting to send`}
                          </span>
                        </span>
                      )}
                      {updateReady && <span className="side-dot" aria-hidden="true" />}
                    </span>
                  )}
                </button>
              )
            })}
          </div>
        ))}
      </nav>

      <div className="side-foot">
        <div
          className={`side-signal side-signal--${signal} side-signal--static`}
          title="Signal is switched from the pill in the header"
        >
          <span className="signal-dot" />
          <span lang={language}>{t(language, signal === 'online' ? 'common.connected' : 'common.offline')}</span>
          <Icon name={signal === 'online' ? 'signal' : 'offline'} size={14} />
        </div>

        <p className="side-sync">
          Last sync · {lastSyncAt ? relative(lastSyncAt) : 'not yet today'}
        </p>

        <div className="side-tools">
          <ThemeToggle compact />
        </div>

        <WorkerMenu />
      </div>
    </aside>
  )
}
