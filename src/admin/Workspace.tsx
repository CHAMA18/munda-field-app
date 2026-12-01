import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Icon, type IconName } from '../components/Icon'
import { AccessError } from '../lib/access'
import { createAdminClinic, fetchAdminRoster, saveAdminAccount, updateAdminAccess, type AdminChange, type AdminClinic, type AdminPerson, type AdminRoster } from '../lib/admin'
import { currentIdToken } from '../lib/firebase'
import { Appearance } from './Appearance'
import { Languages } from './Languages'
import { DEFAULT_LOCALE, readDeskLocale, t, writeDeskLocale, type Locale, type MessageKey } from '../lib/i18n'
import { ClinicFreshness, ClinicRecords } from './ClinicRecords'
import { AccountDialog, roleLabel, type AccountDialogTarget } from './AccountDialog'
import { AccessHistory } from './AccessHistory'
import { Rounds } from './Rounds'
import { AssistantChat } from '../components/AssistantChat'
import { AssistantBubble } from '../components/AssistantBubble'
import { AssistantUsage } from './AssistantUsage'
import { useDrawerDismissal } from '../components/useDrawerDismissal'
import { readThemePreference, useDocumentTheme, useSharedThemePreference, type Theme } from '../lib/theme'

type Page = 'overview' | 'people' | 'clinics' | 'rounds' | 'history' | 'assistant' | 'languages'
type Filters = { query: string; clinic: string; role: 'all' | AdminPerson['role']; status: 'all' | 'active' | 'off' }
const emptyFilters: Filters = { query: '', clinic: 'all', role: 'all', status: 'all' }
// A page with no catalogue key yet shows its English label on every desk, the
// same way the round editor does; translating it needs all 22 packs to agree.
const pages: { id: Page; key?: MessageKey; label: string; icon: IconName }[] = [
  { id: 'overview', key: 'nav.overview', label: 'Overview', icon: 'grid' },
  { id: 'people', key: 'nav.people', label: 'People', icon: 'user' },
  { id: 'clinics', key: 'nav.clinics', label: 'Clinics', icon: 'home' },
  { id: 'rounds', label: 'Rounds', icon: 'sync' },
  { id: 'history', key: 'nav.history', label: 'Access history', icon: 'clock' },
  { id: 'assistant', key: 'nav.assistant', label: 'Assistant', icon: 'message' },
  { id: 'languages', key: 'nav.languages', label: 'Languages', icon: 'globe' },
]
const pageSize = 10
const dateFormat = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' })
const timeFormat = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' })
const initials = (name: string) => name.trim().split(/\s+/).slice(0, 2).map((word) => word[0]).join('').toUpperCase()

export function Brand({ language = DEFAULT_LOCALE }: { language?: Locale }) {
  return <a className="admin-brand" href="/">
    <img src="/brand/mark.svg" width="39" height="39" alt="" />
    <span>Munda<small lang={language}>{t(language, 'admin.title')}</small></span>
  </a>
}

type WorkspaceProps = {
  uid: string
  onSignOut: () => void
  onLock: () => void
  onDenied: (message: string) => void
}

