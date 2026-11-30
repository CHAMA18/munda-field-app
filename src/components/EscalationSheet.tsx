import { useApp } from '../store'
import { buildCaseSummary, describeAge, evaluateProtocol, referralItems } from '../lib/engine'
import { clock } from '../lib/time'
import { Sheet } from './bits'
import { Icon } from './Icon'
import { PackProvenanceLine } from './PackProvenance'

export function EscalationSheet({ visitId, onClose }: { visitId: string; onClose: () => void }) {
  const visit = useApp((state) => state.visits.find((row) => row.id === visitId))
  const protocol = useApp((state) => state.protocol)
  const escalation = useApp((state) => state.escalations.find((row) => row.visitId === visitId))
  const signal = useApp((state) => state.signal)
  const syncing = useApp((state) => state.syncing)
  const requestSecondOpinion = useApp((state) => state.requestSecondOpinion)
  const syncNow = useApp((state) => state.syncNow)

  if (!visit) return null

  const guidance = visit.guidance.length
    ? visit.guidance
    : evaluateProtocol(protocol, visit.reason, visit.answers)
  const flags = referralItems(guidance).map((item) => item.title)
  const summary =
    escalation?.summary ??
    buildCaseSummary({
      reason: visit.reason,
      answers: visit.answers,
      guidance,
      ageLabel: describeAge(visit.reason, visit.answers),
    })

  const deskReply = escalation?.deskReply
  const answer = deskReply ? undefined : escalation?.answer

  return (
    <Sheet onClose={onClose} labelledBy="escalation-title">
      <header className="sheet-head sheet-head--plain">
        <div className="sheet-title">
          <p className="eyebrow">Hard case</p>
          <h2 id="escalation-title">Second opinion</h2>
        </div>
        <button className="icon-btn" onClick={onClose} aria-label="Close second opinion">
          <Icon name="close" />
        </button>
      </header>

      <div className="sheet-body">
        <p className="lede">
          For the visits that do not fit one rule. Your local guidance stays on the screen — you are
          never waiting blind for a reply.
        </p>

        <section className="summary-card">
          <header>
            <span className="eyebrow">What leaves the device</span>
            <span className="chip chip--neutral chip--xs">De-identified</span>
          </header>
          <p className="summary-text">{summary}</p>
          <ul className="summary-chips">
            <li>No name</li>
            <li>No phone number</li>
            <li>No house number</li>
          </ul>
        </section>

        <PackProvenanceLine pack={protocol} />

        {!escalation && (
          <div className="route-card">
            <div className="route-row">
              <Icon name={signal === 'online' ? 'signal' : 'offline'} size={16} />
              <div>
                <strong>{signal === 'online' ? 'Connected' : 'No connection on this path'}</strong>
                <span>
                  {signal === 'online'
                    ? 'The case goes to the clinic for review.'
                    : 'The case is queued with a timestamp and sent automatically at the next signal.'}
                </span>
              </div>
            </div>
            <div className="route-row">
              <Icon name="book" size={16} />
              <div>
                <strong>
                  {guidance.length} local guidance {guidance.length === 1 ? 'item' : 'items'} on screen
                </strong>
                <span>Shown first, and still readable offline after the reply arrives.</span>
              </div>
            </div>
          </div>
        )}

        {escalation && escalation.status !== 'answered' && (
          <div className="receipt receipt--info">
            <span className="receipt-icon">
              <Icon name="cloud" size={16} />
            </span>
            <div>
              <strong>
                {escalation.status === 'received' ? 'With the clinic'
                  : escalation.status === 'rejected' ? 'The district refused this case'
                  : escalation.status === 'sending' ? 'Sending to the district…' : 'Queued for the district'}
              </strong>
              <span>
                {escalation.status === 'received' ? escalation.reviewer ?? 'Awaiting a reviewer'
                  : escalation.status === 'rejected' ? escalation.retry?.lastError ?? 'Ask the clinic to review the outbox.'
                  : escalation.status === 'sending'
                  ? 'Waiting for the clinical desk.'
                  : `Queued at ${clock(escalation.createdAt)} · sends when you reach signal`}
              </span>
            </div>
          </div>
        )}

        {deskReply && (
          <article className="opinion">
            <p className="eyebrow">Clinician’s reply</p>
            <p className="opinion-impression">{deskReply.note}</p>
            <p className="opinion-meta">{deskReply.by} · {clock(deskReply.at)}</p>
          </article>
        )}
        {answer && (
          <article className="opinion">
            <header className="opinion-head">
              <span className={`chip chip--${answer.urgency === 'routine' ? 'neutral' : 'danger'}`}>
                {answer.urgency === 'immediate'
                  ? 'Immediate'
                  : answer.urgency === 'same-day'
                    ? 'Refer today'
                    : 'Routine'}
              </span>
              {answer.simulated && <span className="chip chip--neutral chip--xs">Simulated reply</span>}
              {answer.source && answer.source !== 'desk' && (
                <span className="chip chip--neutral chip--xs">
                  {answer.source === 'on-device' ? 'AI draft · on this device' : 'AI draft · cloud'}
                </span>
              )}
            </header>
            <p className="opinion-impression">{answer.impression}</p>
            <ol className="g-steps">
              {answer.actions.map((action) => (
                <li key={action}>{action}</li>
              ))}
            </ol>
            {answer.forFamily && <p className="opinion-family">“{answer.forFamily}”</p>}
            <p className="opinion-meta">
              {answer.answeredBy} <span className="dot-sep">·</span> {clock(escalation?.answeredAt)}
            </p>
            <p className="opinion-caution">
              Decision support, not a diagnosis. The clinic examines and decides.
            </p>
          </article>
        )}
      </div>

      <footer className="sheet-foot">
        {!escalation && (
          <button
            className="btn btn--primary btn--full"
            onClick={() => requestSecondOpinion(visit.id)}
            disabled={syncing}
          >
            <Icon name="cloud" size={16} />
            {signal === 'online' ? 'Send with the summary' : 'Queue for the next signal'}
          </button>
        )}
        {escalation && escalation.status !== 'answered' && (
          <button
            className="btn btn--outline btn--full"
            onClick={() => void syncNow()}
            disabled={syncing || signal === 'offline'}
          >
            <Icon name="sync" size={16} />
            {signal === 'offline' ? 'Waiting for signal' : syncing ? 'Checking…' : escalation.status === 'received' ? 'Check for a reply' : 'Send now'}
          </button>
        )}
        {answer && (
          <button className="btn btn--primary btn--full" onClick={onClose}>
            Back to the visit
          </button>
        )}
        <p className="foot-note">
          The local pack ran first and stays readable. When configured, Gemini drafts decision
          support through Firebase AI Logic — on the device when Chrome can, in the cloud otherwise.
          The clinic still receives the case and a clinician decides.
        </p>
      </footer>
    </Sheet>
  )
}
