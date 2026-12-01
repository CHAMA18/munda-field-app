import { useState } from 'react'
import { useApp } from '../store'
import { REASON_LABEL } from '../data/labels'
import { describeAge, evaluateProtocol, toneLabel, worstTone } from '../lib/engine'
import { clock, durationLabel } from '../lib/time'
import type { GuidanceItem as GuidanceItemType, ProtocolPack } from '../types'
import { useBackHandler } from '../lib/back'
import { visitAssistantBrief } from '../lib/assistantBrief'
import { Sheet } from './bits'
import { PackProvenanceLine } from './PackProvenance'
import { FieldInput } from './FieldInput'
import { Icon } from './Icon'
import { ListenButton } from './ListenButton'
import { pictogramForRule } from '../lib/pictograms'
import { ReferralSheet } from './ReferralSheet'
import { EscalationSheet } from './EscalationSheet'

export function VisitModal({ visitId, onClose }: { visitId: string; onClose: () => void }) {
  const [overlay, setOverlay] = useState<'referral' | 'escalation' | null>(null)

  // Android back closes whatever is on top of this visit — the referral or
  // second-opinion sheet — and only then the visit itself. Registered before
  // the early return below, so it is unconditional.
  useBackHandler(() => {
    if (overlay) {
      setOverlay(null)
      return true
    }
    onClose()
    return true
  })

  const visit = useApp((state) => state.visits.find((row) => row.id === visitId))
  const household = useApp((state) =>
    state.households.find((row) => row.id === (visit ? visit.householdId : '')),
  )
  const protocol = useApp((state) => state.protocol)
  const referral = useApp((state) => state.referrals.find((row) => row.visitId === visitId))
  const escalation = useApp((state) => state.escalations.find((row) => row.visitId === visitId))
  const setAnswer = useApp((state) => state.setAnswer)
  const completeVisit = useApp((state) => state.completeVisit)
  const askAssistant = useApp((state) => state.askAssistant)
  const language = useApp((state) => state.language)

  if (!visit || !household) return null

  const sections = protocol.sections[visit.reason]
  const fields = sections.flatMap((section) => section.fields)
  const answered = fields.filter((field) => visit.answers[field.id] !== undefined).length
  const guidance: GuidanceItemType[] = visit.completedAt
    ? visit.guidance
    : evaluateProtocol(protocol, visit.reason, visit.answers)

  const referralNeeded = guidance.some((item) => item.referral)
  const hasAnswers = answered > 0
  const tone = worstTone(guidance)

  return (
    <>
      <Sheet onClose={onClose} labelledBy="visit-title">
        <header className="sheet-head">
          <button className="icon-btn" onClick={onClose} aria-label="Back to today's list">
            <Icon name="back" />
          </button>
          <div className="sheet-title">
            <p className="eyebrow">
              {REASON_LABEL[visit.reason]} <span className="dot-sep">·</span> {household.village}
            </p>
            <h2 id="visit-title">{household.label}</h2>
            <p className="sheet-sub">
              {(household.childAge ?? household.summary) || (visit.walkIn ? 'Added on this device' : '')}{' '}
              <span className="dot-sep">·</span>{' '}
              {describeAge(visit.reason, visit.answers)}
            </p>
          </div>
          <span className="chip chip--neutral chip--xs">
            {answered}/{fields.length}
          </span>
        </header>

        <div className="sheet-body">
          {visit.walkIn && (
            <div className="receipt receipt--warn">
              <span className="receipt-icon">
                <Icon name="pin" size={16} />
              </span>
              <div>
                <strong>Not on today's round</strong>
                <span>
                  Logged on this device for a walk-in or a home found during the day. It syncs with
                  its own receipt and reaches the district marked as unassigned.
                </span>
              </div>
            </div>
          )}

          {visit.walkIn ? (
            <div className="landmark">
              <Icon name="home" size={16} />
              <div>
                <strong>{household.head}</strong>
                <span>
                  {household.village} <span className="dot-sep">·</span> entered by you today
                </span>
              </div>
            </div>
          ) : (
            <div className="landmark">
              <Icon name="pin" size={16} />
              <div>
                <strong>{household.landmark}</strong>
                <span>
                  {household.distanceKm} km from the clinic <span className="dot-sep">·</span>{' '}
                  {durationLabel(household.distanceKm)}
                </span>
              </div>
            </div>
          )}

          {visit.completedAt && (
            <div className="receipt receipt--ok">
              <span className="receipt-icon">
                <Icon name="check" size={16} />
              </span>
              <div>
                <strong>Visit recorded at {clock(visit.completedAt)}</strong>
                <span>
                  {visit.syncedAt
                    ? `Sent to the district at ${clock(visit.syncedAt)}`
                    : 'Saved on this device. It uploads at your next signal.'}
                </span>
              </div>
            </div>
          )}

          {referral && (
            <div className={`receipt receipt--${referral.status === 'received' ? 'ok' : 'warn'}`}>
              <span className="receipt-icon">
                <Icon name="refer" size={16} />
              </span>
              <div>
                <strong>
                  {referral.status === 'received' ? 'Referral received by the clinic' : 'Referral queued'}
                </strong>
                <span>
                  {referral.dangerSign}
                  {referral.clinicAck ? ` · ${referral.clinicAck}` : ' · sends at the next signal'}
                </span>
              </div>
            </div>
          )}

          {escalation && (
            <button
              className={`receipt receipt--${escalation.status === 'answered' ? 'ok' : 'info'} receipt--button`}
              onClick={() => setOverlay('escalation')}
            >
              <span className="receipt-icon">
                <Icon name="cloud" size={16} />
              </span>
              <div>
                <strong>
                  {escalation.status === 'answered'
                    ? 'Second opinion received'
                    : escalation.status === 'sending'
                      ? 'Sending second opinion…'
                      : escalation.status === 'received' ? 'With the clinic' : 'Second opinion queued'}
                </strong>
                <span>
                  {escalation.status === 'answered'
                    ? escalation.deskReply?.note ?? escalation.answer?.impression
                    : escalation.status === 'received' ? escalation.reviewer ?? 'Awaiting a reviewer' : 'Summary is de-identified and waits for signal.'}
                </span>
              </div>
              <Icon name="chevron" size={15} />
            </button>
          )}

          {sections.map((section, index) => (
            <section className="form-card" key={section.id}>
              <header className="form-head">
                <span className="form-index">{String(index + 1).padStart(2, '0')}</span>
                <div>
                  <h3>{section.title}</h3>
                  {section.hint && <p className="hint">{section.hint}</p>}
                </div>
              </header>
              <div className="form-fields">
                {section.fields.map((field) => (
                  <FieldInput
                    key={field.id}
                    field={field}
                    value={visit.answers[field.id]}
                    onChange={(value) => setAnswer(visit.id, field.id, value)}
                  />
                ))}
              </div>
            </section>
          ))}

          <GuidanceBlock items={guidance} hasAnswers={hasAnswers} pack={protocol} lang={language} />
        </div>

        <footer className="visit-foot">
          <div className={`foot-status foot-status--${tone ?? 'idle'}`}>
            <span className="foot-dot" />
            <div>
              <strong>
                {!hasAnswers
                  ? 'Start with the questions above'
                  : referralNeeded
                    ? 'Referral recommended today'
                    : 'No danger signs so far'}
              </strong>
              <span>
                {!hasAnswers
                  ? 'Guidance appears after the first answer.'
                  : referralNeeded
                    ? 'Protocol rule triggered. Your judgment decides — the pack supports it.'
                    : 'Keep asking; guidance updates with every answer.'}
              </span>
            </div>
            <button className="foot-link" onClick={() => setOverlay('escalation')}>
              <Icon name="cloud" size={14} />
              Second opinion
            </button>
            <button
              className="foot-link"
              onClick={() => {
                askAssistant(visitAssistantBrief(protocol, visit, guidance))
                onClose()
              }}
            >
              <Icon name="message" size={14} />
              Ask about this visit
            </button>
          </div>

          <div className="foot-actions">
            {referralNeeded && !referral && (
              <button className="btn btn--danger" onClick={() => setOverlay('referral')}>
                <Icon name="refer" size={16} />
                Refer today
              </button>
            )}
            {referral && (
              <button className="btn btn--outline" onClick={() => setOverlay('referral')}>
                Referral
              </button>
            )}
            {visit.completedAt ? (
              <button className="btn btn--primary" onClick={onClose}>
                Done
              </button>
            ) : (
              <button
                className="btn btn--primary"
                disabled={!hasAnswers}
                onClick={() => completeVisit(visit.id)}
              >
                <Icon name="check" size={16} />
                Complete visit
              </button>
            )}
          </div>
        </footer>
      </Sheet>

      {overlay === 'referral' && (
        <ReferralSheet visitId={visit.id} onClose={() => setOverlay(null)} />
      )}
      {overlay === 'escalation' && (
        <EscalationSheet visitId={visit.id} onClose={() => setOverlay(null)} />
      )}
    </>
  )
}

