import { useCallback, useEffect, useRef, useState } from 'react'
import { Analytics } from '@vercel/analytics/react'
import { useApp } from './store'
import { useBackHandler } from './lib/back'
import { AccessError, requireDistrictRole, sameWorker } from './lib/access'
import { watchAuthUser } from './lib/firebase'
import { useDocumentTheme, useSharedThemePreference } from './lib/theme'
import { watchReviewedPacks } from './lib/packReview'
import { AppHeader } from './components/AppHeader'
import { TabBar } from './components/TabBar'
import { DashboardScreen } from './components/DashboardScreen'
import { TodayScreen } from './components/TodayScreen'
import { ReferralsScreen } from './components/ReferralsScreen'
import { SyncScreen } from './components/SyncScreen'
import { PackScreen } from './components/PackScreen'
import { ProfileScreen } from './components/ProfileScreen'
import { SignIn } from './components/SignIn'
import { Sidebar } from './components/Sidebar'
import { NavDrawer } from './components/NavDrawer'
import { VisitModal } from './components/VisitModal'
import { AssistantBubble } from './components/AssistantBubble'
import { Toast } from './components/bits'
import { Icon } from './components/Icon'
import { deviceKind } from './lib/device'
import { t, type MessageKey } from './lib/i18n'

export type Tab = 'dash' | 'today' | 'referrals' | 'sync' | 'pack' | 'profile'

/** Inactivity before the field gate returns; a shared desk should not stay open. */
const IDLE_LOCK_MS = 10 * 60 * 1000

const TAB_TITLE: Record<Tab, MessageKey> = {
  dash: 'nav.dashboard',
  today: 'nav.round',
  referrals: 'nav.referrals',
  sync: 'nav.sync',
  pack: 'nav.protocolPack',
  profile: 'nav.profile',
}