export function Workspace({ uid, onSignOut, onLock, onDenied }: WorkspaceProps) {
  const [page, setPage] = useState<Page>('overview')
  // The desk's own reading language. Packs only tint chrome, never clinical text.
  const [language, setLanguage] = useState<Locale>(() => readDeskLocale('admin'))
  const changeLanguage = (next: Locale) => {
    setLanguage(next)
    writeDeskLocale('admin', next)
  }
  // One theme for the workspace: the topbar switch and the drawer row share it,
  // and it is the same stored preference the sign-in screen and other portals use.
  const [theme, setTheme] = useState<Theme>(() => readThemePreference() ?? 'light')
  useDocumentTheme(theme)
  useSharedThemePreference(setTheme)
  const [filters, setFilters] = useState<Filters>(emptyFilters)
  const [data, setData] = useState<AdminRoster | null>(null)
  const [loading, setLoading] = useState(true)
  const [refreshFailed, setRefreshFailed] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [target, setTarget] = useState<AccountDialogTarget | null>(null)
  const [stale, setStale] = useState(false)
  const [saving, setSaving] = useState(false)
  const [drawer, setDrawer] = useState(false)
  const { closeRef: drawerClose, dialogRef: drawerDialog } = useDrawerDismissal(drawer, () => setDrawer(false))
  const request = useRef<AbortController | null>(null)

  const load = useCallback(async () => {
    request.current?.abort()
    const controller = new AbortController()
    request.current = controller
    setLoading(true)
    setError('')
    setRefreshFailed(false)
    try {
      const token = await currentIdToken(uid)
      if (!token) throw new AccessError(401, 'Sign in again to open this workspace.')
      const next = await fetchAdminRoster(token, controller.signal)
      if (!controller.signal.aborted) setData(next)
    } catch (cause) {
      if (controller.signal.aborted) return
      const message = cause instanceof Error ? cause.message : 'The roster could not be loaded.'
      if (cause instanceof AccessError && (cause.status === 401 || cause.status === 403)) {
        onDenied(message)
      } else {
        setRefreshFailed(true)
        setError(message)
      }
    } finally {
      if (!controller.signal.aborted) setLoading(false)
    }
  }, [uid, onDenied])

  useEffect(() => {
    void load()
    return () => request.current?.abort()
  }, [load])

  function showPeople(filter: Partial<Filters> = {}) {
    setFilters({ ...emptyFilters, ...filter })
    setPage('people')
  }

  function openAccount(next: AccountDialogTarget | null) {
    setError('')
    setStale(false)
    setTarget(next)
  }

  async function changeRoster(change: AdminChange) {
    if (!target || !data || saving || loading || refreshFailed) return
    const canUseLegacy = change.operation === 'access' && target.mode === 'access' && target.account.role !== 'admin'
    if (canUseLegacy ? !data.canManageAccess : !data.canEditRoster) return
    setSaving(true)
    setError('')
    setNotice('')
    try {
      const token = await currentIdToken(uid)
      if (!token) throw new AccessError(401, 'Sign in again to change access.')
      if (canUseLegacy && target.mode === 'access' && change.operation === 'access') {
        await updateAdminAccess(token, { ...target.account, clinicId: target.account.clinicIds[0] }, change.active)
      } else {
        await saveAdminAccount(token, change)
      }
      const name = target.mode === 'new' && change.operation === 'save' ? change.name : target.mode !== 'new' ? target.account.name : change.email
      setNotice(change.operation === 'access'
        ? `${name}’s access was ${change.active ? 'restored' : 'switched off'}.`
        : target.mode === 'new' ? `${name} was added to the roster.` : `The roster was updated for ${name}.`)
      setTarget(null)
      await load()
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : 'Access could not be changed.'
      if (cause instanceof AccessError && (cause.status === 401 || cause.status === 403)) {
        onDenied(message)
      } else {
        setError(message)
        setStale(cause instanceof AccessError && cause.status === 409)
      }
    } finally {
      setSaving(false)
    }
  }

  const people = data?.clinics.flatMap((clinic) => clinic.people) ?? []
  const current = pages.find((item) => item.id === page)!
  const canChange = !loading && !saving && !refreshFailed

  return <div className="admin-shell">
    <a className="admin-skip" href="#admin-main">Skip to content</a>
    <aside className="admin-rail">
      <Brand language={language} />
      <nav aria-label="Administration">
        {pages.map(({ id, key, label, icon }) => <button type="button" key={id} aria-current={page === id ? 'page' : undefined} onClick={() => setPage(id)}>
          <Icon name={icon} size={19} /><span lang={language}>{key ? t(language, key) : label}</span>{page === id && <Icon name="chevron" size={15} />}
        </button>)}
      </nav>
      <div className="admin-rail-footer">
        <a href="/clinic.html" lang={language}><Icon name="home" size={18} />{t(language, 'clinic.desk')}<Icon name="refer" size={15} /></a>
        <div className="admin-rail-account">
          <span className="admin-avatar">{data ? initials(data.administrator.name) : <Icon name="user" size={17} />}</span>
          <span><strong>{data?.administrator.name ?? 'Administrator'}</strong><small>District administrator</small></span>
          <button className="admin-icon-button" type="button" lang={language} aria-label={t(language, 'common.signOut')} onClick={onSignOut}><Icon name="logout" size={18} /></button>
        </div>
      </div>
    </aside>

    <div className="admin-body">
      <header className="admin-topbar">
        <button className="admin-menu" type="button" lang={language} aria-label={t(language, 'nav.openSections')}
          aria-expanded={drawer} aria-controls="admin-drawer" onClick={() => setDrawer(true)}>
          <Icon name="menu" size={19} />
        </button>
        <div className="admin-breadcrumb"><Icon name={current.icon} size={18} /><span lang={language}>{current.key ? t(language, current.key) : current.label}</span></div>
        <div className="admin-top-tools">
          <Appearance theme={theme} onTheme={setTheme} />
          <button className="admin-button admin-button--outline" type="button" lang={language} onClick={() => void load()} disabled={loading || saving}>
            <Icon name="sync" size={16} /> {t(language, 'common.refresh')}
          </button>
        </div>
      </header>
      <main id="admin-main" className="admin-content" tabIndex={-1}>
        {error && !target && <div className="admin-alert" role="alert">{error}{refreshFailed && data && ' Showing the last loaded roster.'}</div>}
        {notice && <div className="admin-feedback" role="status"><Icon name="check" size={17} /> {notice}</div>}
        {page === 'rounds' ? <Rounds uid={uid} onDenied={onDenied} /> : page === 'languages' ? <Languages language={language} onChange={changeLanguage} uid={uid} onDenied={onDenied} /> : page === 'assistant' ? <div className="admin-assistant-page">
          <header className="admin-page-head"><h1 lang={language}>{t(language, 'nav.assistant')}</h1></header>
          <AssistantUsage uid={uid} onDenied={onDenied} />
          <AssistantChat surface="admin" uid={uid} onOpenFallback={() => showPeople()} onDenied={onDenied} />
        </div> : !data ? <div className="admin-section admin-empty" role="status">{loading ? 'Loading the district roster…' : 'The district roster is unavailable.'}</div> : <>
          {page === 'overview' && <Overview data={data} people={people} uid={uid} onDenied={onDenied} onPeople={showPeople}
            onClinics={() => setPage('clinics')} onHistory={() => setPage('history')} />}
          {page === 'people' && <People people={people} data={data} filters={filters} setFilters={setFilters} openAccount={openAccount} canChange={canChange} />}
          {page === 'clinics' && <Clinics clinics={data.clinics} uid={uid} refreshedAt={data.generatedAt} onDenied={onDenied} onPeople={showPeople}
            canCreate={data.canEditRoster} onCreated={() => void load()} />}
          {page === 'history' && <AccessHistory clinics={data.clinics} uid={uid} refreshedAt={data.generatedAt} onDenied={onDenied} />}
        </>}
      </main>
    </div>
    {target && data && <AccountDialog target={target} clinics={data.clinics} error={error} stale={stale} saving={saving}
      onCancel={() => openAccount(null)} onRefresh={() => { openAccount(null); void load() }} onConfirm={(change) => void changeRoster(change)} />}
    {drawer && <>
      <button className="admin-drawer-scrim" type="button" tabIndex={-1} lang={language}
        aria-label={t(language, 'nav.closeSections')} onClick={() => setDrawer(false)} />
      <aside id="admin-drawer" ref={drawerDialog} className="admin-drawer" role="dialog" aria-modal="true" lang={language}
        aria-label={t(language, 'nav.sections')}>
        <div className="admin-drawer-head">
          <p className="admin-drawer-title">{t(language, 'nav.sections')}</p>
          <button ref={drawerClose} className="admin-icon-button" type="button"
            aria-label={t(language, 'nav.closeSections')} onClick={() => setDrawer(false)}>
            <Icon name="close" size={17} />
          </button>
        </div>
        <nav className="admin-drawer-nav">
          {pages.map(({ id, key, label, icon }) => <button type="button" key={id} className="admin-drawer-link"
            aria-current={page === id ? 'page' : undefined}
            onClick={() => { setPage(id); setDrawer(false) }}>
            <Icon name={icon} size={19} /><span lang={language}>{key ? t(language, key) : label}</span>
            {page === id && <Icon name="chevron" size={15} />}
          </button>)}
        </nav>
        <div className="admin-drawer-foot">
          <div className="admin-drawer-account">
            <p className="admin-drawer-title">This device</p>
            <button
              type="button"
              className="admin-drawer-link"
              aria-pressed={theme === 'dark'}
              onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
            >
              <Icon name={theme === 'dark' ? 'sun' : 'moon'} size={19} />
              <span>{theme === 'dark' ? 'Light mode' : 'Dark mode'}</span>
            </button>
            <button
              type="button"
              className="admin-drawer-link"
              onClick={() => {
                setDrawer(false)
                onLock()
              }}
            >
              <Icon name="lock" size={19} />
              <span>Lock now</span>
            </button>
            <button
              type="button"
              className="admin-drawer-link admin-drawer-link--signout"
              onClick={() => {
                setDrawer(false)
                onSignOut()
              }}
            >
              <Icon name="logout" size={19} />
              <span lang={language}>{t(language, 'common.signOut')}</span>
            </button>
          </div>
          <a className="admin-drawer-link" href="/clinic.html" lang={language}>
            <Icon name="home" size={19} />{t(language, 'clinic.desk')}<Icon name="refer" size={15} />
          </a>
        </div>
      </aside>
    </>}
    <AssistantBubble surface="admin" uid={uid} onOpenFallback={() => showPeople()} onDenied={onDenied} />
  </div>
}

