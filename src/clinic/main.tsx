import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '../fonts.css'
import '../styles.css'
import './clinic.css'
import { ClinicInbox } from './ClinicInbox'
import { registerOfflineShell } from '../lib/offline'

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
