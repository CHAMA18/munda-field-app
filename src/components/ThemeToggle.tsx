import { useApp, type Theme } from '../store'
import { Icon, type IconName } from './Icon'

const OPTIONS: { value: Theme; label: string; icon: IconName }[] = [
  { value: 'light', label: 'Light', icon: 'sun' },
  { value: 'dark', label: 'Dark', icon: 'moon' },
  { value: 'auto', label: 'Auto', icon: 'auto' },
]

/**
 * Appearance switch, shared by the desktop sidebar and the Pack tab. Compact
 * renders the icon-only version the sidebar footer uses; the labelled one stays
 * on the Pack tab, where preferences live.
 */
export function ThemeToggle({
  className = '',
  compact = false,
}: {
  className?: string
  compact?: boolean
}) {
  const theme = useApp((state) => state.theme)
  const setTheme = useApp((state) => state.setTheme)

  return (
    <div
      className={`theme-toggle${compact ? ' theme-toggle--compact' : ''} ${className}`.trim()}
      role="group"
      aria-label="Appearance"
    >
      {OPTIONS.map((option) => (
        <button
          key={option.value}
          className={theme === option.value ? 'on' : ''}
          onClick={() => setTheme(option.value)}
          aria-pressed={theme === option.value}
          aria-label={option.label}
          title={option.label}
        >
          <Icon name={option.icon} size={14} />
          {compact ? <span className="sr-only">{option.label}</span> : option.label}
        </button>
      ))}
    </div>
  )
}