function Overview({ data, people, uid, onDenied, onPeople, onClinics, onHistory }: {
  data: AdminRoster; people: AdminPerson[]; uid: string; onDenied: (message: string) => void
  onPeople: (filter?: Partial<Filters>) => void; onClinics: () => void; onHistory: () => void
}) {
  const active = people.filter((person) => person.active).length
  const recent = people.filter((person) => person.updatedAt).sort((a, b) => b.updatedAt!.localeCompare(a.updatedAt!)).slice(0, 4)
  const metrics: { label: string; value: number; icon: IconName; tone: string; go: () => void }[] = [
    { label: 'Clinics', value: data.clinics.length, icon: 'home', tone: 'green', go: onClinics },
    { label: 'People', value: people.length, icon: 'user', tone: 'sky', go: () => onPeople() },
    { label: 'Active access', value: active, icon: 'shield', tone: 'green', go: () => onPeople({ status: 'active' }) },
    { label: 'Access off', value: people.length - active, icon: 'lock', tone: 'clay', go: () => onPeople({ status: 'off' }) },
  ]
  return <>
    <section className="admin-hero">
      <div className="admin-hero-copy">
        <h1>District overview</h1>
        <p>Review clinic activity and manage staff access across your district.</p>
        <button type="button" className="admin-button admin-button--primary" onClick={() => onPeople()}>Manage people <Icon name="refer" size={16} /></button>
      </div>
      <div className="admin-hero-art" aria-hidden="true"><div className="admin-hero-orbit"><img src="/brand/mark.svg" alt="" /></div></div>
    </section>
    <div className="admin-metrics" aria-label="District totals">
      {metrics.map((metric) => <button type="button" className="admin-stat" key={metric.label} onClick={metric.go}>
        <span className={`admin-stat-icon admin-tone-${metric.tone}`}><Icon name={metric.icon} size={19} /></span>
        <span><strong>{metric.value.toLocaleString()}</strong><small>{metric.label}</small></span>
        <Icon name="chevron" size={15} />
      </button>)}
    </div>
    <div className="admin-assistant-overview"><AssistantChat surface="admin" uid={uid} onOpenFallback={() => onPeople()} onDenied={onDenied} /></div>
    <ClinicRecords clinics={data.clinics} uid={uid} refreshedAt={data.generatedAt} onDenied={onDenied} />
    <div className="admin-overview-grid">
      <section className="admin-section">
        <SectionHead title="Clinic directory" caption="Staff access by clinic" action={<button type="button" className="admin-button admin-button--outline" onClick={onClinics}>View clinics <Icon name="chevron" size={15} /></button>} />
        {data.clinics.length === 0 ? <p className="admin-empty">No clinics have been assigned.</p> : (
          <div className="admin-directory">
            {data.clinics.slice(0, 5).map((clinic) => <button type="button" key={clinic.id} onClick={() => onPeople({ clinic: clinic.id })}>
              <span className="admin-clinic-icon"><Icon name="home" size={18} /></span>
              <span className="admin-directory-name"><strong>{clinic.name}</strong><small>{clinic.people.length} {clinic.people.length === 1 ? 'person' : 'people'}</small></span>
              <Coverage people={clinic.people} />
              <Icon name="chevron" size={16} />
            </button>)}
          </div>
        )}
      </section>
      <section className="admin-section">
        <SectionHead title="Roster updates" caption="Latest update per staff account"
          action={data.canEditRoster && <button type="button" className="admin-button admin-button--outline" onClick={onHistory}>View history</button>} />
        {recent.length === 0 ? <p className="admin-empty">No roster updates have been recorded.</p> : (
          <ul className="admin-activity">
            {recent.map((person) => <li key={person.email}>
              <span className={`admin-activity-icon ${person.active ? 'admin-tone-green' : 'admin-tone-clay'}`}><Icon name={person.active ? 'check' : 'lock'} size={15} /></span>
              <span><strong>{person.name}</strong><small>{person.active ? 'Active access' : 'Access off'} · {dateFormat.format(new Date(person.updatedAt!))}</small></span>
            </li>)}
          </ul>
        )}
        <div className="admin-section-foot"><Icon name="clock" size={14} /> Roster loaded at {timeFormat.format(new Date(data.generatedAt))}</div>
      </section>
    </div>
  </>
}

