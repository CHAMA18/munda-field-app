import { useEffect, useRef, type ReactNode } from 'react'
import { useApp } from '../store'
import { Icon } from './Icon'

export function Toast() {
  const toast = useApp((state) => state.toast)
  const dismiss = useApp((state) => state.dismissToast)

  useEffect(() => {
    if (!toast) return
    const timer = window.setTimeout(dismiss, 4600)
    return () => window.clearTimeout(timer)
  }, [toast, dismiss])

  if (!toast) return null

  return (
    <div className={`toast toast--${toast.tone}`} role="status" aria-live="polite">
      <span className="toast-dot" />
      <span>{toast.text}</span>
      <button className="toast-close" onClick={dismiss} aria-label="Dismiss">
        <Icon name="close" size={14} />
      </button>
    </div>
  )
}

export function StatusChip({
  tone,
  children,
}: {
  tone: 'ok' | 'warn' | 'info' | 'danger' | 'neutral'
  children: ReactNode
}) {
  return <span className={`chip chip--${tone}`}>{children}</span>
}

export function Sheet({
  onClose,
  children,
  labelledBy,
}: {
  onClose: () => void
  children: ReactNode
  labelledBy?: string
}) {
  const sheet = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null
    const node = sheet.current

    const focusable = () =>
      node
        ? Array.from(
            node.querySelectorAll<HTMLElement>(
              'a[href], button:not([disabled]), input:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])',
            ),
          ).filter((element) => element.offsetParent !== null)
        : []

    // A dialog should start with focus inside it, not behind the scrim.
    const frame = window.requestAnimationFrame(() => {
      const [first] = focusable()
      ;(first ?? node)?.focus()
    })

    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose()
        return
      }
      if (event.key !== 'Tab') return

      const items = focusable()
      if (items.length === 0) return
      const first = items[0]
      const last = items[items.length - 1]
      if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      } else if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      }
    }

    document.addEventListener('keydown', onKey)
    document.body.classList.add('sheet-open')
    return () => {
      window.cancelAnimationFrame(frame)
      document.removeEventListener('keydown', onKey)
      document.body.classList.remove('sheet-open')
      previous?.focus?.()
    }
  }, [onClose])

  return (
    <div className="sheet-layer">
      <div className="sheet-scrim" onClick={onClose} />
      <div
        className="sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelledBy}
        ref={sheet}
        tabIndex={-1}
      >
        {children}
      </div>
    </div>
  )
}

export function ToggleRow({
  label,
  hint,
  value,
  onChange,
  danger,
  icon,
}: {
  label: string
  hint?: string
  value: boolean | undefined
  onChange: (next: boolean) => void
  danger?: boolean
  icon?: import('./Icon').IconName
}) {
  return (
    <div className={`toggle-row${danger ? ' toggle-row--danger' : ''}`}>
      <div>
        <span className="field-label">
          {icon && <Icon name={icon} size={17} className="toggle-pic" />}
          {label}
        </span>
        {hint && <span className="field-help">{hint}</span>}
      </div>
      <div className="mini-seg" role="group" aria-label={label}>
        <button
          type="button"
          aria-pressed={value === false}
          className={value === false ? 'on' : ''}
          onClick={() => onChange(false)}
        >
          No
        </button>
        <button
          type="button"
          aria-pressed={value === true}
          className={value === true ? 'on on--danger' : ''}
          onClick={() => onChange(true)}
        >
          Yes
        </button>
      </div>
    </div>
  )
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="empty">{children}</p>
}
