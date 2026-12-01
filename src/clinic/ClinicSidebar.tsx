import { Icon } from '../components/Icon'
import { Mark } from '../landing/Logo'
import { t, type Locale } from '../lib/i18n'
import type { Theme } from '../lib/theme'
import type { ClinicTab } from './ClinicNavDrawer'

/**
 * The desk's sections as a rail beside the queue.
 *
 * At the gate the desk is a handheld and the drawer holds these; on a screen
 * with room to spare the same four sections stay visible, so the queue never
 * hides behind a menu.
 *
 * The rail is also the desk's identity and its way out: the mark at the top
 * says which product this is, and the foot carries the two controls a nurse
 * reaches for without opening anything — appearance, and signing out.
 */
export function ClinicSidebar({
  tab,
  onTab,
  referrals,
  escalations,
  language,
  theme,
  onTheme,
  onSignOut,
}: {
  tab: ClinicTab
  onTab: (tab: ClinicTab) => void
  referrals: number
  escalations: number
  language: Locale
  theme: Theme
  onTheme: (theme: Theme) => void
  onSignOut: () => void
}) {
  const entries: { id: ClinicTab; label: string; icon: Parameters<typeof Icon>[0]['name']; count?: number }[] = [
    { id: 'referrals', label: t(language, 'nav.referrals'), icon: 'list', count: referrals },
    { id: 'escalations', label: t(language, 'clinic.secondOpinions'), icon: 'message', count: escalations },
    { id: 'handover', label: 'Shift handover', icon: 'clock' },
    { id: 'setup', label: t(language, 'clinic.team'), icon: 'user' },
  ]

  const dark = theme === 'dark'

  return (
    <aside className="clinic-sidebar" lang={language} aria-label={t(language, 'nav.sections')}>
      <div className="clinic-sidebar-brand">
        <Mark size={26} />
        <span className="clinic-sidebar-word">
          Munda<span aria-hidden="true">.</span>
        </span>
      </div>

      <p className="clinic-sidebar-label">{t(language, 'clinic.queues')}</p>
      <nav className="clinic-sidebar-nav">
        {entries.map((entry) => (
          <button
            key={entry.id}
            type="button"
            className={`clinic-sidebar-link${tab === entry.id ? ' on' : ''}`}
            aria-current={tab === entry.id ? 'page' : undefined}
            onClick={() => onTab(entry.id)}
          >
            <Icon name={entry.icon} size={16} />
            <span>{entry.label}</span>
            {entry.count ? <span className="clinic-sidebar-count">{entry.count}</span> : null}
          </button>
        ))}
      </nav>

      <div className="clinic-sidebar-foot">
        {/* One button that names where it goes, exactly like the drawer's. */}
        <button
          type="button"
          className="clinic-sidebar-tool"
          aria-pressed={dark}
          onClick={() => onTheme(dark ? 'light' : 'dark')}
        >
          <Icon name={dark ? 'sun' : 'moon'} size={16} />
          <span>{dark ? 'Light mode' : 'Dark mode'}</span>
        </button>
        <button type="button" className="clinic-sidebar-tool clinic-sidebar-tool--out" onClick={onSignOut}>
          <Icon name="logout" size={16} />
          <span>{t(language, 'common.signOut')}</span>
        </button>
      </div>
    </aside>
  )
}
