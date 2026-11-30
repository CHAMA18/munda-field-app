import { useApp, useCounts } from '../store'
import { REASON_LABEL } from '../data/labels'
import { clock, relative, shortDate } from '../lib/time'
import { escalationPending, retryNote, SYNC_BATCH_SIZE, visitInProgress } from '../lib/sync'
import { Icon } from './Icon'

export function SyncScreen({ onOpenVisit }: { onOpenVisit: (id: string) => void }) {
  const signal = useApp((state) => state.signal)
  const syncing = useApp((state) => state.syncing)
  const syncNow = useApp((state) => state.syncNow)
  const visits = useApp((state) => state.visits)
  const schedule = useApp((state) => state.schedule)
  const households = useApp((state) => state.households)
  const referrals = useApp((state) => state.referrals)
  const escalations = useApp((state) => state.escalations)
  const lastSyncAt = useApp((state) => state.lastSyncAt)
  const clockSkewMs = useApp((state) => state.clockSkewMs)
  const protocol = useApp((state) => state.protocol)
  const pendingPack = useApp((state) => state.pendingPack)
  const applyPendingPack = useApp((state) => state.applyPendingPack)
  const log = useApp((state) => state.log)
  const counts = useCounts()
  const skewMinutes = clockSkewMs === null ? null : Math.round(clockSkewMs / 60_000)

  const syncedVisits = visits.filter((visit) => visit.completedAt && visit.syncedAt).length
  const sentReferrals = referrals.filter((referral) => referral.status === 'received').length
  const waitingOpinions = escalations.filter(
    (escalation) => escalation.status === 'received',
  ).length

  const waitingVisits = visits.filter(
    (visit) => visit.completedAt && !visit.syncedAt && !visit.syncRejectedAt,
  )
  const waitingReferrals = referrals.filter(
    (referral) => referral.status !== 'received' && referral.status !== 'rejected',
  )
  const waitingEscalations = escalations.filter(escalationPending)
  const refusedReferrals = referrals.filter((referral) => referral.status === 'rejected')
  const refusedEscalations = escalations.filter((escalation) => escalation.status === 'rejected')
  const refusedVisits = visits.filter((visit) => visit.syncRejectedAt)
  const assigned = new Set(schedule.map((item) => item.id))
  const previousDrafts = visits.filter((visit) => !assigned.has(visit.id) && visitInProgress(visit))
  const refusedCount = refusedReferrals.length + refusedEscalations.length + refusedVisits.length

  const newRules = pendingPack
    ? pendingPack.rules.filter((rule) => !protocol.rules.some((old) => old.id === rule.id))
    : []
  const revisedRules = pendingPack
    ? pendingPack.rules.filter((rule) => {
        const old = protocol.rules.find((row) => row.id === rule.id)
        return Boolean(old) && JSON.stringify(old?.steps) !== JSON.stringify(rule.steps)
      })
    : []

  const sentence = `${syncedVisits} visit${syncedVisits === 1 ? '' : 's'} synced, ${sentReferrals} referral${
    sentReferrals === 1 ? '' : 's'
  } sent, ${waitingOpinions} second opinion${waitingOpinions === 1 ? '' : 's'} pending`

  const householdLabel = (id: string) =>
    households.find((household) => household.id === id)?.label ?? id

  return (
    <div className="screen-body">
      <section className="signal-card">
        <div className={`conn-note conn-note--${signal}`} role="status" aria-live="polite">
          <Icon name={signal === 'online' ? 'signal' : 'offline'} size={16} />
          <span>
            {signal === 'online'
              ? 'This device has a connection. Queued records can go now.'
              : 'No connection. Everything stays saved on this device until one returns.'}
          </span>
        </div>
      </section>

      <section className={`sync-hero sync-hero--${signal}`}>
        <p className="eyebrow">Upload queue</p>
        <h2>
          {counts.waiting > 0
            ? `${counts.waiting} item${counts.waiting === 1 ? '' : 's'} waiting to send`
            : refusedCount > 0 ? 'District review needed' : 'No uploads waiting'}
        </h2>
        <p className="sync-sentence">{sentence}</p>
        <button
          className="btn btn--primary btn--full"
          onClick={() => void syncNow()}
          disabled={syncing || signal === 'offline'}
        >
          <Icon name="sync" size={16} />
          {syncing ? 'Sending…' : signal === 'offline' ? 'Waiting for signal' : 'Sync now'}
        </button>
        <p className="hint">
          Last sync {lastSyncAt ? `${relative(lastSyncAt)} at ${clock(lastSyncAt)}` : 'not yet'}
        </p>
        {skewMinutes !== null && Math.abs(skewMinutes) >= 5 && (
          <p className="sync-skew" role="status">
            This device's clock is {Math.abs(skewMinutes)} minute
            {Math.abs(skewMinutes) === 1 ? '' : 's'} {skewMinutes < 0 ? 'ahead of' : 'behind'} the
            district. Timestamps are sent from the device, so have it corrected before the next
            round.
          </p>
        )}
        <p className="hint">
          Sent in batches of {SYNC_BATCH_SIZE}. Every item keeps its own receipt, so a signal that
          drops mid-batch resumes where it stopped instead of re-sending the day.
        </p>
      </section>

      <div className="stat-grid">
        <div className="stat">
          <span className="stat-num">
            {counts.completed}
            <em>/{counts.total}</em>
          </span>
          <span className="stat-label">Visits recorded</span>
        </div>
        <div className="stat">
          <span className="stat-num">{counts.unsyncedVisits}</span>
          <span className="stat-label">Waiting to upload</span>
        </div>
        <div className="stat">
          <span className="stat-num">{counts.referralsSent}</span>
          <span className="stat-label">Referrals received</span>
        </div>
        <div className="stat">
          <span className="stat-num">{waitingOpinions}</span>
          <span className="stat-label">Opinions pending</span>
        </div>
      </div>

      {previousDrafts.length > 0 && (
        <section className="card">
          <h2>Unfinished visits from previous rounds</h2>
          <p>These drafts stayed on this device when the round changed.</p>
          <ul>
            {previousDrafts.map((visit) => <li key={visit.id}>
              <button type="button" className="btn btn--outline" onClick={() => onOpenVisit(visit.id)}>
                {householdLabel(visit.householdId)} · {REASON_LABEL[visit.reason]}
              </button>
            </li>)}
          </ul>
        </section>
      )}

      {pendingPack && (
        <section className="card update-card">
          <div className="card-head">
            <p className="eyebrow">Protocol update</p>
            <span className="chip chip--info">{pendingPack.version}</span>
          </div>
          <h3>New guidance from the district</h3>
          <p className="hint">
            Published {shortDate(pendingPack.publishedAt)} · {newRules.length} new rule
            {newRules.length === 1 ? '' : 's'}, {revisedRules.length} revised. No app update needed.
          </p>
          <ul className="update-list">
            {newRules.map((rule) => (
              <li key={rule.id}>
                <Icon name="plus" size={13} />
                {rule.title}
              </li>
            ))}
            {revisedRules.map((rule) => (
              <li key={rule.id}>
                <Icon name="sync" size={13} />
                Revised: {rule.title}
              </li>
            ))}
          </ul>
          <button className="btn btn--primary btn--full" onClick={applyPendingPack}>
            Download and use {pendingPack.version}
          </button>
          <p className="hint">
            The pack is stored on the device, so it keeps working after you leave signal.
          </p>
        </section>
      )}

      <section className="outbox">
        <header className="section-head">
          <h2>Outbox</h2>
          <span className="chip chip--neutral chip--xs">{counts.waiting} waiting</span>
        </header>

        {counts.waiting === 0 && (
          <p className="empty">
            Nothing waiting. Visits, referrals and second opinions all reached the district.
          </p>
        )}

        {waitingReferrals.map((referral) => (
          <article className="outbox-item outbox-item--referral" key={referral.id}>
            <span className="outbox-icon">
              <Icon name="refer" size={16} />
            </span>
            <div>
              <div className="outbox-top">
                <strong>{referral.dangerSign}</strong>
                <span
                  className={`chip chip--xs chip--${
                    referral.status === 'sending'
                      ? 'info'
                      : referral.status === 'failed'
                        ? 'danger'
                        : 'warn'
                  }`}
                >
                  {referral.status === 'sending'
                    ? 'Sending'
                    : referral.status === 'failed'
                      ? 'Retrying'
                      : 'Queued'}
                </span>
              </div>
              <p>
                {referral.householdLabel} · {referral.village} · {referral.distanceKm} km
              </p>
              <p className="outbox-foot">
                <Icon name="clock" size={12} /> Queued {clock(referral.createdAt)} ·{' '}
                {referral.urgency === 'immediate' ? 'must go now' : 'same day'}
              </p>
              {retryNote(referral.retry) && (
                <p className="outbox-foot outbox-retry">{retryNote(referral.retry)}</p>
              )}
            </div>
          </article>
        ))}

        {waitingEscalations.map((escalation) => (
          <article className="outbox-item outbox-item--opinion" key={escalation.id}>
            <span className="outbox-icon">
              <Icon name="cloud" size={16} />
            </span>
            <div>
              <div className="outbox-top">
                <strong>Second opinion · {householdLabel(escalation.householdId)}</strong>
                <span
                  className={`chip chip--xs chip--${
                    escalation.status === 'sending'
                      ? 'info'
                      : escalation.status === 'failed'
                        ? 'danger'
                        : 'warn'
                  }`}
                >
                  {escalation.status === 'sending'
                    ? 'Sending'
                    : escalation.status === 'failed'
                      ? 'Retrying'
                      : 'Queued'}
                </span>
              </div>
              <p className="outbox-summary">{escalation.summary}</p>
              <p className="outbox-foot">
                <Icon name="clock" size={12} /> Queued {clock(escalation.createdAt)} ·{' '}
                {escalation.flags.length} danger sign(s) flagged
              </p>
              {retryNote(escalation.retry) && (
                <p className="outbox-foot outbox-retry">{retryNote(escalation.retry)}</p>
              )}
            </div>
          </article>
        ))}

        {waitingVisits.length > 0 && (
          <article className="outbox-item outbox-item--visits">
            <span className="outbox-icon">
              <Icon name="book" size={16} />
            </span>
            <div>
              <div className="outbox-top">
                <strong>
                  {waitingVisits.length} visit record{waitingVisits.length === 1 ? '' : 's'}
                </strong>
                <span className="chip chip--xs chip--warn">Queued</span>
              </div>
              <ul className="outbox-visits">
                {waitingVisits.map((visit) => (
                  <li key={visit.id}>
                    <span>
                      {householdLabel(visit.householdId)}
                      {visit.walkIn && <span className="chip chip--info chip--xs">Walk-in</span>}
                    </span>
                    <em>
                      {REASON_LABEL[visit.reason]} · {clock(visit.completedAt)}
                      {visit.walkIn ? ' · not on the round' : ''}
                      {visit.retry && visit.retry.attempts > 1
                        ? ` · attempt ${visit.retry.attempts}`
                        : ''}
                    </em>
                  </li>
                ))}
              </ul>
            </div>
          </article>
        )}

        {refusedCount > 0 && (
          <article className="outbox-item outbox-item--refused">
            <span className="outbox-icon">
              <Icon name="offline" size={16} />
            </span>
            <div>
              <div className="outbox-top">
                <strong>
                  {refusedCount} record{refusedCount === 1 ? '' : 's'} refused by the district
                </strong>
                <span className="chip chip--xs chip--danger">Not accepted</span>
              </div>
              <ul className="outbox-visits">
                {refusedReferrals.map((referral) => (
                  <li key={referral.id}>
                    <span>{referral.dangerSign}</span>
                    <em>{referral.retry?.lastError ?? 'Refused'}</em>
                  </li>
                ))}
                {refusedEscalations.map((escalation) => (
                  <li key={escalation.id}>
                    <span>Second opinion · {householdLabel(escalation.householdId)}</span>
                    <em>{escalation.retry?.lastError ?? 'Refused'}</em>
                  </li>
                ))}
                {refusedVisits.map((visit) => (
                  <li key={visit.id}>
                    <span>{householdLabel(visit.householdId)}</span>
                    <em>{visit.syncError ?? 'Refused'}</em>
                  </li>
                ))}
              </ul>
              <p className="outbox-foot">
                These stay on the device and are not retried on their own. Check the record before
                asking the district again.
              </p>
            </div>
          </article>
        )}

        {sentReferrals > 0 && (
          <article className="outbox-item outbox-item--sent">
            <span className="outbox-icon">
              <Icon name="check" size={16} />
            </span>
            <div>
              <div className="outbox-top">
                <strong>{sentReferrals} referral{sentReferrals === 1 ? '' : 's'} received</strong>
                <span className="chip chip--xs chip--ok">Delivered</span>
              </div>
              <p>
                {referrals
                  .filter((referral) => referral.status === 'received')
                  .map((referral) => referral.dangerSign)
                  .join(' · ')}
              </p>
            </div>
          </article>
        )}
      </section>

      <section className="activity">
        <header className="section-head">
          <h2>Activity</h2>
        </header>
        {log.length === 0 ? (
          <p className="empty">
            Sync events appear here: what was sent, what came back, and when.
          </p>
        ) : (
          <ol className="log">
            {log.map((entry) => (
              <li key={entry.id} className={`log-item log-item--${entry.tone}`}>
                <span className="log-time">{clock(entry.at)}</span>
                <span className="log-text">{entry.text}</span>
              </li>
            ))}
          </ol>
        )}
      </section>
    </div>
  )
}
