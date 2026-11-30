import { useState } from 'react'
import { Icon, type IconName } from '../components/Icon'
import { readThemePreference, useDocumentTheme, useSharedThemePreference, type Theme } from '../lib/theme'

const themes: { value: Theme; label: string; icon: IconName }[] = [
  { value: 'light', label: 'Light', icon: 'sun' },
  { value: 'dark', label: 'Dark', icon: 'moon' },
  { value: 'auto', label: 'Auto', icon: 'auto' },
]

/**
 * Light, dark or follow the system. Controlled when a parent owns the theme
 * (the workspace does, so its drawer toggle and this switch cannot disagree),
 * uncontrolled on the sign-in gate where it is the only control.
 */
export function Appearance({ theme: controlled, onTheme }: { theme?: Theme; onTheme?: (theme: Theme) => void } = {}) {
  const [own, setOwn] = useState<Theme>(() => readThemePreference() ?? 'light')
  const theme = controlled ?? own
  const setTheme = onTheme ?? setOwn
  useDocumentTheme(theme)
  useSharedThemePreference(setTheme)
  return <div className="admin-appearance" role="group" aria-label="Appearance">
    {themes.map(({ value, label, icon }) => (
      <button type="button" key={value} aria-pressed={theme === value} aria-label={label} title={label} onClick={() => setTheme(value)}>
        <Icon name={icon} size={15} />
      </button>
    ))}
  </div>
}