function SectionHead({ title, caption, action }: { title: string; caption: string; action?: ReactNode }) {
  return <header className="admin-section-head"><div><h2>{title}</h2><p>{caption}</p></div>{action}</header>
}

function Coverage({ people }: { people: AdminPerson[] }) {
  const active = people.filter((person) => person.active).length
  return <span className="admin-coverage">
    <span><i style={{ width: `${people.length ? 100 * active / people.length : 0}%` }} /></span>
    <small>{active} active</small>
  </span>
}

function Clinics({ clinics, uid, refreshedAt, onDenied, onPeople, canCreate, onCreated }: {
  clinics: AdminClinic[]; uid: string; refreshedAt: string; onDenied: (message: string) => void
  onPeople: (filter: Partial<Filters>) => void; canCreate: boolean; onCreated: () => void
}) {
  const [position, setPosition] = useState(0)
  const [creating, setCreating] = useState(false)
  const [name, setName] = useState('')
  const [clinicId, setClinicId] = useState('')
  const [formError, setFormError] = useState('')
  const [saving, setSaving] = useState(false)
  const pageSize = 6
  const last = Math.max(0, Math.ceil(clinics.length / pageSize) - 1)
  const current = Math.min(last, position)

  /** A clinic is opened before it has staff, so it needs no account. */
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (saving) return
    if (name.trim().length < 2) {
      setFormError('Give the clinic a name.')
      return
    }
    setSaving(true)
    setFormError('')
    try {
      const token = await currentIdToken(uid)
      if (!token) throw new AccessError(401, 'Sign in again to add a clinic.')
      await createAdminClinic(token, { name: name.trim(), id: clinicId.trim() || undefined })
      setName('')
      setClinicId('')
      setCreating(false)
      onCreated()
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : 'The clinic could not be saved.'
      if (cause instanceof AccessError && (cause.status === 401 || cause.status === 403)) onDenied(message)
      else setFormError(message)
    } finally {
      setSaving(false)
    }
  }

  return <>
    <header className="admin-page-head"><div><h1>Clinics</h1><p>Review staffing and identify clinics that may need a follow-up.</p></div>
      {canCreate && <button className="admin-button admin-button--primary" type="button" aria-expanded={creating}
        onClick={() => { setCreating((open) => !open); setFormError('') }}>
        <Icon name={creating ? 'close' : 'plus'} size={16} /> {creating ? 'Close' : 'New clinic'}
      </button>}
    </header>
    {creating && canCreate && <form className="admin-section admin-clinic-new" onSubmit={submit} aria-busy={saving}>
      <h2>New clinic</h2>
      <p>Opened in the directory first. Add its staff in People once they have accounts.</p>
      <div className="admin-account-fields">
        <label>Clinic name<input value={name} onChange={(event) => setName(event.target.value)} required maxLength={80} autoFocus /></label>
        <label>Clinic id <span className="admin-hint">optional · lowercase, dashes</span>
          <input value={clinicId} onChange={(event) => setClinicId(event.target.value)} maxLength={48} placeholder="Made from the name" />
        </label>
      </div>
      {formError && <p className="admin-alert" role="alert">{formError}</p>}
      <div className="admin-dialog-actions">
        <button className="admin-button admin-button--outline" type="button" aria-disabled={saving}
          onClick={() => { if (!saving) { setCreating(false); setFormError('') } }}>Cancel</button>
        <button className="admin-button admin-button--primary" type="submit" aria-disabled={saving}>{saving ? 'Saving…' : 'Create clinic'}</button>
      </div>
    </form>}
    <div className="admin-clinic-grid">
      {clinics.slice(current * pageSize, (current + 1) * pageSize).map((clinic) => <section key={clinic.id} className="admin-section admin-clinic-card">
        <span className="admin-clinic-icon"><Icon name="home" size={23} /></span>
        <h2>{clinic.name}</h2>
        <dl><div><dt>Field workers</dt><dd>{clinic.people.filter((person) => person.role === 'worker').length}</dd></div><div><dt>Clinic staff</dt><dd>{clinic.people.filter((person) => person.role === 'clinic').length}</dd></div></dl>
        <Coverage people={clinic.people} />
        <ClinicFreshness key={refreshedAt} uid={uid} clinicId={clinic.id} onDenied={onDenied} />
        <button className="admin-button admin-button--outline" type="button" onClick={() => onPeople({ clinic: clinic.id })}>View people <Icon name="refer" size={16} /></button>
      </section>)}
      {!clinics.length && <p className="admin-empty">No clinics have been assigned.</p>}
    </div>
    {last > 0 && <div className="admin-table-foot">
      <button className="admin-button admin-button--outline" type="button" disabled={current === 0} onClick={() => setPosition(current - 1)}>Previous clinics</button>
      <span>Page {current + 1} of {last + 1}</span>
      <button className="admin-button admin-button--outline" type="button" disabled={current === last} onClick={() => setPosition(current + 1)}>Next clinics</button>
    </div>}
  </>
}

