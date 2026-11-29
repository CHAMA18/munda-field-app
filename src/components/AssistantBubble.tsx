import { useEffect, useRef, useState } from 'react'
import { Icon } from './Icon'
import { AssistantChat } from './AssistantChat'
import './assistant-bubble.css'

/**
 * A floating launcher for the Munda help chat. It stays out of the way on every
 * screen and opens the same assistant the help cards use.
 *
 * Closing the bubble unmounts the chat, which ends any live Napster session.
 */
export function AssistantBubble({ surface, uid, onOpenFallback, onDenied }: {
  surface: 'field' | 'clinic' | 'admin'
  uid: string | null
  onOpenFallback: () => void
  onDenied?: (message: string) => void
}) {
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    panel.current?.focus()
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      setOpen(false)
      trigger.current?.focus()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])

  function close() {
    setOpen(false)
    trigger.current?.focus()
  }

  function fallback() {
    setOpen(false)
    onOpenFallback()
  }

  return (
    <>
      {open && (
        <div
          id="assistant-bubble-panel"
          className="assistant-bubble-panel"
          data-surface={surface}
          role="dialog"
          aria-label="Munda help"
          tabIndex={-1}
          ref={panel}
        >
          <AssistantChat surface={surface} uid={uid} onOpenFallback={fallback} onDenied={onDenied} />
        </div>
      )}
      <button
        ref={trigger}
        type="button"
        className={`assistant-bubble${open ? ' assistant-bubble--open' : ''}`}
        data-surface={surface}
        aria-expanded={open}
        aria-controls={open ? 'assistant-bubble-panel' : undefined}
        aria-label={open ? 'Close Munda help' : 'Open Munda help'}
        onClick={() => (open ? close() : setOpen(true))}
      >
        <Icon name={open ? 'close' : 'message'} size={20} />
        <span>{open ? 'Close' : 'Munda help'}</span>
      </button>
    </>
  )
}
