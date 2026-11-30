import { useState } from 'react'
import { useApp } from '../store'
import { REASON_LABEL } from '../data/labels'
import type { VisitReason } from '../types'
import { Sheet } from './bits'
import { Icon } from './Icon'

const REASONS: VisitReason[] = ['anc', 'newborn', 'growth', 'illness']

/**
 * A household that was not on the round: a walk-in at a home the worker passed,
 * or a family that asked to be seen that day. The district round stays the main
 * path; this only covers the work the round could not predict. The record is
 * marked as unassigned on the device and on the wire.
 */
export function WalkInSheet({
  onClose,
  onOpenVisit,
}: {
  onClose: () => void
  onOpenVisit: (id: string) => void
}) {
  const logWalkIn = useApp((state) => state.logWalkIn)
  const [label, setLabel] = useState('')
  const [head, setHead] = useState('')
  const [village, setVillage] = useState('')
  const [childAge, setChildAge] = useState('')
  const [reason, setReason] = useState<VisitReason | null>(null)
  const [tried, setTried] = useState(false)

  const ready = Boolean(label.trim() && head.trim() && village.trim() && reason)

  const submit = () => {
    setTried(true)
    if (!ready || !reason) return
    const id = logWalkIn({ label, head, village, childAge, reason })
    if (!id) return
    onClose()
    onOpenVisit(id)
  }

  return (
    <Sheet onClose={onClose} labelledBy="walkin-title">
      <header className="sheet-head">
        <button className="icon-btn" onClick={onClose} aria-label="Back to today's list">
          <Icon name="back" />
        </button>
        <div className="sheet-title">
          <p className="eyebrow">Not on the round</p>
          <h2 id="walkin-title">Log a visit anyway</h2>
          <p className="sheet-sub">A walk-in, or a home you found today.</p>
        </div>
      </header>

      <div className="sheet-body">
        <p className="hint hint--boxed">
          <Icon name="pin" size={14} /> The assigned round is still how the district plans your day.
          Use this for a home it did not list: the visit is saved here, syncs with its own receipt,
          and arrives at the district marked as not on the round.
        </p>

        <div className="field">
          <label className="field-label" htmlFor="walkin-label">
            Household
          </label>
          <span className="field-help">The name the family is known by.</span>
          <input
            id="walkin-label"
            className="text-input"
            value={label}
            placeholder="Chirwa household"
            onChange={(event) => setLabel(event.target.value)}
          />
        </div>

        <div className="field">
          <label className="field-label" htmlFor="walkin-head">
            Head of household
          </label>
          <input
            id="walkin-head"
            className="text-input"
            value={head}
            placeholder="Grace Chirwa"
            onChange={(event) => setHead(event.target.value)}
          />
        </div>

        <div className="field">
          <label className="field-label" htmlFor="walkin-village">
            Village
          </label>
          <input
            id="walkin-village"
            className="text-input"
            value={village}
            placeholder="Chikwanda"
            onChange={(event) => setVillage(event.target.value)}
          />
        </div>

        <div className="field">
          <label className="field-label" htmlFor="walkin-age">
            Child or pregnancy, if you know it
          </label>
          <span className="field-help">Optional. Shown with the household on this device.</span>
          <input
            id="walkin-age"
            className="text-input"
            value={childAge}
            placeholder="3 weeks · or 32 weeks pregnant"
            onChange={(event) => setChildAge(event.target.value)}
          />
        </div>

        <div className="field">
          <span className="field-label">Why are you seeing them?</span>
          <div className="choices">
            {REASONS.map((entry) => (
              <button
                type="button"
                key={entry}
                className={`choice${reason === entry ? ' choice--on' : ''}`}
                aria-pressed={reason === entry}
                onClick={() => setReason(entry)}
              >
                <span className="choice-dot" />
                {REASON_LABEL[entry]}
              </button>
            ))}
          </div>
        </div>

        {tried && !ready && (
          <p className="clinic-error" role="alert">
            Add the household, the head of household, the village and why you are seeing them.
          </p>
        )}
      </div>

      <footer className="sheet-foot">
        <button className="btn btn--primary btn--full" onClick={submit} disabled={!ready}>
          <Icon name="plus" size={16} /> Start the visit
        </button>
        <p className="foot-note">
          It records on this device first. Nothing leaves until you sync, and the district sees it
          flagged as unassigned.
        </p>
      </footer>
    </Sheet>
  )
}
