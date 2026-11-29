import { Capacitor } from '@capacitor/core'
import { runBackHandler } from './back'

/**
 * Differences between the installed app and the browser build.
 *
 * The installed Android and iOS apps bundle the same field app (`app.html`), so
 * everything above this file is unchanged. What differs is the environment:
 *
 * - There is no service worker host: the bundle is already local, so caching it
 *   again only risks serving a shell older than the binary (`offline.ts`).
 * - Android uses Capacitor's native padding for system bars. On iOS the
 *   stylesheet pads by `env(safe-area-inset-*)`.
 * - The district is a different origin (`https://localhost` on Android,
 *   `capacitor://localhost` on iOS), so the API base comes from
 *   `VITE_API_BASE` (see `districtUrl` in `api.ts`).
 */
export const isNativeApp = (): boolean => Capacitor.isNativePlatform()

/** Paint the installed shell in the app's own colours, once, before first paint. */
export function initNativeShell(): void {
  if (!isNativeApp()) return

  document.documentElement.classList.add('cap-native')

  void syncSystemBars()
  // The theme is a document attribute owned by React; follow it rather than
  // duplicating the preference here.
  new MutationObserver(() => void syncSystemBars()).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-theme'],
  })

  // Keep the native launch image up until React has painted its first frame,
  // then hand the screen over. A missing plugin is not worth failing over.
  requestAnimationFrame(() => {
    void import('@capacitor/splash-screen')
      .then(({ SplashScreen }) => SplashScreen.hide())
      .catch(() => {})
  })

  // Android back: close what is open, step back through tabs, and only exit the
  // app when nothing on screen claims the press. See src/lib/back.ts.
  void import('@capacitor/app')
    .then(({ App }) => {
      void App.addListener('backButton', () => {
        if (runBackHandler()) return
        void App.exitApp()
      })
    })
    .catch(() => {
      // Without the plugin, Android's own default (exit) still applies.
    })
}

/** Match the status bar icons and colour to the app's current theme. */
async function syncSystemBars(): Promise<void> {
  const dark = document.documentElement.dataset.theme === 'dark'
  try {
    const { StatusBar, Style } = await import('@capacitor/status-bar')
    // Style.Light is dark text on a light background; Dark is the reverse.
    await StatusBar.setStyle({ style: dark ? Style.Dark : Style.Light })
    if (Capacitor.getPlatform() === 'android') {
      // Older Android versions still let the app set the bar colour.
      await StatusBar.setBackgroundColor({ color: dark ? '#14110D' : '#FBF4E8' })
    }
  } catch {
    // System bar colour is cosmetic; the app works without it.
  }
}
