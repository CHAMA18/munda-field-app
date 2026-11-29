import { useId } from 'react'

/**
 * The mark: a dark seal, a cream field of two hills, a dotted footpath climbing
 * to a single clay household marker.
 */
export function Mark({
  size = 32,
  variant = 'dark',
  className = '',
}: {
  size?: number
  variant?: 'dark' | 'light'
  className?: string
}) {
  const raw = useId()
  const clip = `munda-${raw.replace(/[^a-zA-Z0-9_-]/g, '')}`
  const light = variant === 'light'

  return (
    <svg
      className={`mark ${className}`}
      width={size}
      height={size}
      viewBox="0 0 96 96"
      role="img"
      aria-label="Munda"
    >
      <defs>
        <clipPath id={clip}>
          <circle cx="48" cy="48" r="46" />
        </clipPath>
      </defs>
      <circle cx="48" cy="48" r="46" className={light ? 'mark-disc mark-disc--light' : 'mark-disc'} />
      <g clipPath={`url(#${clip})`}>
        <path
          className={light ? 'mark-m mark-m--light' : 'mark-m'}
          d="M22 66 L22 44 A 10 10 0 0 1 42 44 L42 66 M42 44 A 10 10 0 0 1 62 44 L62 66"
        />
        <circle cx="74" cy="64" r="4.8" className="mark-home" />
      </g>
    </svg>
  )
}

export function Wordmark({ className = '' }: { className?: string }) {
  return (
    <span className={`wordmark ${className}`}>
      Munda<span className="wordmark-dot">.</span>
    </span>
  )
}

export function Lockup({
  size = 30,
  tone = 'dark',
}: {
  size?: number
  tone?: 'dark' | 'light'
}) {
  return (
    <span className="lockup">
      <Mark size={size} variant={tone === 'light' ? 'light' : 'dark'} />
      <Wordmark />
    </span>
  )
}
