import { useEffect, useRef, useState } from 'react'
import { Icon } from './Icon'
import { AssistantChat } from './AssistantChat'
import type { AssistantBrief } from '../lib/assistantBrief'
import './assistant-bubble.css'

/**
 * A floating launcher for Napster. Opening it starts a WebRTC video session when
 * the workspace offers one; otherwise it opens the help panel, where chat and
 * video are still one tap away.
 *
 * Closing the bubble unmounts the panel, which ends any live Napster session.
 */
export function AssistantBubble({ surface, uid, onOpenFallback, onDenied, seed, onSeedHandled }: {
  surface: 'field' | 'clinic' | 'admin'
  uid: string | null
  onOpenFallback: () => void
  onDenied?: (message: string) => void
  /** A visit already written up as a de-identified question. */
  seed?: AssistantBrief | null
  onSeedHandled?: () => void
}) {
  const [open, setOpen] = useState(false)
  const [prepared, setPrepared] = useState<AssistantBrief | null>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)

  // A question built from a visit opens the panel with it already drafted. The
  // store copy is cleared here so closing the panel does not reopen it.
  useEffect(() => {
    if (!seed) return
    setPrepared(seed)
    setOpen(true)
    onSeedHandled?.()
  }, [seed, onSeedHandled])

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
    setPrepared(null)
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
          <AssistantChat
            surface={surface}
            uid={uid}
            onOpenFallback={fallback}
            onDenied={onDenied}
            seed={prepared}
            startWithVideo={!prepared}
          />
        </div>
      )}
      <button
        ref={trigger}
        type="button"
        className={`assistant-bubble${open ? ' assistant-bubble--open' : ''}`}
        data-surface={surface}
        aria-expanded={open}
        aria-controls={open ? 'assistant-bubble-panel' : undefined}
        aria-label={open ? 'Close Munda video' : 'Start Munda video'}
        onClick={() => (open ? close() : setOpen(true))}
      >
        <Icon name={open ? 'close' : 'video'} size={20} />
        <span>{open ? 'Close' : 'Munda video'}</span>
      </button>
    </>
  )
}
