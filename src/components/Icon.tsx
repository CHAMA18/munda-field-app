import type { ReactNode } from 'react'

export type IconName =
  | 'home'
  | 'sync'
  | 'book'
  | 'chevron'
  | 'check'
  | 'offline'
  | 'signal'
  | 'refer'
  | 'close'
  | 'clock'
  | 'pin'
  | 'shield'
  | 'back'
  | 'cloud'
  | 'plus'
  | 'grid'
  | 'list'
  | 'lock'
  | 'logout'
  | 'sun'
  | 'moon'
  | 'auto'
  | 'user'
  | 'search'
  | 'message'
  | 'video'
  | 'key'
  | 'menu'
  | 'globe'

const PATHS: Record<IconName, ReactNode> = {
  key: <><circle cx="8" cy="10" r="4.5" /><path d="m11.5 13 7.5 7.5M16 17.5l2-2M18 19.5l2-2" /></>,
  menu: <path d="M4 7h16M4 12h16M4 17h16" />,
  globe: <><circle cx="12" cy="12" r="8.5" /><path d="M3.5 12h17M12 3.5c2.4 2.4 3.6 5.3 3.6 8.5s-1.2 6.1-3.6 8.5c-2.4-2.4-3.6-5.3-3.6-8.5S9.6 5.9 12 3.5z" /></>,
  message: <path d="M20 11.5a7.5 7.5 0 0 1-8 7.5 9 9 0 0 1-3.4-.6L4 20l1.2-3.8A7 7 0 0 1 4 12a7.5 7.5 0 0 1 8-7.5 7.5 7.5 0 0 1 8 7zm-11 0h6" />,
  video: <><rect x="3" y="6.5" width="12" height="11" rx="2.5" /><path d="m15 11 4.4-2.5a.7.7 0 0 1 1.1.6v5.8a.7.7 0 0 1-1.1.6L15 13" /></>,
  search: <><circle cx="10.5" cy="10.5" r="5.5" /><path d="m15 15 4 4" /></>,
  home: <path d="M4 10.5 12 4l8 6.5V20a1 1 0 0 1-1 1h-4v-6H9v6H5a1 1 0 0 1-1-1z" />,
  sync: (
    <>
      <path d="M20 12a8 8 0 1 1-2.4-5.7" />
      <path d="M20 4v4.5h-4.5" />
    </>
  ),
  book: (
    <>
      <path d="M5 5a2 2 0 0 1 2-2h12v18H7a2 2 0 0 1-2-2z" />
      <path d="M19 17H7" />
    </>
  ),
  chevron: <path d="M9.5 5.5 16 12l-6.5 6.5" />,
  user: (
    <>
      <circle cx="12" cy="8" r="4" />
      <path d="M4.5 20a7.5 7.5 0 0 1 15 0" />
    </>
  ),
  check: <path d="M5 12.5l4.5 4.5L19 6.5" />,
  offline: (
    <>
      <path d="M3 3l18 18" />
      <path d="M8.5 8.6A9 9 0 0 1 17 10" />
      <path d="M5 13a12 12 0 0 1 3-2.1" />
      <path d="M12 20h.01" />
    </>
  ),
  signal: (
    <>
      <path d="M4 20v-4" />
      <path d="M9 20V9" />
      <path d="M14 20v-7" />
      <path d="M19 20V5" />
    </>
  ),
  refer: (
    <>
      <path d="M4 12h15" />
      <path d="M13 6l6 6-6 6" />
    </>
  ),
  close: (
    <>
      <path d="M6 6l12 12" />
      <path d="M18 6 6 18" />
    </>
  ),
  clock: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5V12l3 1.8" />
    </>
  ),
  pin: (
    <>
      <path d="M12 21s7-6.4 7-12A7 7 0 1 0 5 9c0 5.6 7 12 7 12z" />
      <circle cx="12" cy="9" r="2.4" />
    </>
  ),
  shield: (
    <>
      <path d="M12 3l7.5 3v5.5c0 4.8-3.2 7.9-7.5 9-4.3-1.1-7.5-4.2-7.5-9V6z" />
      <path d="M9 12l2 2 4-4" />
    </>
  ),
  back: (
    <>
      <path d="M20 12H5" />
      <path d="M11 6l-6 6 6 6" />
    </>
  ),
  cloud: (
    <>
      <path d="M7 18a4 4 0 0 1-.5-8A5.5 5.5 0 0 1 17 9.5a4.2 4.2 0 0 1 .5 8.5z" />
      <path d="M12 12v5" />
      <path d="M9.5 14.5 12 12l2.5 2.5" />
    </>
  ),
  plus: (
    <>
      <path d="M12 5v14" />
      <path d="M5 12h14" />
    </>
  ),
  grid: (
    <>
      <rect x="4" y="4" width="7" height="7" rx="1.4" />
      <rect x="13" y="4" width="7" height="7" rx="1.4" />
      <rect x="4" y="13" width="7" height="7" rx="1.4" />
      <rect x="13" y="13" width="7" height="7" rx="1.4" />
    </>
  ),
  list: (
    <>
      <path d="M8.5 6.5H20" />
      <path d="M8.5 12H20" />
      <path d="M8.5 17.5H20" />
      <path d="M4 6.5h.01" />
      <path d="M4 12h.01" />
      <path d="M4 17.5h.01" />
    </>
  ),
  lock: (
    <>
      <rect x="5" y="10.5" width="14" height="9.5" rx="2" />
      <path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5" />
    </>
  ),
  logout: (
    <>
      <path d="M14 5.5H6.5a1.5 1.5 0 0 0-1.5 1.5v10a1.5 1.5 0 0 0 1.5 1.5H14" />
      <path d="M11 12h9" />
      <path d="M17 8.5l3.5 3.5-3.5 3.5" />
    </>
  ),
  sun: (
    <>
      <circle cx="12" cy="12" r="4.2" />
      <path d="M12 2.5v2.2" />
      <path d="M12 19.3v2.2" />
      <path d="M2.5 12h2.2" />
      <path d="M19.3 12h2.2" />
      <path d="M5.3 5.3l1.6 1.6" />
      <path d="M17.1 17.1l1.6 1.6" />
      <path d="M18.7 5.3l-1.6 1.6" />
      <path d="M6.9 17.1l-1.6 1.6" />
    </>
  ),
  moon: <path d="M20 14.5A8.2 8.2 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5z" />,
  auto: (
    <>
      <rect x="3" y="4" width="18" height="12" rx="2" />
      <path d="M9 20h6M12 16v4" />
    </>
  ),
}

export function Icon({
  name,
  size = 18,
  className,
}: {
  name: IconName
  size?: number
  className?: string
}) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {PATHS[name]}
    </svg>
  )
}