function GuidanceBlock({
  items,
  hasAnswers,
  pack,
  lang,
}: {
  items: GuidanceItemType[]
  hasAnswers: boolean
  pack: ProtocolPack
  lang: string
}) {
  return (
    <section className="guidance">
      <header className="guidance-head">
        <div>
          <p className="eyebrow">On this device</p>
          <h3>Guidance from the pack</h3>
        </div>
        <span className="chip chip--neutral chip--xs">{pack.version}</span>
      </header>

      {!hasAnswers && (
        <p className="guidance-empty">
          Answer a few questions and the approved steps appear here. No signal needed — the whole
          pack lives on the device.
        </p>
      )}

      {items.map((item) => (
        <GuidanceCard item={item} lang={lang} key={item.ruleId} />
      ))}

      <PackProvenanceLine pack={pack} />

      <p className="guidance-disclaimer">
        <Icon name="shield" size={14} /> {pack.disclaimer.split('.')[0]}. Guidance supports your
        judgment — it is not a diagnosis.
      </p>
    </section>
  )
}

function GuidanceCard({ item, lang }: { item: GuidanceItemType; lang: string }) {
  const pic = pictogramForRule(item.ruleId, item.tone)
  return (
    <article className={`g g--${item.tone}`}>
      <header className="g-head">
        <span className="g-tone">
          {pic && <Icon name={pic} size={15} className="g-pic" />}
          {toneLabel(item.tone)}
        </span>
        <ListenButton
          text={[item.title, item.note, ...item.steps].filter(Boolean).join('. ')}
          lang={lang}
        />
        <span className="g-ref">{item.protocolRef}</span>
      </header>
      <h4>{item.title}</h4>
      {item.note && <p className="g-note">{item.note}</p>}
      <ol className="g-steps">
        {item.steps.map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ol>
      {item.referral && (
        <div className="g-referral">
          <Icon name="refer" size={15} />
          <span>{item.referral.advice}</span>
          <em>{item.referral.urgency === 'immediate' ? 'Go now' : 'Today'}</em>
        </div>
      )}
    </article>
  )
}

