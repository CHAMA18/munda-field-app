# Android and iOS

The field worker's app (`app.html`) also ships as a native shell for Android and
iOS, built with [Capacitor](https://capacitorjs.com). The landing page and the
clinic desk stay web-only surfaces: the installed app is the phone in the
household, so it contains the round, the pack, the vault and the sync queue.

The native project does not fork the app. It builds the same source with
`vite build --mode native`, puts only the field app in the bundle, and wraps it
in a WebView. Everything above `src/lib/native.ts` is shared with the browser.

```
capacitor.config.ts     app id, bundle name, splash and system-bar behaviour
src/lib/native.ts       what differs when installed (status bar, safe areas, no worker)
native/android/         the Android Studio project
native/ios/             the Xcode project (Swift Package Manager, no CocoaPods)
native/www/             the built field app that gets copied into both (gitignored)
native/assets/          icon and splash source PNGs
scripts/prepare-native.mjs    finishes the native bundle
scripts/native-assets.mjs     renders the icon and launch images from the brand mark
```

## Commands

```bash
bun run native:build   # build the field app into native/www
bun run native:sync    # build, then `cap sync` into both projects
bun run native:assets  # re-render icons/splash and fan them out to both projects
bun run android        # sync, then open the Android project
bun run ios            # sync, then open the iOS project
```

Run `bun run native:sync` after any change to the app; opening a project without
it runs the previous bundle.

## Required configuration

The installed app is served from its own bundle (`https://localhost` on Android,
`capacitor://localhost` on iOS), so it has no district API of its own. Two
build-time values point it at the real one:

| Variable | What it does |
| --- | --- |
| `VITE_API_BASE` | Origin of the deployed district. Every `/api/…` call is sent here (`districtUrl()` in `src/lib/api.ts`). |
| `VITE_APP_ORIGIN` | Origin of the hosted app, used in Firebase verification and password-reset links. |

Put them in `.env.native` (gitignored) or export them for the build:

```bash
VITE_API_BASE=https://your-district.example.org \
VITE_APP_ORIGIN=https://your-app.example.org \
bun run native:sync
```

`native:build` prints a warning when `VITE_API_BASE` is unset. A new installation
must reach `/api/session` to confirm the field worker role before enrolling the
phone. A previously authorized worker can unlock their own encrypted vault offline.

**CORS.** The district is now a different origin from the app, so
`src/server/app.ts` answers preflights for `https://localhost` and
`capacitor://localhost` and leaves every other origin without CORS headers. Auth
is a bearer token, never a cookie, so the allowlist is not the security
boundary. The web build is served by the district itself, so it is unaffected.
Deploy that API change before testing a native build against it.

**App Check.** The district can require App Check on `/api/sync`, and its
provider is reCAPTCHA Enterprise — a web provider. Confirm it attests from the
WebView's origin before setting `APP_CHECK_REQUIRED=1`, or the installed app's
sync is refused while the browser build keeps working.

**Firebase.** The app talks to Firebase through the web SDK, so it needs an
authorised web origin, not a native app registration: `localhost` is authorised
by default, which covers both WebView origins, and email/password sign-in works.
`appId` is `health.munda.field`; it is deliberately not the package in
`google-services.json` (`com.stackone.io`, an unrelated Android app in the same
project). Register the bundle id in the Firebase console only if a native
Firebase SDK is added later.

## Native Google sign-in

### How it works

```
Google Sign-In SDK (iOS) / Credential Manager (Android)
        │  account picker, native
        ▼
Google ID token
        │  GoogleAuthProvider.credential(idToken)
        ▼
Firebase web SDK signInWithCredential  ──►  the same session email/password makes
        │
        ▼
/app the district already trusts: watchAuthUser, the passcode vault, currentIdToken()
```

The exchange deliberately happens in the **web** SDK already in the app. That
keeps one session shape, one persistence model and one token source, so the
district Worker keeps verifying an ordinary Firebase ID token and nothing on the
server changes. No native Firebase SDK and no `google-services.json` for this
bundle id are involved. The native HTTP work comes from
`@capgo/capacitor-social-login` (AndroidX Credential Manager on Android, the
Google Sign-In SDK on iOS).

Code: `src/lib/nativeGoogle.ts` (picker + token), and `signInWithGoogle` in
`src/lib/firebase.ts` (credential exchange, error messages). Signing out also
calls `SocialLogin.logout` so the next tap cannot silently reuse the account.

### Console setup (once per project)

1. **Firebase console → Authentication → Sign-in method → Google → Enable.**
2. **Google Cloud console → APIs & Services → Credentials**, in the *same*
   project as Firebase (`munda-bbe80`). Three OAuth client ids are involved:

   | Client | Where it goes |
   | --- | --- |
   | **Web client** (exists already for Firebase) | `VITE_GOOGLE_WEB_CLIENT_ID`. Android's Credential Manager uses it as the server client id, and it is the audience Firebase checks. |
   | **Android client** | Create one with package `health.munda.field` and the SHA-1 of the signing key. Debug: `keytool -list -v -keystore ~/.android/debug.keystore -alias androiddebugkey -storepass android -keypass android`. Release: also add the Play App Signing SHA-1. |
   | **iOS client** | `VITE_GOOGLE_IOS_CLIENT_ID`, plus its reversed form as a URL scheme (below). |

   The package name is `health.munda.field` — **not** `com.stackone.io` from
the repo's `google-services.json`, which is an unrelated Android app in the same
Firebase project.

3. **iOS `Info.plist`** (`native/ios/App/App/Info.plist`), so Google can return
to the app:

   ```xml
   <key>GIDClientID</key>
   <string>YOUR_IOS_CLIENT_ID</string>
   <key>CFBundleURLTypes</key>
   <array>
     <dict>
       <key>CFBundleURLSchemes</key>
       <array>
         <string>com.googleusercontent.apps.YOUR_IOS_CLIENT_ID</string>
       </array>
     </dict>
   </array>
   ```

   The scheme is the client id reversed, without the `.apps.googleusercontent.com`
   suffix (for `123-abc.apps.googleusercontent.com` it is
   `com.googleusercontent.apps.123-abc`).

4. **Build with the ids** in `.env.native` or the shell:

   ```bash
   VITE_GOOGLE_WEB_CLIENT_ID=123-abc.apps.googleusercontent.com \
   VITE_GOOGLE_IOS_CLIENT_ID=456-def.apps.googleusercontent.com \
   bun run native:sync
   ```

A build without `VITE_GOOGLE_WEB_CLIENT_ID` still works for email/password; the
Google button answers "not set up in this build" instead of doing nothing.
Android devices need Google Play services, and the emulator image must include
them for the picker to appear.

## What differs when installed

- **No service worker.** The bundle is already on the device; registering the
  web shell would only risk serving a shell older than the binary
  (`src/lib/offline.ts`).
- **Google sign-in runs natively.** Google refuses OAuth inside an embedded
  WebView (`disallowed_useragent`), so the installed app opens the platform's
  own account picker and exchanges the Google ID token through the Firebase web
  SDK (`signInWithCredential`). Email/password stays the primary path; Google is
  the secondary button, and setup is below.
- **System bars and safe areas.** `app.html` removes `viewport-fit=cover` when
  the Android bridge is present, so Capacitor pads the native WebView for the
  bars, cutouts, and keyboard. This also covers newer WebViews that expose zero
  CSS insets while drawing behind the bars. On iOS, the stylesheet uses
  `env(safe-area-inset-*)`. `src/lib/native.ts` follows the theme for the status
  bar icons and hides the launch image after the first frame.
- **Hardware back is routed by the app.** Android's back button closes an open
  referral or second-opinion sheet, then the visit sheet, then returns to the
  tab you came from, and only exits at the dashboard. `src/lib/back.ts` keeps a
  stack of handlers that layers register while on screen; `src/lib/native.ts`
  falls back to `App.exitApp()` when none claims the press.
- **Backups are off** on Android (`allowBackup="false"`): the encrypted vault and
  its salt belong to the phone. iOS declares `ITSAppUsesNonExemptEncryption`
  false, since the app only uses HTTPS and standard AES.

## Icons and launch images

`native/assets/*.png` are rendered from `public/brand/mark.svg` by
`scripts/native-assets.mjs` (Chromium via Playwright) and then fanned out by
`@capacitor/assets` into the Android mipmaps, the iOS asset catalogue and the
night-mode launch images. Edit the mark, then run `bun run native:assets`.

## Building for a store

Nothing here is signed. Both projects open with Capacitor's defaults:

- **Android** — `native/android`, `applicationId health.munda.field`,
  `versionCode 1` / `versionName "1.0"` in `native/android/app/build.gradle`.
  Requires JDK 21 and the Android SDK (compile SDK 36). Create a release
  keystore in Android Studio, or with `keytool`, and keep it out of the repo.
- **iOS** — `native/ios/App/App.xcworkspace` (or `App.xcodeproj`), bundle id
  `health.munda.field`. Requires Xcode 16+. Set the signing team, then bump
  `MARKETING_VERSION`/`CURRENT_PROJECT_VERSION`.

Both stores also want screenshots and a privacy declaration; the app sends only
the de-identified sync payload (`src/lib/payload.ts`), which is what the
declaration should describe.

## Known limits

- Back steps through tabs in the order visited, capped at 20 entries; it does
  not restore scroll position or form focus within a tab.
- The vault's passcode is still four digits, as documented in the README; the
  installed app does not yet use the device keystore, which is the next step
  before a real deployment.
- `bun run test:e2e` exercises the browser build only. Even so, its claim — the
  app works with the network cut — is stronger in the native build, where the
  bundle is local and no cache has to survive eviction.
