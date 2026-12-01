import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'
import { useShallow } from 'zustand/react/shallow'
import { shallow } from 'zustand/vanilla/shallow'
import {
  createVaultStorage,
  lockVault,
  rekeyVault,
  unlockVault,
  vaultExists,
  wipeVault,
} from './lib/vault'
import { INITIAL_PACK, isClinicallyReviewed, PACKS } from './data/protocol'
import { buildCaseSummary, describeAge, evaluateProtocol, referralItems } from './lib/engine'
import { districtUrl, OfflineError, type OpinionProgress, type ReferralProgress } from './lib/api'
import { newBatchId, newItemId } from './lib/ids'
import type { AssistantBrief } from './lib/assistantBrief'
import {
  attemptAccepted,
  attemptFailed,
  attemptStarted,
  escalationPending,
  referralPending,
  takeBatch,
  visitPending,
  visitInProgress,
  mergeRound,
} from './lib/sync'
import type {
  Answers,
  AnswerValue,
  VisitReason,
  Escalation,
  GuidanceItem,
  Household,
  ProtocolPack,
  Referral,
  ScheduledVisit,
  SignalState,
  SyncLogEntry,
  VisitRecord,
  Worker,
} from './types'
import { DistrictRequestError, isSessionExpired, syncRequest, type SyncResponse } from './lib/client'
import { aiEnabled, aiSecondOpinion } from './lib/ai'
import { remoteProtocolVersion } from './lib/remoteConfig'
import { buildSyncPayload } from './lib/payload'
import { verifyPack } from './lib/provenance'
import { currentIdToken, signOutFirebase, type SignedInUser } from './lib/firebase'
import { sameWorker, type WorkerAccess } from './lib/access'
import { DEFAULT_LOCALE, isLocale, type Locale } from './lib/i18n'
import { readReviewedPacks, reviewedLocale } from './lib/packReview'
import { readThemePreference, type Theme } from './lib/theme'

export const STORAGE_KEY = 'munda-field-v1'
/** Set by a deliberate sign-out, so the demo device does not reopen itself. */
export const SIGNED_OUT_KEY = 'munda:signed-out'

/**
 * The field passcode. It is not the account: identity comes from the Firebase
 * sign-in at the gate, and this four-digit code only derives the key that
 * encrypts the device's records — so it works with no signal, and a wrong one
 * cannot open them. A fresh device has no passcode: the worker chooses one, and
 * the encrypted record is what checks it from then on.
 */

/** What the worker knows when they log a home that is not on the round. */
export interface WalkInInput {
  label: string
  head: string
  village: string
  reason: VisitReason
  childAge?: string
  summary?: string
}

export interface Session {
  /** Set once the district has sent this worker's profile. */
  workerId: string
  /** The account this device is signed in with, shown until the profile arrives. */
  email: string
  signedInAt: string
}

export type { Theme } from './lib/theme'

export interface SignInResult {
  ok: boolean
  /** True when this passcode also created the device's key and pulled a fresh round. */
  provisioned: boolean
  reason?: 'bad-pin' | 'unreadable' | 'access'
}

/**
 * Has the clinic marked this device lost? The district answers from the flag
 * it holds; a failed check never wipes, so a bad signal cannot erase a phone
 * on its own. When the flag is confirmed the device acknowledges first, so
 * the next device this worker signs in on is not wiped in its turn.
 */
async function checkDeviceWipe(token: string): Promise<boolean> {
  try {
    const status = await syncRequest<{ wipePending: boolean }>(
      districtUrl('/api/device/wipe'),
      { headers: { authorization: `Bearer ${token}` } },
    )
    if (!status.wipePending) return false
    try {
      await syncRequest(districtUrl('/api/device/wipe-ack'), {
        method: 'POST',
        headers: { authorization: `Bearer ${token}` },
      })
    } catch {
      // The wipe still happens; the clinic can clear the flag by hand.
    }
    return true
  } catch {
    return false
  }
}

const now = () => new Date().toISOString()
const uid = (prefix: string) =>
  `${prefix}-${Math.random().toString(36).slice(2, 8)}${Date.now().toString(36).slice(-4)}`

/** The device's own connection, not a demo switch. */
function initialSignal(): SignalState {
  return typeof navigator === 'undefined' || navigator.onLine ? 'online' : 'offline'
}

export interface Toast {
  id: string
  text: string
  tone: 'ok' | 'warn' | 'info'
}

interface AppState {
  hydrated: boolean
  session: Session | null
  /** This owner is saved inside the encrypted snapshot, including after sign-out. */
  vaultOwner: WorkerAccess | null
  /** Signed in but the vault key has been dropped: the passcode gate is up. */
  locked: boolean
  theme: Theme
  setTheme: (theme: Theme) => void
  language: Locale
  setLanguage: (language: Locale) => void
  reviewedPacks: ReadonlySet<Locale>
  setReviewedPacks: (reviewedPacks: ReadonlySet<Locale>) => void
  /** The desktop sidebar, collapsed to the icon rail by the worker. */
  sidebarCollapsed: boolean
  setSidebarCollapsed: (collapsed: boolean) => void
  toggleSidebar: () => void
  /** Null until a district sync has returned this worker's profile. */
  worker: Worker | null
  signal: SignalState
  protocol: ProtocolPack
  pendingPack: ProtocolPack | null
  households: Household[]
  schedule: ScheduledVisit[]
  visits: VisitRecord[]
  referrals: Referral[]
  escalations: Escalation[]
  lastSyncAt: string | null
  scheduleSyncedAt: string | null
  /** Server time minus device time at the last response; null until a sync. */
  clockSkewMs: number | null
  syncing: boolean
  log: SyncLogEntry[]
  toast: Toast | null

