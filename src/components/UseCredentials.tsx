import { useEffect, useRef, useState, type MouseEvent } from 'react'
import { getDemoSignIn, getHostedDemoSignIn, getSavedSignIn, type SignInRole } from '../lib/credentials'
import { Icon } from './Icon'
import './use-credentials.css'

export function UseCredentials({ role, disabled, onFill }: {
  role: SignInRole
  disabled: boolean
  onFill: (email: string, password: string) => void
}) {
  const request = useRef<AbortController | null>(null)
  const [choosing, setChoosing] = useState(false)
  const [message, setMessage] = useState('')

  useEffect(() => () => request.current?.abort(), [])

  // The form opens with a demo account already filled, so signing in is one
  // click: the local emulator's account on `dev:demo`, or the deployment's own
  // demo accounts when it ships `demo-accounts.json`. An ordinary deployment
  // ships neither, so it never fills anything and no real login is exposed.
  useEffect(() => {
    const controller = new AbortController()
    const fillFrom = __MUNDA_DEMO_AUTH__
      ? getDemoSignIn(role, controller.signal)
      : getHostedDemoSignIn(role, controller.signal)
    fillFrom
      .then((saved) => { if (saved) onFill(saved.email, saved.password) })
      .catch(() => {
        // The button can still fill it; an unfilled form is not a failure.
      })
    return () => controller.abort()
    // Once on mount: the demo account for this portal does not change.
  }, [])

  async function fill(event: MouseEvent<HTMLButtonElement>) {
    const form = event.currentTarget.form
    if (disabled || request.current || !form) return
    const controller = new AbortController()
    request.current = controller
    setChoosing(true)
    setMessage('')
    let saved: { email: string; password: string } | null = null
    let hosted = false
    try {
      if (__MUNDA_DEMO_AUTH__) {
        saved = await getDemoSignIn(role, controller.signal)
      } else {
        saved = await getHostedDemoSignIn(role, controller.signal)
        hosted = Boolean(saved)
        // With no demo account shipped, fall back to the browser's own store.
        if (!saved) saved = await getSavedSignIn(controller.signal)
      }
    } catch {
      // Some browsers or password managers only support autofill on the input.
    } finally {
      request.current = null
      if (!controller.signal.aborted) setChoosing(false)
    }
    if (controller.signal.aborted) return
    if (saved) {
      onFill(saved.email, saved.password)
      setMessage(__MUNDA_DEMO_AUTH__ || hosted ? 'Demo credentials filled. Select Sign in to continue.' : 'Credentials filled. Review them, then sign in.')
    } else if (__MUNDA_DEMO_AUTH__) {
      setMessage('Couldn’t load the demo account. Try Use Credentials again.')
    } else {
      form.querySelector<HTMLInputElement>('input[autocomplete="username"]')?.focus()
      setMessage('Use your password manager’s autofill, or enter your email and password.')
    }
  }

  return <div className="use-credentials">
    <button className="use-credentials-button" type="button" onClick={(event) => void fill(event)} disabled={disabled || choosing}>
      <Icon name="key" size={16} /> {choosing ? (__MUNDA_DEMO_AUTH__ ? 'Loading demo account…' : 'Opening password manager…') : 'Use Credentials'}
    </button>
    {__MUNDA_DEMO_AUTH__ && <span className="use-credentials-demo">Local demo</span>}
    {message && <p className="use-credentials-note" role="status">{message}</p>}
  </div>
}
