import { useApp, useCounts } from '../store'
import { t, type MessageKey } from '../lib/i18n'
import { Icon, type IconName } from './Icon'
import type { Tab } from '../App'

export const TABS: { id: Tab; label: MessageKey; icon: IconName }[] = [
  { id: 'dash', label: 'nav.dashboard', icon: 'grid' },
  { id: 'today', label: 'nav.today', icon: 'list' },
  { id: 'referrals', label: 'nav.referrals', icon: 'refer' },
  { id: 'sync', label: 'nav.sync', icon: 'sync' },
  { id: 'pack', label: 'nav.pack', icon: 'book' },
  { id: 'profile', label: 'nav.profile', icon: 'user' },
]

export const TAB_GROUPS: { label: MessageKey; ids: Tab[] }[] = [
  { label: 'nav.work', ids: ['dash', 'today', 'referrals'] },
  { label: 'nav.device', ids: ['sync', 'pack'] },
  { label: 'nav.account', ids: ['profile'] },
]

export function TabBar({ tab, onChange }: { tab: Tab; onChange: (tab: Tab) => void }) {
  const counts = useCounts()
  const language = useApp((state) => state.language)

  return (
    <nav className="tabbar" lang={language} aria-label={t(language, 'nav.sections')}>
      {TABS.map((entry) => (
        <button
          key={entry.id}
          data-tab={entry.id}
          className={`tab${tab === entry.id ? ' tab--on' : ''}`}
          onClick={() => onChange(entry.id)}
          aria-current={tab === entry.id ? 'page' : undefined}
        >
          <span className="tab-icon">
            <Icon name={entry.icon} size={20} />
            {entry.id === 'sync' && counts.waiting > 0 && (
              <span className="tab-badge">{counts.waiting}</span>
            )}
          </span>
          {t(language, entry.label)}
        </button>
      ))}
    </nav>
  )
}