  setHydrated: () => void
  signIn: (pin: string, user: SignedInUser, access: WorkerAccess | null, languageChoice?: Locale) => Promise<SignInResult>
  /** Wipes the local vault and reloads into a fresh device. */
  resetDevice: () => void
  /** Erases the encrypted record and reloads. `force` bypasses the syncing guard — used by a remote wipe mid-sync. */
  wipeDevice: (force?: boolean) => Promise<void>
  lockDevice: () => void
  /** Re-keys the device's record. Returns a message the profile can show. */
  changePasscode: (currentPin: string, nextPin: string) => Promise<{ ok: boolean; message?: string }>
  signOut: () => void
  setSignal: (signal: SignalState) => void
  setAnswer: (visitId: string, field: string, value: AnswerValue) => void
  completeVisit: (visitId: string) => void
  reopenVisit: (visitId: string) => void
  /**
   * Start a visit for a household that is not on today's round. Returns the new
   * visit's id, or null when the device is locked and cannot write a record.
   */
  logWalkIn: (input: WalkInInput) => string | null
  createReferral: (visitId: string) => Referral | null
  requestSecondOpinion: (visitId: string) => Escalation | null
  morningSync: () => Promise<void>
  refreshFieldProgress: () => Promise<void>
  syncNow: () => Promise<void>
  applyPendingPack: () => void
  showToast: (text: string, tone?: Toast['tone']) => void
  dismissToast: () => void
  /** A de-identified question built from a visit, waiting for Munda help. */
  assistantAsk: AssistantBrief | null
  askAssistant: (ask: AssistantBrief) => void
  clearAssistantAsk: () => void
}

function logEntry(text: string, tone: SyncLogEntry['tone'] = 'info'): SyncLogEntry {
  return { id: uid('log'), at: now(), text, tone }
}

/**
 * The words for a failure: whatever reason came with it, and never a blank
 * line. Callers pass the sentence that is true when there is no reason at all.
 */
function failureDetail(error: unknown, fallback: string): string {
  return error instanceof Error && error.message.trim() ? error.message.trim() : fallback
}

/**
 * The bearer token for a district call. A refresh needs signal like the call
 * itself, and no signed-in account is a different problem with its own words.
 */
async function authorisedToken(owner: WorkerAccess): Promise<string> {
  let token: string | null = null
  try {
    token = await currentIdToken(owner.uid)
  } catch {
    throw new OfflineError()
  }
  if (!token) throw new Error('Sign in before syncing')
  return token
}

function guidanceFor(pack: ProtocolPack, visit: VisitRecord): GuidanceItem[] {
  return evaluateProtocol(pack, visit.reason, visit.answers)
}

async function readVaultOwner(user: SignedInUser, access: WorkerAccess | null, hasData: boolean) {
  if (!hasData) return access
  const raw = await createVaultStorage().getItem(STORAGE_KEY)
  if (!raw) return null
  const { state } = JSON.parse(raw) as { state?: Partial<AppState> }
  const saved = state?.vaultOwner
  if (saved) {
    if (saved.uid !== user.uid || (access ? !sameWorker(saved, access) : saved.email !== user.email.trim().toLowerCase())) return null
    return access ?? saved
  }
  // Older vaults recorded the worker profile and, when signed in, the email.
  // Confirm that scope online once before attaching the Firebase subject.
  if (!access) return null
  const profile = state?.worker
  const email = state?.session?.email
  if (email && email !== access.email) return null
  if (profile) return profile.id === access.workerId && profile.clinicId === access.clinicId ? access : null
  return email === access.email ? access : null
}

