import { useApp } from '../store'
import { dayLabel } from '../lib/time'
import { t } from '../lib/i18n'
import { Icon } from './Icon'

export function AppHeader({
  onOpenNav,
  menuRef,
}: {
  onOpenNav: () => void
  menuRef: (element: HTMLButtonElement | null) => void
}) {
  const worker = useApp((state) => state.worker)
  const session = useApp((state) => state.session)
  const signal = useApp((state) => state.signal)
  const language = useApp((state) => state.language)

  return (
    <header className="app-header">
      {/* Phones only: the six-section drawer the tab bar no longer crowds. */}
      <button
        ref={menuRef}
        type="button"
        className="hdr-menu"
        onClick={onOpenNav}
        aria-haspopup="dialog"
        lang={language}
        aria-label={t(language, 'nav.openSections')}
      >
        <Icon name="menu" size={20} />
      </button>

      <div className="hdr-id">
        <p className="eyebrow">
          Munda<span className="eyebrow-sep">·</span>maternal &amp; child health
        </p>
        <h1>{worker?.name ?? session?.email ?? 'Signed-in account'}</h1>
        <p className="hdr-meta">
          {worker && (
            <>
              {worker.clinicName} <span className="dot-sep">·</span>{' '}
            </>
          )}
          {dayLabel()}
        </p>
      </div>
      <div
        className={`signal-pill ${signal === 'online' ? 'signal-pill--on' : 'signal-pill--off'}`}
        role="status"
        aria-live="polite"
        title="This phone's own connection. Records are saved here either way."
      >
        <span className="signal-dot" />
        <span lang={language}>{t(language, signal === 'online' ? 'common.online' : 'common.offline')}</span>
        <Icon name={signal === 'online' ? 'signal' : 'offline'} size={15} />
      </div>
    </header>
  )
}
