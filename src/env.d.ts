interface ImportMetaEnv {
  /** The deployed district origin, for the installed apps. See `districtUrl`. */
  readonly VITE_API_BASE?: string
  /** The hosted app origin, used in verification and reset links. */
  readonly VITE_APP_ORIGIN?: string
  readonly VITE_FIREBASE_APPCHECK_SITE_KEY?: string
  readonly VITE_FIREBASE_APPCHECK_DEBUG_TOKEN?: string
  readonly VITE_E2E?: string
  /** OAuth web client id of the Firebase project, for native Google sign-in. */
  readonly VITE_GOOGLE_WEB_CLIENT_ID?: string
  /** OAuth iOS client id, for native Google sign-in on iOS. */
  readonly VITE_GOOGLE_IOS_CLIENT_ID?: string
}

/** Project identity injected at build time from `google-services.json` (see vite.config.ts). */
declare const __FIREBASE_NATIVE__: {
  projectNumber: string
  projectId: string
  storageBucket: string
}

/** Auth Emulator configuration in the loopback-only demo dev server. */
declare const __MUNDA_DEMO_AUTH__: { origin: string; projectId: string } | null

declare module '@touchcastllc/napster-companion-api/styles'