export default function App() {
  const hydrated = useApp((state) => state.hydrated)
  const session = useApp((state) => state.session)
  const language = useApp((state) => state.language)
  const setReviewedPacks = useApp((state) => state.setReviewedPacks)
  const vaultOwner = useApp((state) => state.vaultOwner)
  const assistantAsk = useApp((state) => state.assistantAsk)
  const clearAssistantAsk = useApp((state) => state.clearAssistantAsk)
  const locked = useApp((state) => state.locked)
  const setHydrated = useApp((state) => state.setHydrated)
  const theme = useApp((state) => state.theme)
  const setTheme = useApp((state) => state.setTheme)
  const setSignal = useApp((state) => state.setSignal)
  const lockDevice = useApp((state) => state.lockDevice)
  const sidebarCollapsed = useApp((state) => state.sidebarCollapsed)
  const toggleSidebar = useApp((state) => state.toggleSidebar)
  const [tab, setTab] = useState<Tab>('dash')
  const [tabHistory, setTabHistory] = useState<Tab[]>([])
  const [visitId, setVisitId] = useState<string | null>(null)
  const [navOpen, setNavOpen] = useState(false)
  const screen = useRef<HTMLElement>(null)

  // Android back walks the tabs you came from; there is no browser history in
  // the installed app to pop. The ref keeps the handler's view current without
  // re-registering (which would reorder the handler stack).
  const tabRef = useRef(tab)
  tabRef.current = tab

  const openTab = useCallback((next: Tab) => {
    const from = tabRef.current
    if (from === next) return
    setTabHistory((history) => [...history, from].slice(-20))
    setTab(next)
    tabRef.current = next
  }, [])

  // The lowest handler on the stack: an open sheet claims the press first.
  useBackHandler(() => {
    if (tabHistory.length === 0) return false
    const previous = tabHistory[tabHistory.length - 1]
    setTabHistory((history) => history.slice(0, -1))
    setTab(previous)
    tabRef.current = previous
    return true
  }, Boolean(session) && !locked)

  useDocumentTheme(theme)
  useSharedThemePreference(setTheme)
  useEffect(() => watchReviewedPacks(setReviewedPacks), [setReviewedPacks])

  // The width-based rail is pure CSS (900–1099px). This class is only the
  // worker's own choice, and the stylesheet scopes it to wide screens.
  const rail = sidebarCollapsed

  // `[` or the desktop convention (⌘B / Ctrl+B) toggles the same persisted
  // state as the control. It is ignored while typing, and below 900px where
  // there is no sidebar to collapse.
  useEffect(() => {
    if (!session || locked) return
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return
      const target = event.target
      if (target instanceof Element && target.closest('input, textarea, select, [contenteditable="true"]')) {
        return
      }

      const bracket =
        event.key === '[' && !event.metaKey && !event.ctrlKey && !event.altKey
      const commandB =
        (event.metaKey || event.ctrlKey) &&
        !event.altKey &&
        event.key.toLowerCase() === 'b'
      if (!bracket && !commandB) return
      if (deviceKind() === 'phone') return

      event.preventDefault()
      toggleSidebar()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [session, locked, toggleSidebar])

  // The district is reachable only when the device itself is online. There is no
  // demo switch: the pill reports what the browser reports.
  useEffect(() => {
    const sync = () => setSignal(navigator.onLine ? 'online' : 'offline')
    sync()
    window.addEventListener('online', sync)
    window.addEventListener('offline', sync)
    return () => {
      window.removeEventListener('online', sync)
      window.removeEventListener('offline', sync)
    }
  }, [setSignal])

  useEffect(() => {
    if (!session || locked || !vaultOwner) return
    let live = true
    let stop: (() => void) | undefined
    const request = new AbortController()
    const confirmAccess = () => {
      if (!navigator.onLine || document.hidden) return
      void requireDistrictRole('worker', request.signal).then((access) => {
        if (live && !sameWorker(vaultOwner, access)) lockDevice()
      }).catch((error: unknown) => {
        if (live && error instanceof AccessError) lockDevice()
      })
    }
    void watchAuthUser((user) => {
      if (live && (!user?.emailVerified || user.uid !== vaultOwner.uid || user.email.trim().toLowerCase() !== vaultOwner.email)) {
        lockDevice()
      }
    }).then((unsubscribe) => {
      if (live) stop = unsubscribe
      else unsubscribe()
    }).catch(() => {})
    const reconnect = () => {
      confirmAccess()
      if (!document.hidden) void useApp.getState().syncNow()
    }
    window.addEventListener('online', reconnect)
    document.addEventListener('visibilitychange', confirmAccess)
    return () => {
      live = false
      request.abort()
      stop?.()
      window.removeEventListener('online', reconnect)
      document.removeEventListener('visibilitychange', confirmAccess)
    }
  }, [session, locked, vaultOwner, lockDevice])

  // A device left open on a desk locks itself after ten minutes without input.
  // Locking keeps the session and the queue; only the derived key is dropped.
  useEffect(() => {
    if (!session || locked) return
    let timer = 0
    const arm = () => {
      window.clearTimeout(timer)
      timer = window.setTimeout(() => lockDevice(), IDLE_LOCK_MS)
    }
    const events = ['pointerdown', 'keydown', 'wheel', 'touchstart'] as const
    for (const name of events) window.addEventListener(name, arm, { passive: true })
    document.addEventListener('visibilitychange', arm)
    arm()
    return () => {
      window.clearTimeout(timer)
      for (const name of events) window.removeEventListener(name, arm)
      document.removeEventListener('visibilitychange', arm)
    }
  }, [session, locked, lockDevice])

  // Each section is its own page: it opens at the top and says so in the tab.
  useEffect(() => {
    screen.current?.scrollTo({ top: 0 })
  }, [tab, session, locked])

  useEffect(() => {
    document.title = `${t(language, session && !locked ? TAB_TITLE[tab] : 'common.signIn')} · Munda`
  }, [language, tab, session, locked])

  // IndexedDB rehydration is async; do not hold the field worker on a splash
  // screen if the browser refuses the store.
  useEffect(() => {
    const timer = window.setTimeout(() => setHydrated(), 1500)
    return () => window.clearTimeout(timer)
  }, [setHydrated])

  // A signed-out worker should not inherit a half-open sheet.
  useEffect(() => {
    if (!session || locked) {
      setVisitId(null)
      setNavOpen(false)
      setTab('dash')
      setTabHistory([])
      tabRef.current = 'dash'
    }
  }, [session, locked])

  if (!hydrated) {
    return (
      <div className="splash">
        <span className="splash-mark">
          <Icon name="shield" size={26} />
        </span>
        <p className="splash-title">Munda</p>
        <p className="splash-sub">Opening today's list…</p>
      </div>
    )
  }

  if (!session || locked) {
    return <SignIn />
  }

  return (
    <div className={`app-shell${rail ? ' app-shell--rail' : ''}`}>
      <Sidebar tab={tab} onChange={openTab} rail={rail} onToggleRail={toggleSidebar} />

      <div className="phone">
        <AppHeader onOpenNav={() => setNavOpen(true)} />
        <main className="screen" ref={screen}>
          <div className="screen-enter" key={tab}>
            {tab === 'dash' && (
              <DashboardScreen
                onOpenVisit={setVisitId}
                onOpenSync={() => openTab('sync')}
                onOpenToday={() => openTab('today')}
              />
            )}
            {tab === 'today' && (
              <TodayScreen onOpenVisit={setVisitId} onOpenSync={() => openTab('sync')} />
            )}
            {tab === 'referrals' && <ReferralsScreen onOpenSync={() => openTab('sync')} />}
            {tab === 'sync' && <SyncScreen onOpenVisit={setVisitId} />}
            {tab === 'pack' && <PackScreen onOpenProfile={() => openTab('profile')} />}
            {tab === 'profile' && <ProfileScreen onOpenSync={() => openTab('sync')} />}
          </div>
        </main>
        <TabBar tab={tab} onChange={openTab} />
      </div>

      <NavDrawer
        open={navOpen}
        tab={tab}
        onChange={openTab}
        onClose={() => setNavOpen(false)}
      />

      {visitId && <VisitModal visitId={visitId} onClose={() => setVisitId(null)} />}
      {vaultOwner && (
        <AssistantBubble
          surface="field"
          uid={vaultOwner.uid}
          onOpenFallback={() => openTab('sync')}
          seed={assistantAsk}
          onSeedHandled={clearAssistantAsk}
        />
      )}
      <Toast />
      <Analytics />
    </div>
  )
}
