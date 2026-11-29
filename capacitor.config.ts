import type { CapacitorConfig } from '@capacitor/cli'

/**
 * The installed Android and iOS apps are the same field app (`app.html`),
 * bundled into the binary instead of served by the district origin.
 *
 * `native/www` is its own build output (`vite build --mode native` +
 * `scripts/prepare-native.mjs`), so the web deployment in `dist` is untouched.
 *
 * `appId` is the bundle id for both stores. It is deliberately not the package
 * in `google-services.json` (`com.stackone.io`): that file registers an
 * unrelated Android app with the Firebase project. This build talks to Firebase
 * through the web SDK, so it needs an authorised web origin, not a native app
 * registration. Register `health.munda.field` in the Firebase console only if a
 * native Firebase SDK is added later.
 */
const config: CapacitorConfig = {
  appId: 'health.munda.field',
  appName: 'Munda',
  webDir: 'native/www',
  backgroundColor: '#FBF4E8',
  android: { path: 'native/android' },
  ios: { path: 'native/ios' },
  plugins: {
    SplashScreen: {
      launchShowDuration: 400,
      backgroundColor: '#F4E8D3',
      androidScaleType: 'CENTER_CROP',
      splashFullScreen: true,
    },
    // app.html removes viewport-fit=cover in Android's WebView so Capacitor
    // applies the system-bar and keyboard insets to the native view.
    SystemBars: { insetsHandling: 'native' },
    // Below Android 15 the status bar still takes a colour; without this it is
    // the theme's default grey, not the app's paper. Android 15+ ignores it and
    // the app paints under the bar instead (see src/styles.css).
    StatusBar: {
      overlaysWebView: false,
      style: 'LIGHT',
      backgroundColor: '#FBF4E8',
    },
  },
}

export default config
