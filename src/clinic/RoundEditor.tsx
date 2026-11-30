import { useEffect, useState } from 'react'
import {
  clinicErrorMessage,
  fetchClinicRound,
  fetchClinicRoundHistory,
  restoreClinicRound,
  saveClinicRound,
  type ClinicRound,
  type RoundRevisionSummary,
} from '../lib/clinic'
import { currentIdToken } from '../lib/firebase'
import { validateRound } from '../lib/round'
import { RoundImportPanel } from '../components/RoundImportPanel'
import { relative } from '../lib/time'
import { REASON_LABEL } from '../data/labels'
import type { Household, ScheduledVisit } from '../types'

const householdFields = {
  label: 'Household label',
  head: 'Head of household',
  village: 'Village',
  houseNo: 'House number',
  phoneTail: 'Phone ending',
  landmark: 'Landmark',
  child: 'Child',
  childAge: 'Child’s age',
  summary: 'Summary',
} as const

const numberFields = { distanceKm: 'Distance (km)', lat: 'Latitude', lng: 'Longitude' } as const
const reasons = ['anc', 'newborn', 'growth', 'illness'] as const
const priorities = ['routine', 'follow-up', 'newborn'] as const

export function RoundEditor({ workerId, uid, onSignOut }: {
  workerId: string
  uid: string
  onSignOut: () => void
}) {
  const [round, setRound] = useState<ClinicRound | null>(null)
  const [revisions, setRevisions] = useState<RoundRevisionSummary[]>([])
  const [saving, setSaving] = useState(false)
  const [restoring, setRestoring] = useState<number | null>(null)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')

  const load = async (token: string) => {
    const [next, history] = await Promise.all([
      fetchClinicRound(token, workerId),
      fetchClinicRoundHistory(token, workerId),
    ])
    setRound(next)
    setRevisions(history.revisions)
  }

  useEffect(() => {
    let closed = false
    const run = async () => {
      try {
        const token = await currentIdToken(uid)
        if (closed) return
        if (!token) return onSignOut()
        const [next, history] = await Promise.all([
          fetchClinicRound(token, workerId),
          fetchClinicRoundHistory(token, workerId),
        ])
        if (closed) return
        setRound(next)
        setRevisions(history.revisions)
      } catch (cause) {
        if (!closed) setError(clinicErrorMessage(cause, onSignOut) ?? '')
      }
    }
    void run()
    return () => { closed = true }
  }, [uid, workerId, onSignOut])

  if (!round) return <p role="status">{error || 'Loading the round…'}</p>

  const update = (patch: Partial<Pick<ClinicRound, 'households' | 'schedule'>>) => {
    setRound({ ...round, ...patch })
    setError('')
    setMessage('')
  }
  const changeHousehold = (id: string, patch: Partial<Household>) =>
    update({ households: round.households.map((row) => row.id === id ? { ...row, ...patch } : row) })
  const changeVisit = (id: string, patch: Partial<ScheduledVisit>) =>
    update({ schedule: round.schedule.map((row) => row.id === id ? { ...row, ...patch } : row) })

  const save = async () => {
    const validated = validateRound(round)
    if (!validated.ok) return setError(validated.error)
    setSaving(true)
    setMessage('')
    setError('')
    try {
      const token = await currentIdToken(uid)
      if (!token) return onSignOut()
      const { households, schedule } = validated
      await saveClinicRound(token, workerId, { households, schedule, expectedUpdatedAt: round.updatedAt })
      await load(token)
      setMessage('Round saved. The worker can download it with a morning sync.')
    } catch (cause) {
      setError(clinicErrorMessage(cause, onSignOut) ?? '')
    } finally {
      setSaving(false)
    }
  }

  const restore = async (revision: RoundRevisionSummary) => {
    if (!window.confirm(`Restore round #${revision.revision}? The current round stays in the history.`)) return
    setRestoring(revision.revision)
    setMessage('')
    setError('')
    try {
      const token = await currentIdToken(uid)
      if (!token) return onSignOut()
      await restoreClinicRound(token, workerId, revision.revision, round.updatedAt)
      await load(token)
      setMessage(`Restored round #${revision.revision}. Save is not needed: the device downloads it at its next sync.`)
    } catch (cause) {
      setError(clinicErrorMessage(cause, onSignOut) ?? '')
    } finally {
      setRestoring(null)
    }
  }

  const downloaded = round.lastDownload && round.updatedAt && round.lastDownload.roundUpdatedAt === round.updatedAt

  return (
    <fieldset className="round-editor" disabled={saving}>
      <legend className="sr-only">Edit the assigned round</legend>
      {error && <p className="clinic-error" role="alert">{error}</p>}
      {message && <p className="clinic-success" role="status">{message}</p>}

      <p className={`round-delivery ${downloaded ? 'round-delivery--ok' : 'round-delivery--pending'}`}>
        {round.updatedAt === null
          ? 'No round has been saved for this worker yet.'
          : downloaded
            ? `Downloaded to the device ${relative(round.lastDownload!.at)}.`
            : `Not downloaded since the last change${
                round.lastDownload ? ` · the device last fetched ${relative(round.lastDownload.at)}` : ''
              }.`}
      </p>
      {round.updatedBy && round.updatedAt && (
        <p className="hint">Last saved {relative(round.updatedAt)} by {round.updatedBy}.</p>
      )}

      <h3>Households ({round.households.length})</h3>
      {round.households.map((home) => {
        const scheduled = round.schedule.some((visit) => visit.householdId === home.id)
        return (
          <details key={home.id} className="clinic-panel">
            <summary>{home.label || 'New household'}{home.village && ` · ${home.village}`}</summary>
            {Object.entries(householdFields).map(([key, label]) => {
              const field = key as keyof typeof householdFields
              return <label key={field} className="clinic-field">
                <span>{label}</span>
                <input value={home[field] ?? ''} onChange={(event) => changeHousehold(home.id, { [field]: event.target.value })} />
              </label>
            })}
            {Object.entries(numberFields).map(([key, label]) => {
              const field = key as keyof typeof numberFields
              return <label key={field} className="clinic-field">
                <span>{label}</span>
                <input type="number" step="any" value={Number.isFinite(home[field]) ? home[field] : ''}
                  onChange={(event) => changeHousehold(home.id, { [field]: event.target.valueAsNumber })} />
              </label>
            })}
            <button type="button" className="btn btn--outline" disabled={scheduled}
              onClick={() => update({ households: round.households.filter((row) => row.id !== home.id) })}>Remove household</button>
            {scheduled && <p className="hint">Move or remove its visits before removing this household.</p>}
          </details>
        )
      })}
      <button type="button" className="btn btn--outline" disabled={round.households.length >= 300}
        onClick={() => update({ households: [...round.households, {
          id: crypto.randomUUID(), label: '', head: '', village: '', houseNo: '',
          distanceKm: NaN, lat: NaN, lng: NaN, phoneTail: '', summary: '', landmark: '',
        }] })}>Add household</button>

      <h3>Visits ({round.schedule.length})</h3>
      {round.schedule.map((visit) => {
        const home = round.households.find((row) => row.id === visit.householdId)
        return (
          <details key={visit.id} className="clinic-panel">
            <summary>{visit.time} · {home?.label || 'Household'} · {REASON_LABEL[visit.reason]}</summary>
            <label className="clinic-field"><span>Household</span>
              <select value={visit.householdId} onChange={(event) => changeVisit(visit.id, { householdId: event.target.value })}>
                {round.households.map((row) => <option key={row.id} value={row.id}>{row.label || row.id}</option>)}
              </select>
            </label>
            <label className="clinic-field"><span>Time</span>
              <input value={visit.time} onChange={(event) => changeVisit(visit.id, { time: event.target.value })} />
            </label>
            <label className="clinic-field"><span>Reason</span>
              <select value={visit.reason} onChange={(event) => changeVisit(visit.id, { reason: event.target.value as ScheduledVisit['reason'] })}>
                {reasons.map((reason) => <option key={reason} value={reason}>{REASON_LABEL[reason]}</option>)}
              </select>
            </label>
            <label className="clinic-field"><span>Priority</span>
              <select value={visit.priority} onChange={(event) => changeVisit(visit.id, { priority: event.target.value as ScheduledVisit['priority'] })}>
                {priorities.map((priority) => <option key={priority} value={priority}>{priority}</option>)}
              </select>
            </label>
            <button type="button" className="btn btn--outline"
              onClick={() => update({ schedule: round.schedule.filter((row) => row.id !== visit.id) })}>Remove visit</button>
          </details>
        )
      })}
      <button type="button" className="btn btn--outline" disabled={!round.households.length || round.schedule.length >= 500}
        onClick={() => update({ schedule: [...round.schedule, {
          id: crypto.randomUUID(), householdId: round.households[0].id, time: '08:00', reason: 'anc', priority: 'routine',
        }] })}>Add visit</button>

      <RoundImportPanel
        current={{ households: round.households, schedule: round.schedule }}
        fileStem={round.workerName ? `round-${round.workerName.toLowerCase().replace(/\s+/g, '-')}` : 'round'}
        onApply={(next) => {
          update(next)
          setMessage('Imported into the editor. Save the round to replace what the worker downloads.')
        }}
      />

      {revisions.length > 0 && (
        <details className="clinic-panel">
          <summary>Earlier rounds ({revisions.length})</summary>
          <p className="hint">
            Every save and restore is kept. Restoring writes an earlier round back as the current
            one, and is itself kept here.
          </p>
          <ul className="round-history">
            {revisions.map((revision) => {
              const current = revision.at === round.updatedAt
              return (
                <li key={revision.revision}>
                  <span>
                    <strong>#{revision.revision}</strong>{' '}
                    {revision.action === 'restore' ? 'restored' : 'saved'} · {revision.households} households ·{' '}
                    {revision.visits} visits
                    <em>{revision.by} · {relative(revision.at)}</em>
                  </span>
                  <button
                    type="button"
                    className="btn btn--outline"
                    disabled={current || restoring !== null}
                    onClick={() => void restore(revision)}
                  >
                    {current ? 'Current' : 'Restore'}
                  </button>
                </li>
              )
            })}
          </ul>
        </details>
      )}

      <button type="button" className="btn btn--primary" onClick={() => void save()}>{saving ? 'Saving…' : 'Save round'}</button>
    </fieldset>
  )
}
