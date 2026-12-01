import { Icon } from '../components/Icon'
import { t, type Locale } from '../lib/i18n'
import type { ClinicTab } from './ClinicNavDrawer'

/**
 * The desk's sections as a rail beside the queue.
 *
 * At the gate the desk is a handheld and the drawer holds these; on a screen
 * with room to spare the same four sections stay visible, so the queue never
 * hides behind a menu.
 */
export function ClinicSidebar({
  tab,
  onTab,
  referrals,
  escalations,
  language,
}: {
  tab: ClinicTab
  onTab: (tab: ClinicTab) => void
  referrals: number
  escalations: number
  language: Locale
}) {
  const entries: { id: ClinicTab; label: string; icon: Parameters<typeof Icon>[0]['name']; count?: number }[] = [
    { id: 'referrals', label: t(language, 'nav.referrals'), icon: 'list', count: referrals },
    { id: 'escalations', label: t(language, 'clinic.secondOpinions'), icon: 'message', count: escalations },
    { id: 'handover', label: 'Shift handover', icon: 'clock' },
    { id: 'setup', label: t(language, 'clinic.team'), icon: 'user' },
  ]

  return (
    <aside className="clinic-sidebar" lang={language} aria-label={t(language, 'nav.sections')}>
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
    </aside>
  )
}