function People({ people, data, filters, setFilters, openAccount, canChange }: {
  people: AdminPerson[]; data: AdminRoster; filters: Filters; setFilters: (next: Filters) => void
  openAccount: (target: AccountDialogTarget) => void; canChange: boolean
}) {
  const { clinics, canManageAccess, canEditRoster } = data
  const [position, setPosition] = useState(0)
  const query = filters.query.trim().toLowerCase()
  const matches = people.filter((person) => (
    (filters.clinic === 'all' || filters.clinic === person.clinicId) &&
    (filters.role === 'all' || filters.role === person.role) &&
    (filters.status === 'all' || person.active === (filters.status === 'active')) &&
    (!query || `${person.name} ${person.email}`.toLowerCase().includes(query))
  )).sort((a, b) => a.name.localeCompare(b.name))
  const last = Math.max(0, Math.ceil(matches.length / pageSize) - 1)
  const current = Math.min(position, last)
  const start = current * pageSize
  const update = (filter: Partial<Filters>) => { setFilters({ ...filters, ...filter }); setPosition(0) }
  const hasFilters = query || filters.clinic !== 'all' || filters.role !== 'all' || filters.status !== 'all'

  return <>
    <header className="admin-page-head admin-page-actions"><div><h1>People</h1><p>Review clinic assignments and account access.</p></div>
      {canEditRoster && <button type="button" className="admin-button admin-button--primary" disabled={!canChange} onClick={() => openAccount({ mode: 'new' })}><Icon name="plus" size={16} /> Add person</button>}
    </header>
    {!canManageAccess && <div className="admin-feedback"><Icon name="lock" size={17} /> This deployment manages access through the configured district roster.</div>}
    <section className="admin-section admin-people">
      <div className="admin-filters">
        <label className="admin-search"><Icon name="search" size={18} /><span className="admin-sr">Search by name or email</span>
          <input type="search" placeholder="Search name or email" value={filters.query} onChange={(event) => update({ query: event.target.value })} />
        </label>
        <label><span className="admin-sr">Clinic</span><select value={filters.clinic} onChange={(event) => update({ clinic: event.target.value })}>
          <option value="all">All clinics</option>{clinics.map((clinic) => <option key={clinic.id} value={clinic.id}>{clinic.name}</option>)}
        </select></label>
        <label><span className="admin-sr">Role</span><select value={filters.role} onChange={(event) => update({ role: event.target.value as Filters['role'] })}>
          <option value="all">All roles</option><option value="worker">Field workers</option><option value="clinic">Clinic staff</option>
        </select></label>
        <label><span className="admin-sr">Access status</span><select value={filters.status} onChange={(event) => update({ status: event.target.value as Filters['status'] })}>
          <option value="all">All access</option><option value="active">Active</option><option value="off">Switched off</option>
        </select></label>
        {hasFilters && <button className="admin-button admin-button--quiet" type="button" onClick={() => update(emptyFilters)}>Clear</button>}
      </div>
      {!matches.length ? <p className="admin-empty">{people.length ? 'No people match these filters.' : 'No staff are listed in the assigned clinics.'}</p> : (
        <div className="admin-table-wrap"><table>
          <caption className="admin-sr">District staff accounts</caption>
          <thead><tr><th scope="col">Person</th><th scope="col">Clinic</th><th scope="col">Role</th><th scope="col">Access</th>{canManageAccess && <th scope="col"><span className="admin-sr">Actions</span></th>}</tr></thead>
          <tbody>{matches.slice(start, start + pageSize).map((person) => <tr key={person.email}>
            <th scope="row"><div className="admin-person"><span className={`admin-avatar ${person.role === 'clinic' ? 'admin-tone-sky' : 'admin-tone-green'}`}>{initials(person.name)}</span><span><strong>{person.name}</strong><small>{person.email}</small></span></div></th>
            <td>{person.clinicName}</td><td>{roleLabel[person.role]}</td>
            <td><span className={`admin-status ${person.active ? 'admin-tone-green' : 'admin-tone-clay'}`}><i />{person.active ? 'Active' : 'Switched off'}</span></td>
            {canManageAccess && <td><div className="admin-person-actions">
              {canEditRoster && <button className="admin-button admin-button--outline admin-row-action" type="button" disabled={!canChange}
                onClick={() => openAccount({ mode: 'edit', account: { ...person, clinicIds: [person.clinicId] } })} aria-label={`Edit assignment for ${person.name}`}>Edit</button>}
              <button className="admin-button admin-button--outline admin-row-action" type="button" disabled={!canChange}
                onClick={() => openAccount({ mode: 'access', account: { ...person, clinicIds: [person.clinicId] } })} aria-label={`Manage access for ${person.name}`}>Access</button>
            </div></td>}
          </tr>)}</tbody>
        </table></div>
      )}
      <div className="admin-table-foot">
        <span role="status">{matches.length ? `${start + 1}–${Math.min(start + pageSize, matches.length)} of ${matches.length}` : '0'} {matches.length === 1 ? 'person' : 'people'}</span>
        {last > 0 && <div className="admin-pagination">
          <button className="admin-icon-button" type="button" aria-label="Previous page" disabled={current === 0} onClick={() => setPosition(current - 1)}><Icon name="back" size={17} /></button>
          <span>{current + 1} / {last + 1}</span>
          <button className="admin-icon-button" type="button" aria-label="Next page" disabled={current === last} onClick={() => setPosition(current + 1)}><Icon name="refer" size={17} /></button>
        </div>}
      </div>
    </section>
    <section className="admin-section admin-admin-list">
      <SectionHead title="District administrators" caption="Accounts whose clinic assignments you can manage" />
      <ul className="admin-audit-list">
        {data.administrators.map((account) => <li key={account.email}>
          <div className="admin-audit-heading">
            <div><strong>{account.name}</strong><small>{account.email}</small></div>
            <span className={`admin-status ${account.active ? 'admin-tone-green' : 'admin-tone-clay'}`}>{account.active ? 'Active' : 'Switched off'}</span>
          </div>
          <p>{account.clinicIds.map((id) => clinics.find((clinic) => clinic.id === id)?.name ?? id).join(', ')}</p>
          {canEditRoster && <div className="admin-person-actions">
            <button className="admin-button admin-button--outline" type="button" disabled={!canChange}
              onClick={() => openAccount({ mode: 'edit', account: { ...account, role: 'admin' } })}>Edit clinics<span className="admin-sr"> for {account.name}</span></button>
            <button className="admin-button admin-button--outline" type="button" disabled={!canChange}
              onClick={() => openAccount({ mode: 'access', account: { ...account, role: 'admin' } })}>Manage access<span className="admin-sr"> for {account.name}</span></button>
          </div>}
        </li>)}
      </ul>
    </section>
  </>
}
