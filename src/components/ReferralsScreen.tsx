import { useApp, useCounts } from '../store'
import { REFERRAL_OUTCOMES } from '../lib/clinic'
import { clock, relative } from '../lib/time'
import { Icon } from './Icon'

const REFERRAL_OUTCOME_LABEL = Object.fromEntries(
  REFERRAL_OUTCOMES.map((row) => [row.code, row.label]),
) as Record<string, string>

const REFERRAL_CHIP = {
  queued: 'warn',
  sending: 'info',
  received: 'ok',
  failed: 'danger',
  rejected: 'danger',
} as const

const REFERRAL_LABEL = {
  queued: 'Queued',
  sending: 'Sending',
  received: 'Delivered',
  failed: 'Retrying',
  rejected: 'Refused',
} as const

const OPINION_CHIP = {
  queued: 'warn',
  sending: 'info',
  received: 'info',
  answered: 'ok',
  failed: 'danger',
  rejected: 'danger',
} as const

const OPINION_LABEL = {
  queued: 'Queued',
  sending: 'Sending',
  received: 'Awaiting reviewer',
  answered: 'Answered',
  failed: 'Retrying',
  rejected: 'Refused',
} as const

/**
 * Everything that leaves the device for the clinic: the referrals with their
 * location and trigger, and the second opinions with the clinic's reply. The
 * queue itself is sent from Sync; this is the record of what is in it.
 */
