import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '../fonts.css'
import '../theme.css'
import '../auth.css'
import './admin.css'
import '../design.css'
import { AdminApp } from './AdminApp'
import { ADMIN_PHONE_MAX_WIDTH, initDeviceKind } from '../lib/device'

// The rail still fits below the field app's breakpoint; only a real device
// (installed app or a touch-only screen) drops it at desk widths.
initDeviceKind(ADMIN_PHONE_MAX_WIDTH)

createRoot(document.getElementById('root')!).render(<StrictMode><AdminApp /></StrictMode>)