export const useApp = create<AppState>()(
  persist(
    (set, get) => ({
      hydrated: false,
      session: null,
      vaultOwner: null,
      locked: false,
      theme: readThemePreference() ?? 'light',
      language: DEFAULT_LOCALE,
      reviewedPacks: readReviewedPacks(),
      sidebarCollapsed: false,
      worker: null,
      signal: initialSignal(),
      protocol: INITIAL_PACK,
      pendingPack: null,
      households: [],
      schedule: [],
      visits: [],
      referrals: [],
      escalations: [],
      lastSyncAt: null,
      scheduleSyncedAt: null,
      clockSkewMs: null,
      syncing: false,
      log: [],
      toast: null,
      assistantAsk: null,

      setHydrated: () => set({ hydrated: true }),

      setTheme: (theme) => set({ theme }),

      setLanguage: (language) => set({ language: reviewedLocale(language, get().reviewedPacks) }),

      setReviewedPacks: (reviewedPacks) => {
        const { language, reviewedPacks: previous } = get()
        if (shallow(previous, reviewedPacks)) return
        set({ reviewedPacks, language: reviewedLocale(language, reviewedPacks) })
      },

      setSidebarCollapsed: (collapsed) => set({ sidebarCollapsed: collapsed }),

      toggleSidebar: () =>
        set((state) => ({ sidebarCollapsed: !state.sidebarCollapsed })),

      signIn: async (pin, user, access, languageChoice) => {
        if (!user.emailVerified || (access && (access.uid !== user.uid || access.email !== user.email.trim().toLowerCase()))) {
          return { ok: false, provisioned: false, reason: 'access' }
        }
        // Deriving the key is the passcode check: a wrong code cannot open the
        // record. A device with no record yet adopts this code.
        const unlocked = await unlockVault(STORAGE_KEY, pin)
        if (!unlocked.verified) {
          lockVault()
          return { ok: false, provisioned: false, reason: 'bad-pin' }
        }

        let vaultOwner: WorkerAccess | null
        try {
          vaultOwner = await readVaultOwner(user, access, unlocked.hasData)
        } catch {
          lockVault()
          return { ok: false, provisioned: false, reason: 'unreadable' }
        }
        if (!vaultOwner) {
          lockVault()
          return { ok: false, provisioned: false, reason: 'access' }
        }

        // Only load the old records into the app after checking their owner.
        if (unlocked.hasData) await useApp.persist.rehydrate()

        const provisioned = !unlocked.hasData
        set((current) => ({
          vaultOwner,
          language: reviewedLocale(languageChoice ?? current.language, current.reviewedPacks),
          session: {
            workerId: vaultOwner.workerId,
            email: user.email.trim().toLowerCase(),
            signedInAt: now(),
          },
          locked: false,
          hydrated: true,
          log: [
            logEntry(
              provisioned
                ? 'New local key created. This device is being provisioned from the district.'
                : unlocked.legacy
                  ? 'Records opened and re-encrypted with this device key.'
                  : 'Records opened with the field passcode.',
              'ok',
            ),
            ...current.log,
          ].slice(0, 40),
        }))

        // A replacement or wiped device pulls its round and pack before the round
        // starts. Without signal the shipped pack and list carry the day.
        if (provisioned) {
          try {
            await get().morningSync()
          } catch {
            // morningSync already records a failed pull; the app stays usable.
          }
        }

        return { ok: true, provisioned }
      },

      wipeDevice: async (force = false) => {
        if (!force && get().syncing) {
          get().showToast('Wait for the current sync to finish before wiping.', 'warn')
          return
        }
        await wipeVault(STORAGE_KEY)
        window.location.reload()
      },

      /**
       * Lock, do not sign out: the district session and the records stay, the
       * derived key is dropped from memory, and the gate asks for the passcode
       * again. Nothing is written while locked, so the ciphertext is untouched.
       */
      lockDevice: () => {
        set({ locked: true })
        window.setTimeout(lockVault, 0)
      },

      changePasscode: async (currentPin, nextPin) => {
        if (!/^\d{4}$/.test(nextPin)) return { ok: false, message: 'Choose four digits.' }
        if (nextPin === currentPin) {
          return { ok: false, message: 'Choose a passcode you have not used here.' }
        }
        const result = await rekeyVault(STORAGE_KEY, currentPin, nextPin)
        if (!result.ok) {
          return {
            ok: false,
            message:
              result.reason === 'bad-pin'
                ? 'That passcode does not open this device.'
                : 'The record could not be opened, so nothing was changed.',
          }
        }
        set((state) => ({
          log: [
            logEntry('Field passcode changed. The record was re-encrypted on this device.', 'ok'),
            ...state.log,
          ].slice(0, 40),
        }))
        return { ok: true }
      },

      signOut: () => {
        set({ session: null })
        // The demo device signs itself back in on load. A tab that signed out on
        // purpose has to be able to stay on the sign-in screen, so it records the
        // choice; the next successful sign-in clears it.
        try {
          window.sessionStorage.setItem(SIGNED_OUT_KEY, '1')
        } catch {
          // Storage blocked: the demo still opens, the screen just cannot stay put.
        }
        // Drop the key too: from here the device holds ciphertext only.
        window.setTimeout(lockVault, 0)
        // Identity ends with the session; local records stay encrypted until the
        // next sign-in and passcode.
        void signOutFirebase().catch(() => {})
      },

      setSignal: (signal) => set({ signal }),

      setAnswer: (visitId, field, value) =>
        set((state) => {
          const visits = state.visits.map((visit) => {
            if (visit.id !== visitId) return visit
            const answers: Answers = { ...visit.answers, [field]: value }
            const next: VisitRecord = {
              ...visit,
              answers,
              updatedAt: now(),
              guidance: evaluateProtocol(state.protocol, visit.reason, answers),
            }
            return next
          })
          return { visits }
        }),

      completeVisit: (visitId) => {
        const state = get()
        const visit = state.visits.find((row) => row.id === visitId)
        if (!visit) return
        const guidance = guidanceFor(state.protocol, visit)
        const integrity = verifyPack(state.protocol)
        set((current) => ({
          visits: current.visits.map((row) =>
            row.id === visitId
              ? {
                  ...row,
                  guidance,
                  completedAt: now(),
                  updatedAt: now(),
                  protocolVersion: state.protocol.version,
                  packVerified: integrity.verified,
                }
              : row,
          ),
          log: [
            logEntry(
              `${visit.walkIn ? 'Unassigned visit' : 'Visit'} recorded for ${current.households.find((h) => h.id === visit.householdId)?.label ?? 'household'} — saved on device.`,
              'ok',
            ),
            ...current.log,
          ].slice(0, 40),
        }))
        get().showToast('Visit recorded. It stays on this device until you sync.', 'ok')
      },

      reopenVisit: (visitId) =>
        set((state) => ({
          visits: state.visits.map((visit) =>
            visit.id === visitId ? { ...visit, completedAt: undefined } : visit,
          ),
        })),

      logWalkIn: (input) => {
        const state = get()
        if (!state.vaultOwner || state.locked) return null
        const label = input.label.trim()
        const head = input.head.trim()
        const village = input.village.trim()
        if (!label || !head || !village) return null

        const at = now()
        // The household lives on the device like any other, so the visit sheet,
        // referrals and the outbox all read it the same way. Distance is 0
        // because the worker is standing at the door; no landmark was recorded.
        const household: Household = {
          id: newItemId('home'),
          label,
          head,
          village,
          houseNo: '',
          distanceKm: 0,
          lat: 0,
          lng: 0,
          phoneTail: '',
          summary: input.summary?.trim() ?? '',
          childAge: input.childAge?.trim() || undefined,
          landmark: '',
        }
        const visit: VisitRecord = {
          id: newItemId('visit'),
          householdId: household.id,
          reason: input.reason,
          walkIn: true,
          answers: {},
          startedAt: at,
          updatedAt: at,
          guidance: [],
        }

        set((current) => ({
          households: [...current.households, household],
          visits: [...current.visits, visit],
          log: [
            logEntry(
              `Unassigned visit added — ${household.label}, ${household.village}. Not on today's round.`,
              'info',
            ),
            ...current.log,
          ].slice(0, 40),
        }))
        get().showToast('Visit added. It syncs like any other record.', 'info')
        return visit.id
      },

      createReferral: (visitId) => {
        const state = get()
        const existing = state.referrals.find((row) => row.visitId === visitId)
        if (existing) return existing
        const visit = state.visits.find((row) => row.id === visitId)
        if (!visit) return null
        const household = state.households.find((row) => row.id === visit.householdId)
        if (!household) return null

        const flagged = referralItems(visit.guidance.length > 0 ? visit.guidance : guidanceFor(state.protocol, visit))
        const item = flagged[0]
        if (!item?.referral) return null

        const referral: Referral = {
          id: newItemId('ref'),
          visitId,
          householdId: household.id,
          householdLabel: household.label,
          village: household.village,
          distanceKm: household.distanceKm,
          location: [household.houseNo, household.village, household.landmark]
            .filter(Boolean)
            .join(' · '),
          dangerSign: item.referral.reason,
          urgency: item.referral.urgency,
          note: item.referral.advice,
          createdAt: now(),
          status: 'queued',
          syncId: newItemId('sync'),
        }

        set((current) => ({
          referrals: [referral, ...current.referrals],
          log: [
            logEntry(
              `Referral queued — ${household.label}, ${item.referral!.reason}. Sends at the next signal.`,
              'warn',
            ),
            ...current.log,
          ].slice(0, 40),
        }))
        get().showToast('Referral queued. The clinic gets it at your next signal.', 'warn')
        return referral
      },

      requestSecondOpinion: (visitId) => {
        const state = get()
        const existing = state.escalations.find((row) => row.visitId === visitId)
        if (existing) return existing
        const visit = state.visits.find((row) => row.id === visitId)
        if (!visit) return null
        const household = state.households.find((row) => row.id === visit.householdId)
        if (!household) return null

        const guidance = visit.guidance.length > 0 ? visit.guidance : guidanceFor(state.protocol, visit)
        const flags = referralItems(guidance).map((item) => item.title)
        const ageLabel = describeAge(visit.reason, visit.answers)

        const escalation: Escalation = {
          id: newItemId('esc'),
          visitId,
          householdId: household.id,
          summary: buildCaseSummary({
            reason: visit.reason,
            answers: visit.answers,
            guidance,
            ageLabel,
          }),
          flags,
          createdAt: now(),
          status: 'queued',
          syncId: newItemId('sync'),
        }

        set((current) => ({
          escalations: [escalation, ...current.escalations],
          log: [
            logEntry(
              `Second opinion queued for ${household.label} — name and phone number removed.`,
              'info',
            ),
            ...current.log,
          ].slice(0, 40),
        }))

        // Gemini drafts decision support straight away: on the device when
        // Chrome can run the on-device model, in the cloud otherwise. The case
        // is still queued for the clinic, and a clinician still decides.
        if (aiEnabled()) {
          void (async () => {
            const opinion = await aiSecondOpinion({
              reason: visit.reason,
              summary: escalation.summary,
              flags,
              ageLabel,
            })
            if (!opinion || get().vaultOwner !== state.vaultOwner || get().locked ||
              !get().escalations.some((row) => row.id === escalation.id && !row.answer && !row.deskReply)) return

            set((current) => ({
              escalations: current.escalations.map((row) =>
                row.id === escalation.id && !row.answer
                  ? { ...row, answer: opinion, answeredAt: now() }
                  : row,
              ),
              log: [
                logEntry(
                  `Gemini drafted decision support (${opinion.source === 'on-device' ? 'on this device' : 'in the cloud'}). The clinic still has the case.`,
                  'info',
                ),
                ...current.log,
              ].slice(0, 40),
            }))
            get().showToast(
              'A decision-support draft is ready. The clinic still reviews the case.',
              'info',
            )
          })()
        }

        if (state.signal === 'online') {
          void get().syncNow()
        } else {
          get().showToast('Queued with a timestamp. It goes when you reach signal.', 'warn')
        }
        return escalation
      },

      refreshFieldProgress: async () => {
        const state = get()
        const owner = state.vaultOwner
        if (!owner || state.locked || !state.session || state.signal === 'offline' || (!state.referrals.some((ref) => ref.receivedAt) && !state.escalations.length)) return
        try {
          const token = await authorisedToken(owner)
          const { referrals, opinions = [] } = await syncRequest<{ referrals: ReferralProgress[]; opinions?: OpinionProgress[] }>(
            districtUrl('/api/referrals/progress'), { headers: { authorization: `Bearer ${token}` } },
          )
          if (get().vaultOwner !== owner || get().locked || !get().session) return
          const byId = new Map(referrals.map(({ id, ...progress }) => [id, progress]))
          const opinionsById = new Map(opinions.map((opinion) => [opinion.id, opinion]))
          set((current) => ({
            referrals: current.referrals.map((referral) => {
              const progress = byId.get(referral.id)
              return progress ? { ...referral, progress } : referral
            }),
            escalations: current.escalations.map((item) => {
              const progress = opinionsById.get(item.id)
              if (progress?.reply) {
                return { ...item, status: 'answered', reviewer: progress.reviewer,
                  deskReply: progress.reply, answeredAt: progress.reply.at }
              }
              return progress ? { ...item, reviewer: progress.reviewer } : item
            }),
          }))
        } catch {
          // Keep the last confirmed clinic milestones during a partial sync.
        }
      },

      morningSync: async () => {
        const state = get()
        const owner = state.vaultOwner
        if (state.syncing || !owner || state.locked || !state.session) return
        if (state.signal === 'offline') {
          get().showToast('No signal here. The list on your device still works.', 'warn')
          set((current) => ({
            log: [logEntry('Morning sync skipped — no signal.', 'warn'), ...current.log].slice(0, 40),
          }))
          return
        }

        set({ syncing: true })
        try {
          const token = await authorisedToken(owner)

          // A lost device erases itself before it pulls anything else.
          if (await checkDeviceWipe(token)) {
            await get().wipeDevice(true)
            return
          }

          const schedule = await syncRequest<{
            worker: Worker
            households: Household[]
            schedule: ScheduledVisit[]
            protocolVersion: string
          }>(districtUrl('/api/schedule'), { headers: { authorization: `Bearer ${token}` } })
          if (get().vaultOwner !== owner || !get().session || get().locked) return
          if (schedule.worker?.id !== owner.workerId || schedule.worker.clinicId !== owner.clinicId) {
            throw new DistrictRequestError(403, 'Your field assignment changed. Check access with your clinic.')
          }

          set((current) => ({
            ...mergeRound(current, schedule, new Set([
              ...current.referrals.map((item) => item.visitId),
              ...current.escalations.map((item) => item.visitId),
            ]), now()),
            worker: schedule.worker ?? null,
            scheduleSyncedAt: now(),
          }))

          // Remote Config names the protocol version this device should run;
          // the Worker serves that pack (or its latest if the value is unknown).
          // A failed pack check must not fail the round that just arrived: the
          // guidance on this device still works, and the next sync asks again.
          try {
            const enabledVersion = await remoteProtocolVersion()
            const pack = await syncRequest<{ pack: ProtocolPack; version: string }>(
              enabledVersion
                ? districtUrl(`/api/protocol/latest?version=${encodeURIComponent(enabledVersion)}`)
                : districtUrl('/api/protocol/latest'),
            )

            const current = get()
            if (current.vaultOwner !== owner || current.locked || !current.session) return
            const candidate = PACKS.find((entry) => entry.version === pack.version)
            if (!candidate || pack.pack.version !== candidate.version || !verifyPack(pack.pack).verified ||
              verifyPack(candidate).hash !== verifyPack(pack.pack).hash ||
              (isClinicallyReviewed(current.protocol) && !isClinicallyReviewed(candidate))) {
              throw new Error('The release is not available in this app build')
            }
            if (candidate.version !== current.protocol.version) {
              set({
                pendingPack: candidate,
                log: [
                  logEntry(`Protocol ${pack.pack.version} published by the district.`, 'info'),
                  ...current.log,
                ].slice(0, 40),
              })
              get().showToast(`New protocol ${pack.pack.version} ready to download.`, 'info')
            } else {
              set((state) => ({
                log: [logEntry('Protocol pack is up to date.', 'ok'), ...state.log].slice(0, 40),
              }))
              get().showToast('Morning list and protocol are up to date.', 'ok')
            }
          } catch (error) {
            const reason = failureDetail(error, 'no answer from the district')
            set((state) => ({
              log: [
                logEntry(`Protocol check skipped — ${reason}. The pack on this device still works.`, 'warn'),
                ...state.log,
              ].slice(0, 40),
            }))
            get().showToast('Morning list saved. Protocol check skipped.', 'warn')
          }

          set((state) => ({
            lastSyncAt: now(),
            log: [
              logEntry(
                `Morning sync: ${schedule.schedule.length} visits across ${new Set(schedule.schedule.map((s) => s.householdId)).size} households.`,
                'ok',
              ),
              ...state.log,
            ].slice(0, 40),
          }))
          await get().refreshFieldProgress()
        } catch (error) {
          // Keep the district's own words when it gave a reason (a roster
          // refusal, App Check), so onboarding does not end in a dead end.
          const detail = failureDetail(error, 'Morning sync failed. Try again at the clinic.')
          set((state) => ({
            log: [logEntry(detail, 'warn'), ...state.log].slice(0, 40),
          }))
          get().showToast(detail, 'warn')
          if (error instanceof DistrictRequestError && error.status === 403) get().lockDevice()
          // A refused token is not a dropped connection: work queued here is
          // safe on the device, but nothing moves until the worker signs in
          // again, so end the session and go back to the sign-in screen.
          if (isSessionExpired(error)) get().signOut()
        } finally {
          set({ syncing: false })
        }
      },

      syncNow: async () => {
        const state = get()
        const owner = state.vaultOwner
        if (state.syncing || !owner || state.locked || !state.session) return
        if (!state.worker) {
          get().showToast(
            'This device has no district profile yet. Run a morning sync first.',
            'warn',
          )
          return
        }
        if (state.signal === 'offline') {
          get().showToast('No signal. Queued items are safe on this device.', 'warn')
          set((current) => ({
            log: [logEntry('Sync skipped — no signal at this point on the route.', 'warn'), ...current.log].slice(0, 40),
          }))
          return
        }

        const pendingNow = () => {
          const current = get()
          return {
            visits: current.visits.filter(visitPending),
            referrals: current.referrals.filter(referralPending),
            escalations: current.escalations.filter(escalationPending),
          }
        }

        // A new sync with signal is also a new contact: if the clinic has
        // marked this device lost, it erases itself instead of queuing work.
        try {
          const earlyToken = await authorisedToken(owner)
          if (await checkDeviceWipe(earlyToken)) {
            await get().wipeDevice(true)
            return
          }
        } catch {
          // Token trouble is handled by the sync below.
        }

        const opening = pendingNow()
        const totalPending =
          opening.visits.length + opening.referrals.length + opening.escalations.length

        if (totalPending === 0) {
          await get().refreshFieldProgress()
          get().showToast('No new items to send. Review the outbox for refused records.', 'info')
          return
        }

        set({ syncing: true })
        let delivered = 0
        let refused = 0
        let failure: string | null = null

        try {
          // Each pass sends the oldest few items and commits their receipts
          // before the next pass. A drop therefore keeps everything already
          // acknowledged, and only the rest is retried.
          for (let pass = 0; pass < 60; pass++) {
            const queued = pendingNow()
            const visitBatch = takeBatch(queued.visits)
            const referralBatch = takeBatch(queued.referrals)
            const escalationBatch = takeBatch(queued.escalations)

            if (
              visitBatch.length === 0 &&
              referralBatch.length === 0 &&
              escalationBatch.length === 0
            ) {
              break
            }

            const batchId = newBatchId()
            const visitIds = new Set(visitBatch.map((visit) => visit.id))
            const referralIds = new Set(referralBatch.map((referral) => referral.id))
            const escalationIds = new Set(escalationBatch.map((escalation) => escalation.id))

            set((current) => ({
              visits: current.visits.map((visit) =>
                visitIds.has(visit.id)
                  ? { ...visit, retry: attemptStarted(visit.retry, batchId) }
                  : visit,
              ),
              referrals: current.referrals.map((referral) =>
                referralIds.has(referral.id)
                  ? {
                      ...referral,
                      status: 'sending' as const,
                      retry: attemptStarted(referral.retry, batchId),
                    }
                  : referral,
              ),
              escalations: current.escalations.map((escalation) =>
                escalationIds.has(escalation.id)
                  ? {
                      ...escalation,
                      status: 'sending' as const,
                      retry: attemptStarted(escalation.retry, batchId),
                    }
                  : escalation,
              ),
            }))

            // Everything that leaves the device goes through one builder, so a
            // household name or a village cannot slip into a batch by accident.
            const profile = get().worker
            if (!profile) throw new Error('This device has no district profile')
            const payload = buildSyncPayload({
              workerId: profile.id,
              clinicId: profile.clinicId,
              clientTime: now(),
              batchId,
              visits: visitBatch,
              referrals: referralBatch,
              escalations: escalationBatch,
              reasonForVisit: (visitId) =>
                get().visits.find((visit) => visit.id === visitId)?.reason,
            })

            try {
              // The district reads the worker and clinic from this token, not
              // from the payload.
              if (get().vaultOwner !== owner || !get().session || get().locked) break
              const token = await authorisedToken(owner)

              const response = await syncRequest<SyncResponse>(districtUrl('/api/sync'), {
                method: 'POST',
                body: JSON.stringify({ ...payload, actorUid: owner.uid }),
                headers: {
                  'content-type': 'application/json',
                  authorization: `Bearer ${token}`,
                },
              })

              const visitResults = new Map(response.visits.map((row) => [row.id, row]))
              const referralResults = new Map(response.referrals.map((row) => [row.id, row]))
              const escalationResults = new Map(response.escalations.map((row) => [row.id, row]))
              const results = [
                ...response.visits,
                ...response.referrals,
                ...response.escalations,
              ]

              delivered += results.filter((row) => row.status !== 'rejected').length
              refused += results.filter((row) => row.status === 'rejected').length

              set((current) => {
                const log: SyncLogEntry[] = []

                for (const row of response.referrals) {
                  if (row.status === 'accepted') {
                    log.push(logEntry(`Referral received — ${row.clinicAck ?? 'clinic receipt'}.`, 'ok'))
                  } else if (row.status === 'duplicate') {
                    log.push(
                      logEntry('Referral already on file — kept the first receipt, no duplicate.', 'info'),
                    )
                  } else {
                    log.push(logEntry(`Referral refused: ${row.reason ?? 'not accepted'}.`, 'warn'))
                  }
                }

                for (const row of response.escalations) {
                  if (row.status === 'accepted') {
                    log.push(logEntry('Second opinion received from the district clinical desk.', 'ok'))
                  } else if (row.status === 'duplicate') {
                    log.push(logEntry('Second opinion already answered — original reply kept.', 'info'))
                  } else {
                    log.push(
                      logEntry(`Second opinion refused: ${row.reason ?? 'not accepted'}.`, 'warn'),
                    )
                  }
                }

                if (response.visits.length > 0) {
                  log.push(
                    logEntry(
                      `Batch ${batchId.slice(-6)}: ${response.visitsAccepted} of ${response.visits.length} visit record(s) stored.`,
                      response.visitsAccepted === response.visits.length ? 'ok' : 'warn',
                    ),
                  )
                }

                return {
                  visits: current.visits.map((visit) => {
                    const result = visitResults.get(visit.id)
                    if (!result) return visit
                    if (result.status === 'rejected') {
                      return {
                        ...visit,
                        syncRejectedAt: response.receivedAt,
                        syncError: result.reason ?? 'Refused by the district',
                        retry: attemptFailed(visit.retry, result.reason ?? 'Refused'),
                      }
                    }
                    return {
                      ...visit,
                      syncedAt: response.receivedAt,
                      syncRejectedAt: undefined,
                      syncError: undefined,
                      retry: attemptAccepted(visit.retry),
                    }
                  }),
                  referrals: current.referrals.map((referral) => {
                    const result = referralResults.get(referral.id)
                    if (!result) return referral
                    if (result.status === 'rejected') {
                      return {
                        ...referral,
                        status: 'rejected' as const,
                        retry: attemptFailed(referral.retry, result.reason ?? 'Refused'),
                      }
                    }
                    return {
                      ...referral,
                      status: 'received' as const,
                      receivedAt: result.receivedAt ?? response.receivedAt,
                      clinicAck: result.clinicAck ?? referral.clinicAck,
                      retry: attemptAccepted(referral.retry),
                    }
                  }),
                  escalations: current.escalations.map((escalation) => {
                    const result = escalationResults.get(escalation.id)
                    if (!result) return escalation
                    if (result.status === 'rejected') {
                      return {
                        ...escalation,
                        status: 'rejected' as const,
                        retry: attemptFailed(escalation.retry, result.reason ?? 'Refused'),
                      }
                    }
                    return {
                      ...escalation,
                      status: result.answer && !result.answer.simulated ? 'answered' as const : 'received' as const,
                      answeredAt: result.answeredAt,
                      answer: result.answer ?? escalation.answer,
                      retry: attemptAccepted(escalation.retry),
                    }
                  }),
                  lastSyncAt: response.receivedAt,
                  clockSkewMs: Date.parse(response.receivedAt) - Date.now(),
                  log: [...log, ...current.log].slice(0, 40),
                }
              })

              // Nothing was stored and everything was refused: another pass
              // would send the same items again.
              if (results.every((row) => row.status === 'rejected')) break
            } catch (error) {
              const message =
                error instanceof OfflineError
                  ? 'Signal dropped mid-batch'
                  : failureDetail(error, 'no reason given')
              failure = message

              set((current) => ({
                visits: current.visits.map((visit) =>
                  visitIds.has(visit.id)
                    ? { ...visit, retry: attemptFailed(visit.retry, message) }
                    : visit,
                ),
                referrals: current.referrals.map((referral) =>
                  referralIds.has(referral.id)
                    ? {
                        ...referral,
                        status: 'queued' as const,
                        retry: attemptFailed(referral.retry, message),
                      }
                    : referral,
                ),
                escalations: current.escalations.map((escalation) =>
                  escalationIds.has(escalation.id)
                    ? {
                        ...escalation,
                        status: 'queued' as const,
                        retry: attemptFailed(escalation.retry, message),
                      }
                    : escalation,
                ),
                log: [
                  logEntry(
                    `Sync stopped — ${message}. ${delivered} item(s) already stored; the rest stay queued.`,
                    'warn',
                  ),
                  ...current.log,
                ].slice(0, 40),
              }))
              if (error instanceof DistrictRequestError && error.status === 403) get().lockDevice()
              // Same rule as the morning sync: a 401 needs a fresh sign-in,
              // not another retry, so stop the session instead of looping.
              if (isSessionExpired(error)) get().signOut()
              break
            }
          }
        } finally {
          if (!failure) await get().refreshFieldProgress()
          const left = pendingNow()
          const remaining = left.visits.length + left.referrals.length + left.escalations.length
          set({ syncing: false })

          if (failure) {
            get().showToast(
              `${delivered} of ${totalPending} saved · ${remaining} still queued`,
              'warn',
            )
          } else if (refused > 0) {
            get().showToast(
              `${delivered} synced · ${refused} refused by the district`,
              'warn',
            )
          } else {
            get().showToast(
              delivered > 0 ? `${delivered} item${delivered === 1 ? '' : 's'} synced.` : 'Nothing new to send.',
              'ok',
            )
          }
        }
      },

      applyPendingPack: () => {
        const { pendingPack } = get()
        if (!pendingPack) return
        set((state) => ({
          protocol: pendingPack,
          pendingPack: null,
          visits: state.visits.map((visit) =>
            visit.completedAt
              ? visit
              : { ...visit, guidance: evaluateProtocol(pendingPack, visit.reason, visit.answers) },
          ),
          log: [
            logEntry(`Protocol ${pendingPack.version} installed. No app update needed.`, 'ok'),
            ...state.log,
          ].slice(0, 40),
        }))
        get().showToast(`Protocol ${pendingPack.version} is now on this device.`, 'ok')
      },

      showToast: (text, tone = 'info') => set({ toast: { id: uid('toast'), text, tone } }),
      dismissToast: () => set({ toast: null }),
      askAssistant: (ask) => set({ assistantAsk: ask }),
      clearAssistantAsk: () => set({ assistantAsk: null }),

      resetDevice: () => {
        // Wipe the key and ciphertext first, then reload into a fresh device. Writing
        // new state here would race the delete and recreate the old snapshot.
        void wipeVault(STORAGE_KEY).finally(() => window.location.reload())
      },
    }),
    {
      name: STORAGE_KEY,
      storage: createJSONStorage(() => createVaultStorage()),
      partialize: (state) => ({
        session: state.session,
        vaultOwner: state.vaultOwner,
        theme: state.theme,
        language: state.language,
        sidebarCollapsed: state.sidebarCollapsed,
        worker: state.worker,
        protocol: state.protocol,
        pendingPack: state.pendingPack,
        households: state.households,
        schedule: state.schedule,
        visits: state.visits,
        referrals: state.referrals,
        escalations: state.escalations,
        lastSyncAt: state.lastSyncAt,
        scheduleSyncedAt: state.scheduleSyncedAt,
        clockSkewMs: state.clockSkewMs,
        log: state.log,
      }),
      /**
       * The build is the authority for a pack's content and sign-off, not the
       * snapshot on the device: a pack written by an older build, or edited in
       * storage, is replaced by the shipped copy of the same version. Without
       * this, a stale snapshot would render guidance with no provenance.
       */
      merge: (persisted, current) => {
        const saved = (persisted ?? {}) as Partial<AppState>
        const escalations = saved.escalations?.map((item): Escalation =>
          item.status === 'answered' && !item.deskReply && (!item.answer || item.answer.simulated || (item.answer.source && item.answer.source !== 'desk'))
            ? { ...item, status: 'received' }
            : item)
        const shipped = (pack?: ProtocolPack | null) => pack
          ? PACKS.find((candidate) => candidate.version === pack.version &&
              (!isClinicallyReviewed(INITIAL_PACK) || isClinicallyReviewed(candidate))) ?? null
          : null

        return {
          ...current,
          ...saved,
          escalations: escalations ?? current.escalations,
          theme: readThemePreference() ?? saved.theme ?? current.theme,
          reviewedPacks: current.reviewedPacks,
          language: reviewedLocale(isLocale(saved.language) ? saved.language : current.language, current.reviewedPacks),
          protocol: shipped(saved.protocol) ?? current.protocol,
          pendingPack: shipped(saved.pendingPack),
        }
      },
      onRehydrateStorage: () => (state) => {
        state?.setHydrated()
      },
    },
  ),
)

