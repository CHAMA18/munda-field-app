import { Icon } from '../components/Icon'
import { useDrawerDismissal } from '../components/useDrawerDismissal'
import { t, type Locale } from '../lib/i18n'
import type { Theme } from '../lib/theme'

export type ClinicTab = 'referrals' | 'escalations' | 'handover' | 'setup'

/**
 * The device's section menu for the clinic desk.
 *
 * The desk is used at the clinic gate on a handheld, where the header wraps and
 * the section row sits below the counters. This drawer puts the four sections
 * one thumb-reach from the top, with the same open counts the row shows.
 */
export function ClinicNavDrawer({
  open,
  tab,
  onTab,
  onClose,
  referrals,
  escalations,
  language,
  theme,
  onTheme,
  onLock,
  onSignOut,
}: {
  open: boolean
  tab: ClinicTab
  onTab: (tab: ClinicTab) => void
  onClose: () => void
  referrals: number
  escalations: number
  language: Locale
  theme: Theme
  onTheme: (theme: Theme) => void
  onLock: () => void
  onSignOut: () => void
}) {
  const { closeRef, dialogRef } = useDrawerDismissal(open, onClose)

  if (!open) return null

  const entries: { id: ClinicTab; label: string; icon: Parameters<typeof Icon>[0]['name']; count?: number }[] = [
    { id: 'referrals', label: t(language, 'nav.referrals'), icon: 'list', count: referrals },
    { id: 'escalations', label: t(language, 'clinic.secondOpinions'), icon: 'message', count: escalations },
    { id: 'handover', label: 'Shift handover', icon: 'clock' },
  ]

  const link = (entry: typeof entries[number]) => (
    <button
      key={entry.id}
      type="button"
      className={`drawer-link${tab === entry.id ? ' drawer-link--on' : ''}`}
      aria-current={tab === entry.id ? 'page' : undefined}
      onClick={() => {
        onTab(entry.id)
        onClose()
      }}
    >
      <span className="drawer-link-icon">
        <Icon name={entry.icon} size={18} />
      </span>
      <span className="drawer-link-label">{entry.label}</span>
      {entry.count ? <span className="drawer-badge">{entry.count}</span> : null}
    </button>
  )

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
          <div className="drawer-group">
            <p className="drawer-group-label">{t(language, 'clinic.queues')}</p>
            {entries.map(link)}
          </div>
          <div className="drawer-group">
            <p className="drawer-group-label">Setup</p>
            <button
              type="button"
              className={`drawer-link${tab === 'setup' ? ' drawer-link--on' : ''}`}
              aria-current={tab === 'setup' ? 'page' : undefined}
              onClick={() => {
                onTab('setup')
                onClose()
              }}
            >
              <span className="drawer-link-icon">
                <Icon name="user" size={18} />
              </span>
              <span className="drawer-link-label">{t(language, 'clinic.team')}</span>
            </button>
          </div>

          {/* Same two controls as the field app's drawer, so the two apps are
              operated the same way. */}
          <div className="drawer-account">
            <p className="drawer-group-label">This device</p>
            <button
              type="button"
              className="drawer-link"
              aria-pressed={theme === 'dark'}
              onClick={() => onTheme(theme === 'dark' ? 'light' : 'dark')}
            >
              <span className="drawer-link-icon">
                <Icon name={theme === 'dark' ? 'sun' : 'moon'} size={18} />
              </span>
              <span className="drawer-link-label">{theme === 'dark' ? 'Light mode' : 'Dark mode'}</span>
            </button>
            <button
              type="button"
              className="drawer-link"
              onClick={() => {
                onClose()
                onLock()
              }}
            >
              <span className="drawer-link-icon">
                <Icon name="lock" size={18} />
              </span>
              <span className="drawer-link-label">Lock now</span>
            </button>
            <button
              type="button"
              className="drawer-link drawer-link--signout"
              onClick={() => {
                onClose()
                onSignOut()
              }}
            >
              <span className="drawer-link-icon">
                <Icon name="logout" size={18} />
              </span>
              <span className="drawer-link-label">{t(language, 'common.signOut')}</span>
            </button>
          </div>
        </nav>
      </aside>
    </>
  )
}
