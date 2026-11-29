import { useEffect, useState } from 'react'
import { clinicErrorMessage, fetchClinicRound, saveClinicRound, type ClinicRound } from '../lib/clinic'
import { currentIdToken } from '../lib/firebase'
import { validateRound } from '../lib/round'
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
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [importText, setImportText] = useState('')
  const [preview, setPreview] = useState<Pick<ClinicRound, 'households' | 'schedule'> | null>(null)

  useEffect(() => {
    let closed = false
    const load = async () => {
      try {
        const token = await currentIdToken(uid)
        if (closed) return
        if (!token) return onSignOut()
        const next = await fetchClinicRound(token, workerId)
        if (!closed) setRound(next)
      } catch (cause) {
        if (!closed) setError(clinicErrorMessage(cause, onSignOut) ?? '')
      }
    }
    void load()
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

  const checkImport = () => {
    setPreview(null)
    setError('')
    let parsed: unknown
    try {
      parsed = JSON.parse(importText)
    } catch {
      setError('Enter a valid JSON export.')
      return
    }
    const result = validateRound(parsed)
    if (result.ok) setPreview(result)
    else setError(result.error)
  }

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
      const { updatedAt } = await saveClinicRound(token, workerId, { households, schedule, expectedUpdatedAt: round.updatedAt })
      setRound({ ...round, households, schedule, updatedAt })
      setMessage('Round saved. The worker can download it with a morning sync.')
    } catch (cause) {
      setError(clinicErrorMessage(cause, onSignOut) ?? '')
    } finally {
      setSaving(false)
    }
  }

  return (
    <fieldset className="round-editor" disabled={saving}>
      <legend className="sr-only">Edit the assigned round</legend>
      {error && <p className="clinic-error" role="alert">{error}</p>}
      {message && <p className="clinic-success" role="status">{message}</p>}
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

      <details className="clinic-panel">
        <summary>Import a district JSON export</summary>
        <label className="clinic-field"><span>Round JSON</span>
          <textarea rows={6} value={importText} spellCheck={false}
            onChange={(event) => { setImportText(event.target.value); setPreview(null) }} />
        </label>
        <button type="button" className="btn btn--outline" onClick={checkImport}>Preview import</button>
        {preview && <div>
          <p>{preview.households.length} households and {preview.schedule.length} visits. Applying the import replaces the round in the editor.</p>
          <ul>{preview.households.slice(0, 5).map((home) => <li key={home.id}>{home.label} · {home.village}</li>)}</ul>
          <button type="button" className="btn btn--outline" onClick={() => {
            update(preview)
            setPreview(null)
            setImportText('')
          }}>Apply to editor</button>
        </div>}
      </details>

      <button type="button" className="btn btn--primary" onClick={() => void save()}>{saving ? 'Saving…' : 'Save round'}</button>
    </fieldset>
  )
}