/** Derived counts used by the status strips. */
export function useCounts() {
  return useApp(
    useShallow((state) => {
    const assigned = new Set(state.schedule.map((entry) => entry.id))
    const round = state.visits.filter((visit) => assigned.has(visit.id))
    const completed = state.visits.filter((visit) => visit.completedAt)
    const synced = completed.filter((visit) => visit.syncedAt)
    const referralsQueued = state.referrals.filter(
      (referral) => referral.status !== 'received' && referral.status !== 'rejected',
    )
    const referralsSent = state.referrals.filter((referral) => referral.status === 'received')
    const opinionsPending = state.escalations.filter(
      escalationPending,
    )
    const rejected =
      state.referrals.filter((referral) => referral.status === 'rejected').length +
      state.escalations.filter((escalation) => escalation.status === 'rejected').length +
      state.visits.filter((visit) => visit.syncRejectedAt).length
      return {
        total: round.length,
        completed: round.filter((visit) => visit.completedAt).length,
        drafts: state.visits.filter(visitInProgress).length,
        unsyncedVisits: completed.length - synced.length,
        referralsQueued: referralsQueued.length,
        referralsSent: referralsSent.length,
        opinionsPending: opinionsPending.length,
        rejected,
        waiting:
          state.visits.filter(visitPending).length +
          referralsQueued.length +
          opinionsPending.length,
      }
    }),
  )
}

export function visitHousehold(visit: VisitRecord, households: Household[]) {
  return households.find((household) => household.id === visit.householdId)
}
