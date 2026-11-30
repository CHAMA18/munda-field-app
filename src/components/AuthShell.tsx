import type { ReactNode } from 'react'
import { Icon } from './Icon'

export type AuthRole = 'worker' | 'clinic' | 'admin'

/**
 * The one sign-in shell.
 *
 * Every portal — field worker, clinic desk, district administration — mounts
 * this: the same photograph, the same cream panel, the same card, fields and
 * buttons. Only the story copy and the role name change, so the three gates
 * cannot drift into three different products.
 */
const STORIES: Record<
  AuthRole,
  { role: string; eyebrow: string; title: [string, string]; sub: string; foot: string }
> = {
  worker: {
    role: 'Field worker',
    eyebrow: 'Field sign-in',
    title: ['The record keeps', 'walking.'],
    sub: 'One device, one worker, one round at a time — the protocol pack on the device, the referral queued with a timestamp, the signal wherever you find it.',
    foot: "Guidance supports a trained health worker's judgment. It is not a diagnosis, and it never replaces the walk to the clinic.",
  },
  clinic: {
    role: 'Clinic desk',
    eyebrow: 'Clinic sign-in',
    title: ['Every referral', 'lands somewhere.'],
    sub: 'Claim the case, acknowledge it with a note a worker can act on, and mark the household arrived — the other end of the same walk.',
    foot: 'The desk holds named households, so it opens for a clinic account on the roster. A field passcode never reaches it.',
  },
  admin: {
    role: 'District',
    eyebrow: 'District sign-in',
    title: ['The district sees', 'the whole day.'],
    sub: 'Accounts, rounds, language packs and the assistant — one room for every clinic and every walk that keeps it running.',
    foot: 'Administrator access is checked against the district roster, and every action is kept in the access history.',
  },
}

function Mark({ size = 38 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 96 96" role="img" aria-label="Munda">
      <circle cx="48" cy="48" r="46" fill="#F4E8D3" />
      <path
        d="M22 66 L22 44 A 10 10 0 0 1 42 44 L42 66 M42 44 A 10 10 0 0 1 62 44 L62 66"
        fill="none"
        stroke="#22301F"
        strokeWidth="7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="74" cy="64" r="4.8" fill="#B8482B" />
    </svg>
  )
}

export function AuthShell({
  role,
  tools,
  children,
}: {
  role: AuthRole
  /** Language, appearance and anything else that belongs beside the back link. */
  tools?: ReactNode
  children: ReactNode
}) {
  const story = STORIES[role]

  return (
    <div className={`auth auth--${role}`}>
      <aside className="auth-story">
        <div className="auth-brand">
          <Mark />
          <span className="auth-word">
            Munda<span>.</span>
          </span>
        </div>

        <div className="auth-story-copy">
          <p className="auth-eyebrow">{story.eyebrow}</p>
          <h2 className="auth-story-title">
            {story.title[0]}
            <br />
            {story.title[1]}
          </h2>
          <p className="auth-story-sub">{story.sub}</p>
          <p className="auth-role">
            <i aria-hidden="true" /> {story.role}
          </p>
        </div>

        <div className="auth-story-foot">
          <p>{story.foot}</p>
        </div>
      </aside>

      <main className="auth-panel">
        <div className="auth-card">
          <div className="auth-gate-tools">
            <a className="auth-back" href="/">
              <Icon name="back" size={14} /> Back to the site
            </a>
            {tools}
          </div>
          {children}
        </div>
      </main>
    </div>
  )
}
