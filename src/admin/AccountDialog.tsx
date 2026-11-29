import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Icon } from '../components/Icon'
import type { AdminChange, AdminClinic, AdminManager, AdminPerson } from '../lib/admin'

type Role = 'admin' | AdminPerson['role']
type TargetAccount = AdminManager & { role: Role }
export type AccountDialogTarget = { mode: 'edit' | 'access'; account: TargetAccount } | { mode: 'new' }

export const roleLabel = { admin: 'District administrator', clinic: 'Clinic staff', worker: 'Field worker' }

export function AccountDialog({ target, clinics, error, stale, saving, onCancel, onRefresh, onConfirm }: {
  target: AccountDialogTarget; clinics: AdminClinic[]; error: string; stale: boolean; saving: boolean
  onCancel: () => void; onRefresh: () => void; onConfirm: (change: AdminChange) => void
}) {
  const initial = target.mode === 'new' ? null : target.account
  const [email, setEmail] = useState(initial?.email ?? '')
  const [name, setName] = useState(initial?.name ?? '')
  const [role, setRole] = useState<Role>(initial?.role ?? 'worker')
  const [scope, setScope] = useState(initial?.clinicIds ?? (clinics[0] ? [clinics[0].id] : []))
  const [review, setReview] = useState(target.mode === 'access')
  const dialog = useRef<HTMLDialogElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  const alert = useRef<HTMLParagraphElement>(null)
  const [formError, setFormError] = useState('')
  const clinicNames = (ids: string[]) => ids.map((id) => clinics.find((clinic) => clinic.id === id)?.name ?? id).join(', ')
  const switchingOff = target.mode === 'access' && target.account.active

  useEffect(() => {
    const element = dialog.current
    const previous = document.activeElement
    element?.showModal()
    return () => {
      element?.close()
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus()
      if (document.activeElement === document.body) document.querySelector<HTMLElement>('#admin-main')?.focus()
    }
  }, [])
  useEffect(() => {
    if (review) cancel.current?.focus()
  }, [review])
  useEffect(() => {
    if (error || formError) alert.current?.focus()
  }, [error, formError])

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (saving || stale) return
    if (target.mode === 'access') {
      onConfirm({ operation: 'access', email, active: !target.account.active, expectedRevision: target.account.revision })
      return
    }
    if (!name.trim() || !scope.length) {
      setFormError('Enter a name and select at least one clinic.')
      return
    }
    if (!review) {
      setFormError('')
      setReview(true)
      return
    }
    onConfirm({ operation: 'save', email, name, role, clinicIds: scope, expectedRevision: initial?.revision ?? null })
  }

  const title = target.mode === 'access' ? (switchingOff ? 'Switch off access?' : 'Restore access?')
    : review ? 'Review roster change' : target.mode === 'new' ? 'Add a person' : 'Edit assignment'

  return <dialog ref={dialog} className="admin-dialog" aria-labelledby="admin-dialog-title" onCancel={(event) => {
    event.preventDefault()
    if (!saving) onCancel()
  }}>
    <span className={`admin-stat-icon ${switchingOff ? 'admin-tone-clay' : 'admin-tone-green'}`}><Icon name={switchingOff ? 'lock' : 'shield'} size={21} /></span>
    <h2 id="admin-dialog-title">{title}</h2>
    <form onSubmit={submit} aria-busy={saving}>
      {review ? (
        <dl className="admin-review">
          <div><dt>Account</dt><dd>{name} · {email}</dd></div>
          <div><dt>Role</dt><dd>{roleLabel[role]}</dd></div>
          {initial && target.mode === 'edit' && <div><dt>Current clinics</dt><dd>{clinicNames(initial.clinicIds)}</dd></div>}
          <div><dt>{target.mode === 'edit' ? 'Proposed clinics' : 'Affected clinics'}</dt><dd>{clinicNames(scope)}</dd></div>
        </dl>
      ) : (
        <div className="admin-account-fields">
          <label>District email<input type="email" value={email} onChange={(event) => setEmail(event.target.value)} readOnly={!!initial} required maxLength={254} /></label>
          <label>Full name<input value={name} onChange={(event) => setName(event.target.value)} required maxLength={120} /></label>
          {initial ? <p>{roleLabel[role]}</p> : <label>Role<select value={role} onChange={(event) => {
            setRole(event.target.value as Role)
            setScope(scope.slice(0, 1))
          }}>
            <option value="worker">Field worker</option><option value="clinic">Clinic staff</option><option value="admin">District administrator</option>
          </select></label>}
          {role === 'admin' ? <fieldset>
            <legend>Assigned clinics</legend>
            {clinics.map(({ id, name }) => <label className="admin-checkbox" key={id}>
              <input type="checkbox" checked={scope.includes(id)} onChange={(event) => setScope(event.target.checked ? [...scope, id] : scope.filter((item) => item !== id))} /> {name}
            </label>)}
          </fieldset> : <label>Assigned clinic<select value={scope[0] ?? ''} required onChange={(event) => setScope([event.target.value])}>
            {clinics.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
          </select></label>}
        </div>
      )}
      {review && target.mode === 'new' && <p>The person signs in with a verified Firebase account at this email.</p>}
      {review && target.mode === 'edit' && <p>People who change clinic assignments need to sign in again.</p>}
      {review && target.mode === 'edit' && role === 'worker' && initial?.clinicIds[0] !== scope[0] &&
        <p>Ask the worker to sync their current round before saving. Their existing records stay with the original clinic.</p>}
      {review && target.mode === 'access' && <p>{switchingOff ? 'The district will refuse their next online request.' : 'They’ll need to sign in again to use the district.'}</p>}
      {(error || formError) && <p className="admin-alert" ref={alert} tabIndex={-1} role="alert">{error || formError}</p>}
      <div className="admin-dialog-actions">
        <button ref={cancel} className="admin-button admin-button--outline" type="button" aria-disabled={saving} onClick={() => { if (!saving) onCancel() }}>Cancel</button>
        {review && target.mode !== 'access' && !stale && <button className="admin-button admin-button--outline" type="button" aria-disabled={saving} onClick={() => { if (!saving) setReview(false) }}>Back</button>}
        {stale ? <button className="admin-button admin-button--primary" type="button" onClick={onRefresh}>Refresh roster</button>
          : <button className={`admin-button ${switchingOff ? 'admin-button--danger' : 'admin-button--primary'}`} type="submit" aria-disabled={saving}>
            {saving ? 'Saving…' : !review ? 'Review change' : target.mode !== 'access' ? 'Save roster change' : switchingOff ? 'Switch off access' : 'Restore access'}
          </button>}
      </div>
    </form>
  </dialog>
}
