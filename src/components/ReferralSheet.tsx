import { useApp } from '../store'
import { evaluateProtocol, referralItems } from '../lib/engine'
import { clock, durationLabel } from '../lib/time'
import { Sheet } from './bits'
import { Icon } from './Icon'
import { PackProvenanceLine } from './PackProvenance'

export function ReferralSheet({ visitId, onClose }: { visitId: string; onClose: () => void }) {
  const visit = useApp((state) => state.visits.find((row) => row.id === visitId))
  const household = useApp((state) =>
    state.households.find((row) => row.id === (visit ? visit.householdId : '')),
  )
  const protocol = useApp((state) => state.protocol)
  const worker = useApp((state) => state.worker)
  const referral = useApp((state) => state.referrals.find((row) => row.visitId === visitId))
  const signal = useApp((state) => state.signal)
  const syncing = useApp((state) => state.syncing)
  const createReferral = useApp((state) => state.createReferral)
  const syncNow = useApp((state) => state.syncNow)

  if (!visit || !household) return null

  const guidance = visit.guidance.length
    ? visit.guidance
    : evaluateProtocol(protocol, visit.reason, visit.answers)
  const item = referralItems(guidance)[0]

  const dangerSign = referral?.dangerSign ?? item?.referral?.reason ?? 'Danger sign'
  const advice = referral?.note ?? item?.referral?.advice ?? ''
  const urgency = referral?.urgency ?? item?.referral?.urgency ?? 'same-day'
  const ruleTitle = item?.title ?? dangerSign

  const queue = async () => {
    createReferral(visit.id)
    if (signal === 'online') await syncNow()
  }

  return (
    <Sheet onClose={onClose} labelledBy="referral-title">
      <header className="sheet-head sheet-head--plain">
        <div className="sheet-title">
          <p className="eyebrow">Referral to the clinic</p>
          <h2 id="referral-title">{dangerSign}</h2>
        </div>
        <button className="icon-btn" onClick={onClose} aria-label="Close referral">
          <Icon name="close" />
        </button>
      </header>

      <div className="sheet-body">
        <p className="lede">{advice}</p>

        <dl className="detail-list">
          <div>
            <dt>Who</dt>
            <dd>
              {household.label}
              <span>{household.summary}</span>
            </dd>
          </div>
          <div>
            <dt>Where</dt>
            <dd>
              {household.houseNo} · {household.village}
              <span>{household.landmark}</span>
            </dd>
          </div>
          <div>
            <dt>Getting there</dt>
            <dd>
              {household.distanceKm} km · {durationLabel(household.distanceKm)}
              <span>Half-day walk · arrange bicycle or ox-cart with the family</span>
            </dd>
          </div>
          <div>
            <dt>Why</dt>
            <dd>
              {ruleTitle}
              <span>{urgency === 'immediate' ? 'Immediate — go now' : 'Same day'}</span>
            </dd>
          </div>
          <div>
            <dt>Sent to</dt>
            <dd>
              {worker?.clinicName ?? 'The clinic'}
              <span>{worker?.district ?? 'District'} · referral queue</span>
            </dd>
          </div>
        </dl>

        <PackProvenanceLine pack={protocol} />

        {referral ? (
          <div className={`receipt receipt--${referral.status === 'received' ? 'ok' : 'warn'}`}>
            <span className="receipt-icon">
              <Icon name={referral.status === 'received' ? 'check' : 'clock'} size={16} />
            </span>
            <div>
              <strong>
                {referral.status === 'received'
                  ? 'Received by the clinic'
                  : referral.status === 'sending'
                    ? 'Sending…'
                    : 'Queued on this device'}
              </strong>
              <span>
                {referral.status === 'received'
                  ? referral.clinicAck ?? `Received at ${clock(referral.receivedAt)}`
                  : `Queued at ${clock(referral.createdAt)} · sends at the next signal`}
              </span>
            </div>
          </div>
        ) : (
          <p className="hint hint--boxed">
            <Icon name="offline" size={14} /> The referral waits on this device with its timestamp
            and the sign that triggered it. Nothing is lost if the walk takes all morning.
          </p>
        )}
      </div>

      <footer className="sheet-foot">
        {!referral && (
          <button
            className="btn btn--danger btn--full"
            onClick={() => void queue()}
            disabled={syncing}
          >
            <Icon name="refer" size={16} />
            {signal === 'online' ? 'Queue and send now' : 'Queue for the clinic'}
          </button>
        )}
        {referral && referral.status !== 'received' && (
          <button
            className="btn btn--outline btn--full"
            onClick={() => void syncNow()}
            disabled={syncing || signal === 'offline'}
          >
            <Icon name="sync" size={16} />
            {signal === 'online' ? (syncing ? 'Sending…' : 'Send now') : 'No signal yet'}
          </button>
        )}
        {referral?.status === 'received' && (
          <button className="btn btn--primary btn--full" onClick={onClose}>
            <Icon name="check" size={16} />
            Done
          </button>
        )}
        <p className="foot-note">
          The clinic sees the household, the location and the danger sign. Clinical decisions stay
          with the clinic.
        </p>
      </footer>
    </Sheet>
  )
}
