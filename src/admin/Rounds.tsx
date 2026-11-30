import { useEffect, useRef, useState } from 'react'
import { AccessError } from '../lib/access'
import {
  fetchAdminRounds,
  fetchDistrictRound,
  fetchDistrictRoundHistory,
  fetchDistrictRounds,
  restoreDistrictRound,
  saveDistrictRound,
  type DistrictRound,
  type DistrictWorkerRound,
  type RoundPush,
  type RoundRevisionSummary,
} from '../lib/admin'
import { currentIdToken } from '../lib/firebase'
import { validateRound } from '../lib/round'
import type { RoundShape } from '../lib/roundDiff'
import { RoundImportPanel } from '../components/RoundImportPanel'
import { relative } from '../lib/time'

/**
 * District-side round desk: every worker in the administrator's clinics, the
 * round they hold, whether their device has downloaded it, and a file import
 * that goes through the same validator the clinic desk uses.
 *
 * The list of pushes at the bottom is the audit trail: round writes are not
 * account changes, so they are kept as round revisions rather than folded into
 * the access history.
 */
export function Rounds({ uid, onDenied }: {
  uid: string
  onDenied: (message: string) => void
}) {
  const [workers, setWorkers] = useState<DistrictWorkerRound[] | string | null>(null)
  const [pushes, setPushes] = useState<RoundPush[]>([])
  const [picked, setPicked] = useState('')
  const [round, setRound] = useState<DistrictRound | null>(null)
  const [draft, setDraft] = useState<RoundShape | null>(null)
  const [revisions, setRevisions] = useState<RoundRevisionSummary[]>([])
  const [busy, setBusy] = useState<'load' | 'push' | 'restore' | null>(null)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const request = useRef<AbortController | null>(null)

  const fail = (cause: unknown) => {
    const text = cause instanceof Error ? cause.message : 'The round desk is unavailable.'
    if (cause instanceof AccessError && [401, 403].includes(cause.status)) onDenied(text)
    else setError(text)
  }

  const loadList = async () => {
    const token = await currentIdToken(uid)
    if (!token) throw new AccessError(401, 'Sign in again to open the round desk.')
    const controller = new AbortController()
    request.current = controller
    const [list, audit] = await Promise.all([
      fetchDistrictRounds(token, controller.signal),
      fetchAdminRounds(token, controller.signal),
    ])
    setWorkers(list.workers)
    setPushes(audit.pushes)
    return token
  }

  useEffect(() => {
    loadList().catch((cause) => {
      if (request.current?.signal.aborted) return
      const text = cause instanceof Error ? cause.message : 'The round desk is unavailable.'
      if (cause instanceof AccessError && [401, 403].includes(cause.status)) onDenied(text)
      else setWorkers(text)
    })
    return () => request.current?.abort()
  }, [uid])

  const choose = async (workerId: string) => {
    setPicked(workerId)
    setRound(null)
    setDraft(null)
    setRevisions([])
    setError('')
    setMessage('')
    if (!workerId) return
    setBusy('load')
    try {
      const token = await currentIdToken(uid)
      if (!token) throw new AccessError(401, 'Sign in again to open the round desk.')
      const [next, history] = await Promise.all([
        fetchDistrictRound(token, workerId),
        fetchDistrictRoundHistory(token, workerId),
      ])
      setRound(next)
      setRevisions(history.revisions)
    } catch (cause) {
      fail(cause)
    } finally {
      setBusy(null)
    }
  }

  const push = async () => {
    if (!round || !draft) return
    const validated = validateRound(draft)
    if (!validated.ok) return setError(validated.error)
    setBusy('push')
    setError('')
    setMessage('')
    try {
      const token = await currentIdToken(uid)
      if (!token) throw new AccessError(401, 'Sign in again to push a round.')
      await saveDistrictRound(token, round.workerId, {
        households: validated.households,
        schedule: validated.schedule,
        expectedUpdatedAt: round.updatedAt,
      })
      await choose(round.workerId)
      await loadList()
      setMessage('Round pushed. The device downloads it at its next sync.')
    } catch (cause) {
      fail(cause)
    } finally {
      setBusy(null)
    }
  }

  const restore = async (revision: RoundRevisionSummary) => {
    if (!round) return
    if (!window.confirm(`Restore round #${revision.revision} for ${round.workerName}? The current round stays in the history.`)) return
    setBusy('restore')
    setError('')
    setMessage('')
    try {
      const token = await currentIdToken(uid)
      if (!token) throw new AccessError(401, 'Sign in again to restore a round.')
      await restoreDistrictRound(token, round.workerId, revision.revision, round.updatedAt)
      await choose(round.workerId)
      await loadList()
      setMessage(`Restored round #${revision.revision}.`)
    } catch (cause) {
      fail(cause)
    } finally {
      setBusy(null)
    }
  }

  const current = round ? draft ?? { households: round.households, schedule: round.schedule } : null
  const downloaded = round?.lastDownload && round.updatedAt && round.lastDownload.roundUpdatedAt === round.updatedAt

  return (
    <>
      <header className="admin-page-head">
        <h1>Rounds</h1>
        <p>Push a round from a file for any worker in your clinics, and check what reached the device.</p>
      </header>

      {error && <div className="admin-alert" role="alert">{error}</div>}
      {message && <div className="admin-feedback" role="status">{message}</div>}

      <section className="admin-section admin-people" aria-label="Field workers">
        <div className="admin-section-head"><div><h2>Field workers</h2><p>Round status for each device.</p></div></div>
        {typeof workers === 'string' ? <p className="admin-empty" role="status">{workers}</p>
          : !workers ? <p className="admin-empty" role="status">Loading workers…</p>
          : workers.length === 0 ? <p className="admin-empty">No field workers are assigned to your clinics.</p>
          : (
            <div className="admin-table-wrap">
              <table>
                <thead>
                  <tr><th scope="col">Worker</th><th scope="col">Clinic</th><th scope="col">Round</th><th scope="col">Device</th><th scope="col"><span className="admin-sr">Open</span></th></tr>
                </thead>
                <tbody>
                  {workers.map((worker) => {
                    const reached = worker.roundUpdatedAt && worker.downloadedRoundAt === worker.roundUpdatedAt
                    return (
                      <tr key={worker.workerId}>
                        <th scope="row">
                          <div className="admin-person">
                            <span className="admin-avatar admin-tone-green">{worker.name.slice(0, 2).toUpperCase()}</span>
                            <span><strong>{worker.name}</strong><small>{worker.email}</small></span>
                          </div>
                        </th>
                        <td>{worker.clinicName}</td>
                        <td>{worker.roundUpdatedAt ? `${worker.households} households · ${worker.visits} visits` : 'No round yet'}</td>
                        <td>
                          <span className={`admin-status ${reached ? 'admin-tone-green' : 'admin-tone-clay'}`}>
                            <i />
                            {!worker.roundUpdatedAt ? 'Nothing to download'
                              : reached ? `Downloaded ${worker.lastDownloadAt ? relative(worker.lastDownloadAt) : ''}`
                              : 'Not downloaded since the last change'}
                          </span>
                        </td>
                        <td>
                          <button className="admin-button admin-button--outline admin-row-action" type="button"
                            aria-pressed={picked === worker.workerId}
                            onClick={() => void choose(worker.workerId)}>
                            Open round
                          </button>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
      </section>

      {picked && (
        <section className="admin-section" aria-label="Worker round">
          <div className="admin-section-head">
            <div>
              <h2>{round?.workerName ?? 'Loading round…'}</h2>
              <p>
                {round?.updatedAt
                  ? `Last saved ${relative(round.updatedAt)}${round.updatedBy ? ` by ${round.updatedBy}` : ''}.`
                  : 'No round has been saved for this worker yet.'}
              </p>
            </div>
          </div>

          {round && current && (
            <>
              <p className={`round-delivery ${downloaded ? 'round-delivery--ok' : 'round-delivery--pending'}`}>
                {!round.updatedAt ? 'Nothing to download yet.'
                  : downloaded ? `Downloaded to the device ${relative(round.lastDownload!.at)}.`
                  : `Not downloaded since the last change${round.lastDownload ? ` · the device last fetched ${relative(round.lastDownload.at)}` : ''}.`}
              </p>

              <RoundImportPanel
                current={current}
                fileStem={round.workerName.toLowerCase().replace(/\s+/g, '-')}
                disabled={busy !== null}
                onApply={(next) => {
                  setDraft(next)
                  setMessage('')
                }}
              />

              {draft && (
                <p className="round-hint">The desk now holds the imported round. Push it to replace what the device downloads.</p>
              )}
              <button className="admin-button admin-button--primary" type="button"
                disabled={!draft || busy !== null} onClick={() => void push()}>
                {busy === 'push' ? 'Pushing…' : 'Push round'}
              </button>

              {revisions.length > 0 && (
                <details className="round-import">
                  <summary>Earlier rounds ({revisions.length})</summary>
                  <ul className="round-history">
                    {revisions.map((revision) => {
                      const isCurrent = revision.at === round.updatedAt
                      return (
                        <li key={revision.revision}>
                          <span>
                            <strong>#{revision.revision}</strong>{' '}
                            {revision.action === 'restore' ? 'restored' : 'saved'} · {revision.households} households ·{' '}
                            {revision.visits} visits
                            <em>{revision.by} · {relative(revision.at)}</em>
                          </span>
                          <button className="admin-button admin-button--outline" type="button"
                            disabled={isCurrent || busy !== null} onClick={() => void restore(revision)}>
                            {isCurrent ? 'Current' : 'Restore'}
                          </button>
                        </li>
                      )
                    })}
                  </ul>
                </details>
              )}
            </>
          )}
        </section>
      )}

      <section className="admin-section" aria-label="Recent round pushes">
        <div className="admin-section-head"><div><h2>Recent round pushes</h2><p>Who wrote which round, across your clinics.</p></div></div>
        {pushes.length === 0 ? <p className="admin-empty">No rounds have been pushed in your clinics yet.</p> : (
          <ul className="admin-audit-list">
            {pushes.slice(0, 15).map((push) => (
              <li key={`${push.clinicId}-${push.workerId}-${push.revision}`}>
                <div className="admin-audit-heading">
                  <div><strong>{push.workerId}</strong><small>{push.clinicId} · {push.households} households · {push.visits} visits</small></div>
                  <time dateTime={push.at}>{relative(push.at)}</time>
                </div>
                <p>{push.action === 'restore' ? 'Restored' : 'Saved'} by {push.by}</p>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  )
}
