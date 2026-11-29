import { useEffect } from 'react'

export type Theme = 'light' | 'dark' | 'auto'
const storageKey = 'munda-theme'
const systemScheme = '(prefers-color-scheme: dark)'

export function readThemePreference(): Theme | null {
  try {
    const theme = window.localStorage.getItem(storageKey)
    return theme === 'light' || theme === 'dark' || theme === 'auto' ? theme : null
  } catch {
    return null
  }
}

export function useDocumentTheme(theme: Theme) {
  useEffect(() => {
    try {
      window.localStorage.setItem(storageKey, theme)
    } catch {
      // The current page can still apply the theme when storage is disabled.
    }
    const query = window.matchMedia(systemScheme)
    function apply() {
      const resolved = theme === 'auto' ? (query.matches ? 'dark' : 'light') : theme
      document.documentElement.dataset.theme = resolved
      document.querySelector('meta[name="theme-color"]')
        ?.setAttribute('content', resolved === 'dark' ? '#14110D' : '#FBF4E8')
    }
    apply()
    if (theme !== 'auto') return
    query.addEventListener('change', apply)
    return () => query.removeEventListener('change', apply)
  }, [theme])
}

export function useSharedThemePreference(setTheme: (theme: Theme) => void) {
  useEffect(() => {
    const update = (event: StorageEvent) => {
      if (event.key === storageKey) setTheme(readThemePreference() ?? 'light')
    }
    window.addEventListener('storage', update)
    return () => window.removeEventListener('storage', update)
  }, [setTheme])
}
