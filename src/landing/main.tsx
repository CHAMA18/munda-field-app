import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '../fonts.css'
import './landing.css'
import Landing from './Landing'
import { registerOfflineShell } from '../lib/offline'

// Opening the landing page once is enough for it to reopen with no signal.
registerOfflineShell()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Landing />
  </StrictMode>,
)

// Web SDK loads after first paint; the page does not wait for analytics.
void import('../lib/firebase')
  .then(({ initFirebase }) => initFirebase('landing'))
  .catch(() => {})