export function ReferralsScreen({ onOpenSync }: { onOpenSync: () => void }) {
  const referrals = useApp((state) => state.referrals)
  const escalations = useApp((state) => state.escalations)
  const households = useApp((state) => state.households)
  const counts = useCounts()

  const householdLabel = (id: string) =>
    households.find((household) => household.id === id)?.label ?? id

  const open = counts.referralsQueued + counts.opinionsPending

  return (
    <div className="screen-body">
      <header className="db-head">
        <p className="eyebrow">
          Clinic queue <span className="eyebrow-sep">·</span> referrals &amp; second opinions
        </p>
        <h2 className="db-greet">
          {open === 0 ? 'Nothing is waiting on a signal.' : `${open} waiting for the signal.`}
        </h2>
        <p className="db-sub">
          <span>
            {counts.referralsQueued} open <span className="dot-sep">·</span> {counts.referralsSent}{' '}
            received
          </span>
          <span>{counts.opinionsPending} second opinion{counts.opinionsPending === 1 ? '' : 's'} open</span>
        </p>
      </header>

      <section className="outbox">
        <header className="section-head">
          <h2>Referrals</h2>
          <span className="chip chip--neutral chip--xs">{referrals.length} today</span>
        </header>

        {referrals.length === 0 ? (
          <p className="empty">
            A danger sign in a visit queues a referral here with its landmark, distance and the rule
            that fired. It travels at the next signal.
          </p>
        ) : (
          referrals.map((referral) => (
            <article className="outbox-item outbox-item--referral" key={referral.id}>
              <span className="outbox-icon">
                <Icon name="refer" size={16} />
              </span>
              <div>
                <div className="outbox-top">
                  <strong>{referral.dangerSign}</strong>
                  <span className={`chip chip--xs chip--${REFERRAL_CHIP[referral.status]}`}>
                    {REFERRAL_LABEL[referral.status]}
                  </span>
                </div>
                <p>
                  {referral.householdLabel} · {referral.village} · {referral.distanceKm} km
                </p>
                <p className="outbox-foot">
                  <Icon name="pin" size={12} /> {referral.location}
                </p>
                <p className="outbox-foot">
                  <Icon name="clock" size={12} /> Queued {clock(referral.createdAt)} ·{' '}
                  {referral.urgency === 'immediate' ? 'must go now' : 'same day'}
                  {referral.receivedAt && <> · received {relative(referral.receivedAt)}</>}
                </p>
                {referral.clinicAck && (
                  <p className="outbox-foot">
                    <Icon name="check" size={12} /> {referral.clinicAck}
                  </p>
                )}
                {referral.progress && (
                  <ol className="referral-progress" aria-label="Clinic progress">
                    {referral.progress.claimedAt && <li>Claimed {relative(referral.progress.claimedAt)}{referral.progress.nurse ? ` by ${referral.progress.nurse}` : ''}</li>}
                    {referral.progress.acknowledgedAt && <li>
                      Acknowledged {relative(referral.progress.acknowledgedAt)}
                      {referral.progress.ackNote && <p>{referral.progress.ackNote}</p>}
                    </li>}
                    {referral.progress.arrivedAt && <li>Marked arrived {relative(referral.progress.arrivedAt)}</li>}
                    {referral.progress.outcome && <li>
                      Outcome: {REFERRAL_OUTCOME_LABEL[referral.progress.outcome]}
                      {referral.progress.outcomeNote && <p>{referral.progress.outcomeNote}</p>}
                    </li>}
                  </ol>
                )}
                {referral.status === 'rejected' && (
                  <p className="outbox-foot outbox-retry">
                    {referral.retry?.lastError ?? 'Refused by the district — check the record.'}
                  </p>
                )}
              </div>
            </article>
          ))
        )}
      </section>

      <section className="outbox">
        <header className="section-head">
          <h2>Second opinions</h2>
          <span className="chip chip--neutral chip--xs">{escalations.length} today</span>
        </header>

        {escalations.length === 0 ? (
          <p className="empty">
            Ask for a second opinion from inside a visit. Only the de-identified summary travels:
            household id, the answers, and the danger signs the pack flagged.
          </p>
        ) : (
          escalations.map((escalation) => (
            <article
              className={`outbox-item outbox-item--${escalation.status === 'answered' ? 'sent' : 'opinion'}`}
              key={escalation.id}
            >
              <span className="outbox-icon">
                <Icon name={escalation.status === 'answered' ? 'check' : 'cloud'} size={16} />
              </span>
              <div>
                <div className="outbox-top">
                  <strong>Second opinion · {householdLabel(escalation.householdId)}</strong>
                  <span className={`chip chip--xs chip--${OPINION_CHIP[escalation.status]}`}>
                    {OPINION_LABEL[escalation.status]}
                  </span>
                </div>
                {escalation.deskReply ? (
                  <p>{escalation.deskReply.note} · {escalation.deskReply.by} · {clock(escalation.deskReply.at)}</p>
                ) : escalation.answer ? (
                  <>
                    <p>{escalation.answer.impression}</p>
                    <p className="outbox-foot">
                      <Icon name="check" size={12} /> {escalation.answer.answeredBy} ·{' '}
                      {clock(escalation.answeredAt)}
                    </p>
                  </>
                ) : (
                  <>
                    <p className="outbox-summary">{escalation.summary}</p>
                    <p className="outbox-foot">
                      <Icon name="clock" size={12} /> Queued {clock(escalation.createdAt)} ·{' '}
                      {escalation.flags.length} danger sign
                      {escalation.flags.length === 1 ? '' : 's'} flagged
                    </p>
                  </>
                )}
                {escalation.reviewer && <p>Reviewer: {escalation.reviewer}</p>}
                {escalation.status === 'rejected' && (
                  <p className="outbox-foot outbox-retry">
                    {escalation.retry?.lastError ?? 'Refused by the district — check the record.'}
                  </p>
                )}
              </div>
            </article>
          ))
        )}
      </section>

      <button className="btn btn--outline btn--full" onClick={onOpenSync}>
        <Icon name="sync" size={16} />
        {open === 0 ? 'Open sync' : 'Send from the outbox'}
      </button>

      <p className="screen-foot-note">
        <Icon name="shield" size={14} /> Names, phone numbers and landmarks stay in the encrypted
        record on this device. The clinic resolves the household from its id.
      </p>
    </div>
  )
}
