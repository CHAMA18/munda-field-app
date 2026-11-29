import { useEffect, useState } from 'react'
import type { AdminAuditEvent, AdminClinic } from '../lib/admin'
import { fetchAdminAudit } from '../lib/admin'
import { currentIdToken } from '../lib/firebase'
import { AccessError } from '../lib/access'
import { roleLabel } from './AccountDialog'

const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })

export function AccessHistory({ uid, clinics, refreshedAt, onDenied }: {
  uid: string; clinics: AdminClinic[]; refreshedAt: string; onDenied: (message: string) => void
}) {
  const [before, setBefore] = useState<number>()
  const [state, setState] = useState<AdminAuditEvent[] | string | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    setState(null)
    async function load() {
      try {
        const token = await currentIdToken(uid)
        if (controller.signal.aborted) return
        if (!token) throw new AccessError(401, 'Sign in again to view access history.')
        const { events } = await fetchAdminAudit(token, before, controller.signal)
        if (!controller.signal.aborted) setState(events)
      } catch (cause) {
        if (controller.signal.aborted) return
        const error = cause instanceof Error ? cause.message : 'Access history is unavailable.'
        if (cause instanceof AccessError && [401, 403].includes(cause.status)) onDenied(error)
        else setState(error)
      }
    }
    void load()
    return () => controller.abort()
  }, [before, refreshedAt, uid, onDenied])

  function describe(snapshot: AdminAuditEvent['before']) {
    if (!snapshot) return 'No district account'
    const assignments = snapshot.clinicIds.map((id) => clinics.find((clinic) => clinic.id === id)?.name ?? id)
    return `${snapshot.name} · ${roleLabel[snapshot.role]} · ${snapshot.active ? 'Active' : 'Access off'} · ${assignments.join(', ')}`
  }

  return <>
    <header className="admin-page-head"><h1>Access history</h1><p>Changes to accounts within your clinic scope.</p></header>
    <section className="admin-section" aria-label="Access history entries">
      {!Array.isArray(state) ? <p className="admin-empty" role="status">{state ?? 'Loading access history…'}</p> : (
        <>
          {state.length === 0 ? <p className="admin-empty">No access changes on this page.</p> : <ul className="admin-audit-list">
            {state.map((event) => <li key={event.id}>
              <div className="admin-audit-heading">
                <div><strong>{event.after.name}</strong><small>{event.email}</small></div>
                <time dateTime={event.at}>{dateTime.format(new Date(event.at))}</time>
              </div>
              <p>Changed by {event.actor.name} ({event.actor.email})</p>
              <dl className="admin-review"><div><dt>Before</dt><dd>{describe(event.before)}</dd></div><div><dt>After</dt><dd>{describe(event.after)}</dd></div></dl>
            </li>)}
          </ul>}
          <div className="admin-table-foot">
            {before && <button type="button" className="admin-button admin-button--outline" onClick={() => setBefore(undefined)}>Latest changes</button>}
            {state.length === 25 && <button type="button" className="admin-button admin-button--outline" onClick={() => setBefore(state.at(-1)?.id)}>Older changes</button>}
          </div>
        </>
      )}
    </section>
  </>
}
