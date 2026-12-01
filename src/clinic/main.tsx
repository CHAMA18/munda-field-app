import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '../fonts.css'
import '../styles.css'
import './clinic.css'
import '../design.css'
import { ClinicInbox } from './ClinicInbox'
import { registerOfflineShell } from '../lib/offline'
import { CLINIC_PHONE_MAX_WIDTH, initDeviceKind } from '../lib/device'

// The desk header and tab bar fit well below 900px; only a real device (the
// installed app or a touch-only screen) drops them.
initDeviceKind(CLINIC_PHONE_MAX_WIDTH)

// The desk's queue still needs signal; the shell itself opens and says so.
registerOfflineShell()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ClinicInbox />
  </StrictMode>,
)

// Web SDK loads after first paint; the desk does not wait for analytics.
void import('../lib/firebase')
  .then(({ initFirebase }) => initFirebase('clinic'))
  .catch(() => {})
