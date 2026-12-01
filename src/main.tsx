import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './fonts.css'
import './styles.css'
import './design.css'
import App from './App'
import { registerOfflineShell } from './lib/offline'
import { initNativeShell } from './lib/native'
import { initDeviceKind } from './lib/device'

// Device or web, once for the whole app; the stylesheets read `data-device`.
// Set before the first render so a device never paints the desk layout.
initDeviceKind()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)

// Status bar, launch image and safe areas: a no-op in the browser build.
initNativeShell()

// Web SDK loads after first paint; the offline shell does not wait for it.
void import('./lib/firebase')
  .then(({ initFirebase }) => initFirebase('field'))
  .catch(() => {})

// One shell per surface; see src/lib/offline.ts. The field app is the reason it
// exists, but registering the same worker here keeps app.html, the landing page
// and the clinic desk consistent about what is cached.
registerOfflineShell()
