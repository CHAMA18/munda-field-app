import { useEffect, useState } from 'react'
import { useApp, useCounts } from '../store'
import { REASON_LABEL } from '../data/labels'
import { clock, relative } from '../lib/time'
import { useOfflineReadiness } from './OfflineReadiness'
import { Icon } from './Icon'
import { AssistantChat } from './AssistantChat'

function greeting() {
  const hour = new Date().getHours()
  if (hour < 12) return 'Good morning'
  if (hour < 17) return 'Good afternoon'
  return 'Good evening'
}

export function DashboardScreen({
  onOpenVisit,
  onOpenSync,
  onOpenToday,
}: {
  onOpenVisit: (id: string) => void
  onOpenSync: () => void
  onOpenToday: () => void
}) {
  const worker = useApp((state) => state.worker)
  const session = useApp((state) => state.session)
  const assistantUid = useApp((state) => state.vaultOwner?.uid ?? null)
  const visits = useApp((state) => state.visits)
  const households = useApp((state) => state.households)
  const schedule = useApp((state) => state.schedule)
  const referrals = useApp((state) => state.referrals)
  const escalations = useApp((state) => state.escalations)
  const protocol = useApp((state) => state.protocol)
  const pendingPack = useApp((state) => state.pendingPack)
  const lastSyncAt = useApp((state) => state.lastSyncAt)
  const scheduleSyncedAt = useApp((state) => state.scheduleSyncedAt)
  const signOut = useApp((state) => state.signOut)
  const offline = useOfflineReadiness()
  const counts = useCounts()

  // The ring sweeps on arrival instead of appearing already full.
  const [drawn, setDrawn] = useState(false)
  useEffect(() => {
    const frame = window.requestAnimationFrame(() => setDrawn(true))
    return () => window.cancelAnimationFrame(frame)
  }, [])

  const householdsById = new Map(households.map((household) => [household.id, household]))
  const timeById = new Map(schedule.map((entry) => [entry.id, entry.time]))
  const rows = visits.flatMap((visit) => {
    if (!timeById.has(visit.id)) return []
    const household = householdsById.get(visit.householdId)
    return household ? [{ visit, household }] : []
  })

  const byTime = (a: { visit: { id: string } }, b: { visit: { id: string } }) =>
    (timeById.get(a.visit.id) ?? '99:99').localeCompare(timeById.get(b.visit.id) ?? '99:99')

  const ordered = [...rows].sort(byTime)
  const remaining = ordered.filter((row) => !row.visit.completedAt)
  const next = remaining[0]
  const villages = new Set(rows.map((row) => row.household.village))
  const furthest = rows.length ? Math.max(...rows.map((row) => row.household.distanceKm)) : 0
  const lastTime = ordered.length ? timeById.get(ordered[ordered.length - 1].visit.id) : undefined
  const progress = counts.total === 0 ? 0 : Math.round((counts.completed / counts.total) * 100)
  const circumference = 2 * Math.PI * 35

  const queuedReferrals = referrals.filter((referral) => referral.status !== 'received')
  const receivedReferrals = referrals.filter((referral) => referral.status === 'received')
  const pendingOpinions = escalations.filter((escalation) => escalation.status !== 'answered')

  const queue = [
    ...queuedReferrals.map((referral) => ({
      key: `ref-${referral.id}`,
      label: referral.householdLabel,
      kind: 'Referral',
      detail: referral.dangerSign,
      icon: 'refer' as const,
      at: referral.createdAt,
      tone: 'warn' as const,
      status: referral.status === 'sending' ? 'Sending' : 'Queued',
    })),
    ...pendingOpinions.map((escalation) => ({
      key: `esc-${escalation.id}`,
      label: householdsById.get(escalation.householdId)?.label ?? 'Household',
      kind: 'Second opinion',
      detail: `${escalation.flags.length} danger sign${escalation.flags.length === 1 ? '' : 's'} flagged`,
      icon: 'cloud' as const,
      at: escalation.createdAt,
      tone: 'info' as const,
      status: escalation.status === 'received' ? 'With the clinic' : escalation.status === 'sending' ? 'Sending' : escalation.status === 'rejected' ? 'Refused' : 'Queued',
    })),
  ].sort((a, b) => b.at.localeCompare(a.at))

  return (
    <div className="screen-body db">
      <header className="db-head">
        <p className="eyebrow">
          Today's round <span className="eyebrow-sep">·</span> {counts.total} visits
        </p>
        <h2 className="db-greet">
          {greeting()}
          {worker ? `, ${worker.name.split(' ')[0]}` : ''}.
        </h2>
        <p className="db-sub">
          <span>
            {rows.length} households <span className="dot-sep">·</span> {villages.size} villages
          </span>
          <span>
            furthest {furthest.toFixed(1)} km
            {lastTime && (
              <>
                <span className="dot-sep">·</span> last at {lastTime}
              </>
            )}
          </span>
        </p>
      </header>

      <section className="db-hero" aria-label="Today's round">
        <div className="db-hero-head">
          <div className="db-ring">
            <svg
              viewBox="0 0 84 84"
              role="img"
              aria-label={`${counts.completed} of ${counts.total} households visited`}
            >
              <circle className="db-ring-track" cx="42" cy="42" r="35" />
              <circle
                className="db-ring-fill"
                cx="42"
                cy="42"
                r="35"
                strokeDasharray={circumference}
                strokeDashoffset={drawn ? circumference * (1 - progress / 100) : circumference}
              />
            </svg>
            <span className="db-ring-label" aria-hidden="true">
              <strong>{counts.completed}</strong>
              <em>/{counts.total}</em>
            </span>
          </div>

          <div className="db-hero-copy">
            <p className="db-kicker">
              {counts.completed === 0 ? 'Before the first door' : `${progress}% of the round`}
            </p>
            <h3>
              {counts.total === 0
                ? 'No round on this device yet.'
                : remaining.length === 0
                  ? 'Every home is recorded.'
                  : `${remaining.length} home${remaining.length === 1 ? '' : 's'} still to visit`}
            </h3>
            <p className="db-hero-note">
              {counts.completed} of {counts.total} recorded
              <span className="dot-sep">·</span>
              {counts.waiting === 0
                ? 'nothing waiting to send'
                : `${counts.waiting} waiting for signal`}
            </p>
          </div>
        </div>

        {next ? (
          <button className="db-next" onClick={() => onOpenVisit(next.visit.id)}>
            <span className="db-next-time">
              <strong>{timeById.get(next.visit.id) ?? 'Today'}</strong>
              <span>{REASON_LABEL[next.visit.reason]}</span>
            </span>
            <span className="db-next-main">
              <strong>{next.household.label}</strong>
              <span>
                {next.household.childAge ?? next.household.summary.split('·')[0]} · H-
                {next.household.houseNo.replace('H-', '')} · {next.household.distanceKm} km
              </span>
            </span>
            <span className="db-next-go">
              Start <Icon name="refer" size={14} />
            </span>
            <span className="db-next-place">
              <Icon name="pin" size={12} /> {next.household.landmark}
            </span>
          </button>
        ) : (
          <div className="db-done">
            <Icon name={counts.total === 0 ? 'sync' : 'check'} size={16} />
            <span>
              {counts.total === 0 ? (
                <>
                  <strong>Nothing assigned yet.</strong> Run a morning sync to pull the round the
                  district has for this worker, or log a visit you made today from the Today tab.
                </>
              ) : (
                <>
                  <strong>Round closed.</strong>{' '}
                  {counts.waiting === 0
                    ? 'All records reached the district.'
                    : `${counts.waiting} item${counts.waiting === 1 ? '' : 's'} waiting to send.`}
                </>
              )}
            </span>
          </div>
        )}
      </section>

      <AssistantChat key={assistantUid} surface="field" uid={assistantUid} onOpenFallback={onOpenSync} />

      <section className="db-round" aria-label="The whole round">
        <header className="db-round-head">
          <p className="eyebrow">The round · {counts.total} visits</p>
          <button className="db-link" onClick={onOpenToday}>
            Open the list <Icon name="chevron" size={13} />
          </button>
        </header>
        <div className="db-track">
          {ordered.map(({ visit, household }) => {
            const done = Boolean(visit.completedAt)
            const isNext = visit.id === next?.visit.id
            const referral = referrals.find((row) => row.visitId === visit.id)
            const flagged = !done && visit.guidance.some((item) => item.referral)
            const tag = done
              ? referral?.status === 'received'
                ? 'Received'
                : 'Recorded'
              : isNext
                ? 'Next'
                : flagged
                  ? 'Refer'
                  : REASON_LABEL[visit.reason]

            return (
              <button
                key={visit.id}
                className={`db-stop${done ? ' db-stop--done' : ''}${isNext ? ' db-stop--next' : ''}${
                  flagged ? ' db-stop--flag' : ''
                }`}
                onClick={() => onOpenVisit(visit.id)}
                aria-label={`${timeById.get(visit.id) ?? ''} ${household.label} — ${tag}`}
              >
                <span className="db-stop-time">{timeById.get(visit.id) ?? 'Today'}</span>
                <span className="db-stop-bar">
                  <span className="db-stop-dot" />
                </span>
                <span className="db-stop-name">{household.child ?? household.label}</span>
                <span className="db-stop-tag">{tag}</span>
              </button>
            )
          })}
        </div>
      </section>

      <section className="db-stats" aria-label="Round at a glance">
        <div className={`db-stat${counts.referralsQueued > 0 ? ' db-stat--alert' : ''}`}>
          <span className="db-stat-label">Referrals queued</span>
          <span className="db-stat-num">{counts.referralsQueued}</span>
          <span className="db-stat-sub">
            {counts.referralsQueued === 0 ? 'None open' : 'Sends at the next signal'}
          </span>
        </div>
        <div className="db-stat">
          <span className="db-stat-label">Received at the clinic</span>
          <span className="db-stat-num">{receivedReferrals.length}</span>
          <span className="db-stat-sub">
            {receivedReferrals.length === 0 ? 'Nothing sent today' : 'With an acknowledgement'}
          </span>
        </div>
        <div className="db-stat">
          <span className="db-stat-label">Second opinions open</span>
          <span className="db-stat-num">{pendingOpinions.length}</span>
          <span className="db-stat-sub">
            {pendingOpinions.length === 0 ? 'No cases waiting' : 'De-identified summaries'}
          </span>
        </div>
        <div className="db-stat db-stat--version">
          <span className="db-stat-label">Protocol on this device</span>
          <span className="db-stat-num">{protocol.version}</span>
          <span className="db-stat-sub">
            {pendingPack ? (
              <em className="db-stat-flag">{pendingPack.version} ready in Sync</em>
            ) : (
              `${protocol.rules.length} rules offline`
            )}
          </span>
        </div>
      </section>

      <section className="card db-queue">
        <div className="card-head">
          <p className="eyebrow">Waiting for the signal</p>
          <span className={`chip${counts.waiting > 0 ? ' chip--warn' : ' chip--ok'}`}>
            {counts.waiting > 0
              ? `${counts.waiting} item${counts.waiting === 1 ? '' : 's'}`
              : 'Queue clear'}
          </span>
        </div>

        {queue.length === 0 ? (
          <div className="db-clear">
            <span className="db-clear-icon">
              <Icon name="check" size={14} />
            </span>
            <div>
              <strong>Nothing is waiting.</strong>
              <p>
                Everything recorded today is already on the district server, with a receipt for each
                referral.
              </p>
            </div>
          </div>
        ) : (
          <ul className="db-queue-list">
            {queue.slice(0, 3).map((item) => (
              <li key={item.key}>
                <span className={`db-queue-icon db-queue-icon--${item.tone}`}>
                  <Icon name={item.icon} size={14} />
                </span>
                <span className="db-queue-main">
                  <strong>{item.label}</strong>
                  <span>
                    {item.kind} · {item.detail} · {relative(item.at)}
                  </span>
                </span>
                <span className={`chip chip--xs chip--${item.tone}`}>{item.status}</span>
              </li>
            ))}
          </ul>
        )}

        {queue.length > 3 && (
          <p className="db-queue-more">+{queue.length - 3} more in the Sync tab</p>
        )}

        <button className="btn btn--outline btn--full" onClick={onOpenSync}>
          <Icon name="sync" size={16} />
          {counts.waiting === 0 ? 'Open sync' : 'Review the outbox'}
        </button>
      </section>

      <section className="card db-device">
        <div className="card-head">
          <p className="eyebrow">On this device</p>
          <span className={`chip chip--${offline.ready ? 'ok' : 'warn'}`}>{offline.label}</span>
        </div>
        <dl className="db-rows">
          <div>
            <dt>Last sync</dt>
            <dd>{lastSyncAt ? `${relative(lastSyncAt)} · ${clock(lastSyncAt)}` : 'Not yet today'}</dd>
          </div>
          <div>
            <dt>List downloaded</dt>
            <dd>{relative(scheduleSyncedAt)}</dd>
          </div>
          <div>
            <dt>Protocol</dt>
            <dd>
              {protocol.version}
              {pendingPack && <span className="db-row-flag">{pendingPack.version} ready</span>}
            </dd>
          </div>
        </dl>
        <p className="db-device-note">
          <Icon name="shield" size={13} /> Records stay here until you reach signal. The pack keeps
          working after you leave it.
        </p>
      </section>

      <section className="db-session">
        <div className="db-session-id">
          <span className="avatar">
            {(worker?.name ?? session?.email ?? '?')
              .split(' ')
              .slice(0, 2)
              .map((part) => part[0])
              .join('')}
          </span>
          <span className="db-session-name">
            <strong>{worker?.name ?? session?.email ?? 'Signed-in account'}</strong>
            <span>
              {worker ? `${worker.role} · ${worker.id}` : 'District profile not loaded'}
              {session && <> · since {clock(session.signedInAt)}</>}
            </span>
          </span>
        </div>
        <button className="linkish" onClick={signOut}>
          <Icon name="logout" size={13} /> Sign out
        </button>
      </section>

      <p className="screen-foot-note">
        <Icon name="shield" size={14} /> Guidance supports a trained health worker's judgment. It
        is not a diagnosis.
      </p>
    </div>
  )
}
