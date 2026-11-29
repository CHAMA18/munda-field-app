import { useEffect, useState, type FormEvent } from 'react'
import { Icon, type IconName } from '../components/Icon'
import { AccessError } from '../lib/access'
import { fetchAdminRecords, type AdminClinic, type AdminRecords, type ReportingPeriod } from '../lib/admin'
import { currentIdToken } from '../lib/firebase'

const metrics: { key: 'visits' | 'referrals' | 'escalations'; label: string; icon: IconName; tone: string }[] = [
  { key: 'visits', label: 'Visits', icon: 'check', tone: 'green' },
  { key: 'referrals', label: 'Referrals', icon: 'refer', tone: 'clay' },
  { key: 'escalations', label: 'Second opinions', icon: 'shield', tone: 'sky' },
]

const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
const sourceLabel = { firestore: 'Firestore', district: 'District database' }
type RecordAccess = { uid: string; onDenied: (message: string) => void }

function useActivity({ clinicId, uid, onDenied, from, through }: RecordAccess & ReportingPeriod & { clinicId: string }) {
  const [result, setResult] = useState<AdminRecords | string | null>(null)
  useEffect(() => {
    const request = new AbortController()
    setResult(null)
    async function load() {
      try {
        const token = await currentIdToken(uid)
        if (request.signal.aborted) return
        if (!token) throw new AccessError(401, 'Sign in again to view clinic activity.')
        const next = await fetchAdminRecords(token, clinicId, request.signal, { from, through })
        if (!request.signal.aborted) setResult(next)
      } catch (cause) {
        if (request.signal.aborted) return
        const message = cause instanceof Error ? cause.message : 'The clinic record totals are unavailable.'
        if (cause instanceof AccessError && (cause.status === 401 || cause.status === 403)) onDenied(message)
        else setResult(message)
      }
    }
    void load()
    return () => request.abort()
  }, [clinicId, uid, onDenied, from, through])
  return result
}

function acceptedAt(value: string | null) {
  if (!value || !Number.isFinite(Date.parse(value))) return 'No accepted records with a timestamp'
  return dateTime.format(new Date(value))
}

export function ClinicRecords({ clinics, uid, refreshedAt, onDenied }: RecordAccess & { clinics: AdminClinic[]; refreshedAt: string }) {
  const [selection, setSelection] = useState('')
  const [comparison, setComparison] = useState('')
  const [from, setFrom] = useState('')
  const [through, setThrough] = useState('')
  const [period, setPeriod] = useState<ReportingPeriod>({})
  const [error, setError] = useState('')
  const clinic = clinics.find(({ id }) => id === selection) ?? clinics[0]
  const comparedClinic = clinics.find(({ id }) => id === comparison && id !== clinic?.id)

  function applyPeriod(event: FormEvent) {
    event.preventDefault()
    if (from && through && from > through) {
      setError('The end date must be on or after the start date.')
      return
    }
    setError('')
    setPeriod({ from: from || undefined, through: through || undefined })
  }

  const selected = clinic ? [clinic, ...(comparedClinic ? [comparedClinic] : [])] : []
  return <section className="admin-section admin-records" aria-labelledby="clinic-records-title">
    <header className="admin-section-head">
      <div><h2 id="clinic-records-title">Clinic activity</h2><p>Records received from field teams</p></div>
    </header>
    {clinic ? (
      <>
        <form className="admin-report-controls" onSubmit={applyPeriod}>
          <label>Clinic<select value={clinic.id} onChange={(event) => setSelection(event.target.value)}>
            {clinics.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
          </select></label>
          {clinics.length > 1 && <label>Compare with<select value={comparedClinic?.id ?? ''} onChange={(event) => setComparison(event.target.value)}>
            <option value="">Choose a clinic</option>
            {clinics.filter(({ id }) => id !== clinic.id).map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
          </select></label>}
          <label>From (UTC)<input type="date" value={from} onChange={(event) => setFrom(event.target.value)} /></label>
          <label>Through (UTC)<input type="date" value={through} onChange={(event) => setThrough(event.target.value)} /></label>
          <button className="admin-button admin-button--outline" type="submit">Apply dates</button>
        </form>
        {error && <p className="admin-alert admin-report-error" role="alert">{error}</p>}
        <p className="admin-report-period" role="status">{period.from || period.through
          ? `Reporting period · ${period.from ?? 'Earliest'} through ${period.through ?? 'today'} (UTC)`
          : 'Reporting period · All records'}</p>
        <div className={`admin-report-results${comparedClinic ? ' admin-report-results--compare' : ''}`}>
          {selected.map((entry) => <RecordTotals key={JSON.stringify([entry.id, refreshedAt, period.from, period.through])}
            clinic={entry} uid={uid} onDenied={onDenied} {...period} />)}
        </div>
      </>
    ) : <p className="admin-empty">No clinics have been assigned.</p>}
  </section>
}

function RecordTotals({ clinic, uid, onDenied, from, through }: RecordAccess & ReportingPeriod & { clinic: AdminClinic }) {
  const result = useActivity({ uid, clinicId: clinic.id, onDenied, from, through })
  return <section className="admin-report-clinic" aria-label={`${clinic.name} activity`}>
    <h3>{clinic.name}</h3>
    {!result || typeof result === 'string'
      ? <p className="admin-records-state" role="status">{result ?? 'Loading clinic activity…'}</p>
      : <>
        <ul className="admin-record-metrics" role="list">
          {metrics.map(({ key, label, icon, tone }) => <li key={key}>
            <span className={`admin-stat-icon admin-tone-${tone}`}><Icon name={icon} size={18} /></span>
            <span><strong>{result[key].toLocaleString()}</strong><small>{label}</small></span>
          </li>)}
        </ul>
        {result.countsDiffer && <p className="admin-records-state" role="status">Firestore and district database totals differ for this period.</p>}
        <div className="admin-report-sources">
          {result.stores.map((store) => (
            <div key={store.source}>
              <strong>{sourceLabel[store.source]}{result.source === store.source ? ' · Shown above' : ''}</strong>
              {store.status === 'unavailable' ? <span>Couldn’t check this source</span> : <>
                {result.source !== store.source && <span>{metrics.map(({ key, label }) => `${label} ${store.counts[key].toLocaleString()}`).join(' · ')}</span>}
                <span>Latest accepted record · {acceptedAt(store.lastAcceptedAt)}</span>
              </>}
            </div>
          ))}
          <small>Checked {acceptedAt(result.checkedAt)}</small>
        </div>
      </>}
  </section>
}

export function ClinicFreshness({ clinicId, uid, onDenied }: RecordAccess & { clinicId: string }) {
  const result = useActivity({ clinicId, uid, onDenied })
  if (!result) return <p className="admin-freshness" role="status">Checking field activity…</p>
  if (typeof result === 'string') return <p className="admin-freshness">Activity unavailable</p>
  const latest = result.stores.flatMap((store) => store.status === 'ok' && store.lastAcceptedAt ? [store.lastAcceptedAt] : []).sort().at(-1) ?? null
  const days = latest ? Math.max(0, Math.floor((Date.parse(result.checkedAt) - Date.parse(latest)) / 86_400_000)) : NaN
  return <div className="admin-freshness">
    <strong>Latest accepted record</strong>
    <span>{acceptedAt(latest)}</span>
    {Number.isFinite(days) && <span>{days === 0 ? 'Within the last day' : `${days} ${days === 1 ? 'day' : 'days'} ago`}</span>}
    {result.stores.some((store) => store.status === 'unavailable') && <span>One source couldn’t be checked</span>}
  </div>
}
