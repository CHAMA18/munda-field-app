import { useApp, useCounts } from '../store'
import { TAB_GROUPS, TABS } from './TabBar'
import { t } from '../lib/i18n'
import { Icon } from './Icon'
import { useDrawerDismissal } from './useDrawerDismissal'
import type { Tab } from '../App'

/**
 * The device's section menu.
 *
 * A 360px bar cannot carry six labelled tabs without shrinking every label to
 * the point where it is read rather than recognised. Below 900px the bar keeps
 * the four the round reaches for — dashboard, today, referrals, sync — and this
 * drawer holds all six, grouped as the desk sidebar groups them, with the same
 * counts beside them.
 */

export function NavDrawer({
  open,
  tab,
  onChange,
  onClose,
}: {
  open: boolean
  tab: Tab
  onChange: (tab: Tab) => void
  onClose: () => void
}) {
  const counts = useCounts()
  const language = useApp((state) => state.language)
  const theme = useApp((state) => state.theme)
  const setTheme = useApp((state) => state.setTheme)
  const signOut = useApp((state) => state.signOut)
  const { closeRef, dialogRef } = useDrawerDismissal(open, onClose)

  if (!open) return null

  const remaining = Math.max(counts.total - counts.completed, 0)
  const badge: Partial<Record<Tab, number>> = {
    today: remaining,
    referrals: counts.referralsQueued + counts.opinionsPending,
    sync: counts.waiting,
  }

  return (
    <>
      <button className="drawer-scrim" tabIndex={-1} lang={language} aria-label={t(language, 'nav.closeSections')} onClick={onClose} />
      <aside ref={dialogRef} className="drawer" role="dialog" aria-modal="true" lang={language} aria-label={t(language, 'nav.sections')}>
        <div className="drawer-head">
          <p className="drawer-title">{t(language, 'nav.sections')}</p>
          <button ref={closeRef} className="icon-btn" onClick={onClose} aria-label={t(language, 'nav.closeSections')}>
            <Icon name="close" size={16} />
          </button>
        </div>

        <nav className="drawer-nav">
          {TAB_GROUPS.map((group) => (
            <div className="drawer-group" key={group.label}>
              <p className="drawer-group-label">{t(language, group.label)}</p>
              {group.ids.map((id) => {
                const entry = TABS.find((row) => row.id === id)
                if (!entry) return null
                const count = badge[id] ?? 0
                return (
                  <button
                    key={id}
                    className={`drawer-link${tab === id ? ' drawer-link--on' : ''}`}
                    onClick={() => {
                      onChange(id)
                      onClose()
                    }}
                    aria-current={tab === id ? 'page' : undefined}
                  >
                    <span className="drawer-link-icon">
                      <Icon name={entry.icon} size={18} />
                    </span>
                    <span className="drawer-link-label">{t(language, entry.label)}</span>
                    {count > 0 && (
                      <span className="drawer-badge">
                        <span aria-hidden="true">{count}</span>
                        <span className="sr-only" lang="en">
                          {id === 'today'
                            ? `${count} still to visit`
                            : id === 'referrals'
                              ? `${count} open in the clinic queue`
                              : `${count} waiting to send`}
                        </span>
                      </span>
                    )}
                  </button>
                )
              })}
            </div>
          ))}
        </nav>

        {/* The device's own controls: the desk rail has these in its footer,
            so the drawer carries them here instead of a sixth tab. */}
        <div className="drawer-account">
          <p className="drawer-group-label">This device</p>
          <button
            type="button"
            className="drawer-link"
            aria-pressed={theme === 'dark'}
            onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
          >
            <span className="drawer-link-icon">
              <Icon name={theme === 'dark' ? 'sun' : 'moon'} size={18} />
            </span>
            <span className="drawer-link-label">{theme === 'dark' ? 'Light mode' : 'Dark mode'}</span>
          </button>
          <button
            type="button"
            className="drawer-link drawer-link--signout"
            onClick={() => {
              onClose()
              signOut()
            }}
          >
            <span className="drawer-link-icon">
              <Icon name="logout" size={18} />
            </span>
            <span className="drawer-link-label">Sign out</span>
          </button>
        </div>
      </aside>
    </>
  )
}
