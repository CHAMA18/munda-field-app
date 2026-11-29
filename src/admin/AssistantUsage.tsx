import { useEffect, useState } from 'react'
import { Icon } from '../components/Icon'
import { AccessError } from '../lib/access'
import { fetchAssistantSessionUsage, type AssistantSessionUsage } from '../lib/admin'
import { currentIdToken } from '../lib/firebase'

const timeFormat = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' })
const roleLabel = { admin: 'District administrator', worker: 'Field worker', clinic: 'Clinic staff' }

/**
 * Today's Napster spend, read from the district database the proxy writes to.
 * The allowance is per account and resets at midnight, so this is the panel an
 * administrator checks before a heavy round day — not a per-message meter.
 */
export function AssistantUsage({ uid, onDenied }: { uid: string; onDenied: (message: string) => void }) {
  const [data, setData] = useState<AssistantSessionUsage | null>(null)
  const [note, setNote] = useState('')
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    void (async () => {
      try {
        const token = await currentIdToken(uid)
        if (!token) throw new AccessError(401, 'Sign in again to see assistant usage.')
        const next = await fetchAssistantSessionUsage(token, controller.signal)
        if (!controller.signal.aborted) {
          setData(next)
          setNote('')
        }
      } catch (cause) {
        if (controller.signal.aborted) return
        const message = cause instanceof Error ? cause.message : 'Assistant usage could not be loaded.'
        if (cause instanceof AccessError && (cause.status === 401 || cause.status === 403)) onDenied(message)
        else setNote(message)
      } finally {
        if (!controller.signal.aborted) setLoading(false)
      }
    })()
    return () => controller.abort()
  }, [uid, onDenied])

  return <section className="admin-section admin-usage">
    <header className="admin-section-head">
      <div><h2>Assistant sessions today</h2><p>Napster sessions used per account · resets at midnight</p></div>
      {data && data.total > 0 && <span className="admin-status admin-tone-green"><i />{data.total} used</span>}
    </header>
    {note ? <p className="admin-empty">{note}</p>
      : !data ? <p className="admin-empty" role="status">{loading ? 'Loading session usage…' : 'Session usage is unavailable.'}</p>
      : data.accounts.length === 0 ? <p className="admin-empty">No assistant sessions have been opened today.</p>
      : <ul className="admin-activity">
        {data.accounts.map((row) => {
          const full = row.used >= data.limit
          return <li key={row.email}>
            <span className="admin-activity-icon admin-tone-sky"><Icon name="message" size={15} /></span>
            <span className="admin-usage-who">
              <strong>{row.name}</strong>
              <small>{roleLabel[row.role]} · {row.lastAt ? `last at ${timeFormat.format(new Date(row.lastAt))}` : 'today'}</small>
            </span>
            <span className={`admin-coverage${full ? ' admin-usage-full' : ''}`}>
              <span><i style={{ width: `${Math.min(100, Math.max(2, 100 * row.used / data.limit))}%` }} /></span>
              <small>{row.used} / {data.limit}</small>
            </span>
          </li>
        })}
      </ul>}
    <div className="admin-section-foot">
      <Icon name="clock" size={14} />
      {data ? `${data.total} ${data.total === 1 ? 'session' : 'sessions'} today · ${data.limit} per account per day` : 'Session usage is counted per account, per day.'}
    </div>
  </section>
}
