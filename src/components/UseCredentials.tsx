import { useEffect, useRef, useState, type MouseEvent } from 'react'
import { getDemoSignIn, getSavedSignIn, type SignInRole } from '../lib/credentials'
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

  // Demo only: the form opens with that portal's demo account already filled,
  // so signing in is one click. Production never fills real credentials.
  useEffect(() => {
    if (!__MUNDA_DEMO_AUTH__) return
    const controller = new AbortController()
    getDemoSignIn(role, controller.signal)
      .then((saved) => onFill(saved.email, saved.password))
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
    let saved
    try {
      saved = __MUNDA_DEMO_AUTH__ ? await getDemoSignIn(role, controller.signal) : await getSavedSignIn(controller.signal)
    } catch {
      // Some browsers or password managers only support autofill on the input.
    } finally {
      request.current = null
      if (!controller.signal.aborted) setChoosing(false)
    }
    if (controller.signal.aborted) return
    if (saved) {
      onFill(saved.email, saved.password)
      setMessage(__MUNDA_DEMO_AUTH__ ? 'Demo credentials filled. Select Sign in to continue.' : 'Credentials filled. Review them, then sign in.')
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
