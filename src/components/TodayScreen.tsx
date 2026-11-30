import { useState } from 'react'
import { useApp, useCounts } from '../store'
import { REASON_LABEL } from '../data/labels'
import { clock, durationLabel, relative } from '../lib/time'
import { useOfflineReadiness } from './OfflineReadiness'
import { Icon } from './Icon'
import { WalkInSheet } from './WalkInSheet'
import type { Household, Referral, VisitRecord } from '../types'

export function TodayScreen({
  onOpenVisit,
  onOpenSync,
}: {
  onOpenVisit: (id: string) => void
  onOpenSync: () => void
}) {
  const [walkInOpen, setWalkInOpen] = useState(false)
  const visits = useApp((state) => state.visits)
  const households = useApp((state) => state.households)
  const referrals = useApp((state) => state.referrals)
  const protocol = useApp((state) => state.protocol)
  const schedule = useApp((state) => state.schedule)
  const pendingPack = useApp((state) => state.pendingPack)
  const syncing = useApp((state) => state.syncing)
  const scheduleSyncedAt = useApp((state) => state.scheduleSyncedAt)
  const morningSync = useApp((state) => state.morningSync)
  const offline = useOfflineReadiness()
  const counts = useCounts()

  const householdsById = new Map(households.map((household) => [household.id, household]))
  const timeById = new Map(schedule.map((entry) => [entry.id, entry.time]))
  const rows = visits.flatMap((visit) => {
    if (!timeById.has(visit.id)) return []
    const household = householdsById.get(visit.householdId)
    return household ? [{ visit, household }] : []
  })
  // A walk-in has no slot in the schedule, so it is listed on its own and never
  // counted as part of the district's round.
  const walkInRows = visits.flatMap((visit) => {
    if (!visit.walkIn) return []
    const household = householdsById.get(visit.householdId)
    return household ? [{ visit, household }] : []
  })

  const villages = Array.from(new Set(rows.map((row) => row.household.village)))
  const remaining = rows.filter((row) => !row.visit.completedAt).length
  const furthest = rows.length ? Math.max(...rows.map((row) => row.household.distanceKm)) : 0
  const progress = counts.total === 0 ? 0 : Math.round((counts.completed / counts.total) * 100)

  return (
    <div className="screen-body">
      <section className="today-hero">
        <div className="hero-top">
          <span className="hero-eyebrow">Today's round</span>
          <span className="hero-chip">
            <Icon name="shield" size={13} /> {offline.label}
          </span>
        </div>
        <div className="hero-count">
          <span className="hero-num">{remaining}</span>
          <span className="hero-unit">
            home{remaining === 1 ? '' : 's'}
            <br />
            still to visit
          </span>
        </div>
        <p className="hero-sub">
          {rows.length === 0 ? (
            'No homes are assigned to this device yet. Run a morning sync to pull the round.'
          ) : (
            <>
              {villages.length} villages <span className="dot-sep">·</span> furthest{' '}
              {furthest.toFixed(1)} km from the clinic <span className="dot-sep">·</span>{' '}
              {counts.completed} of {counts.total} recorded
            </>
          )}
        </p>
        <div className="hero-progress">
          <div className="hero-progress-bar">
            <span style={{ width: `${progress}%` }} />
          </div>
          {counts.referralsQueued > 0 && (
            <span className="hero-alert">{counts.referralsQueued} referral queued</span>
          )}
        </div>
      </section>

      <section className="card brief">
        <div className="card-head">
          <p className="eyebrow">Before you leave</p>
          <span className={`chip chip--${syncing ? 'info' : 'ok'}`}>
            {syncing ? 'Working…' : 'On this device'}
          </span>
        </div>
        <ul className="brief-rows">
          <li>
            <Icon name="check" size={15} />
            <span>
              <strong>{rows.length} households</strong> · {villages.length} villages
            </span>
          </li>
          <li>
            <Icon name="book" size={15} />
            <span>
              Protocol <strong>{protocol.version}</strong>
              {pendingPack && <em className="brief-flag"> update {pendingPack.version} ready</em>}
            </span>
          </li>
          <li>
            <Icon name="clock" size={15} />
            <span>List downloaded {relative(scheduleSyncedAt)}</span>
          </li>
        </ul>
        <button className="btn btn--outline btn--full" onClick={() => void morningSync()} disabled={syncing}>
          <Icon name="sync" size={16} />
          {syncing ? 'Syncing…' : 'Run morning sync'}
        </button>
        <p className="hint">
          Pulls the list, the schedule and the current protocol pack. Do this where there is signal.
        </p>
      </section>

      <button className="progress-strip" onClick={onOpenSync}>
        <span className="progress-strip-main">
          <strong>
            {counts.completed} of {counts.total} visits recorded
          </strong>
          <span>
            {counts.waiting === 0
              ? 'Nothing waiting to send'
              : `${counts.waiting} item${counts.waiting === 1 ? '' : 's'} waiting for signal`}
          </span>
        </span>
        <Icon name="chevron" size={16} />
      </button>

      <button className="btn btn--outline btn--full walkin-cta" onClick={() => setWalkInOpen(true)}>
        <Icon name="plus" size={16} /> Log a visit not on the round
      </button>

      {rows.length === 0 && (
        <p className="empty">
          The district has not assigned a round to this worker. Run the morning sync above to pull
          it. You can still log a visit you made today with the button above.
        </p>
      )}

      {villages.map((village) => {
        const villageRows = rows
          .filter((row) => row.household.village === village)
          .sort((a, b) =>
            (timeById.get(a.visit.id) ?? '99:99').localeCompare(timeById.get(b.visit.id) ?? '99:99'),
          )

        return (
          <section className="village" key={village}>
            <header className="village-head">
              <div>
                <h2>{village}</h2>
                <p>
                  {villageRows.length} visit{villageRows.length === 1 ? '' : 's'}
                </p>
              </div>
              <span className="village-count">{villageRows.length}</span>
            </header>

            <div className="visit-list">
              {villageRows.map(({ visit, household }) => (
                <VisitCard
                  key={visit.id}
                  visit={visit}
                  household={household}
                  time={timeById.get(visit.id) ?? clock(visit.startedAt)}
                  referral={referrals.find((row) => row.visitId === visit.id)}
                  onOpen={onOpenVisit}
                />
              ))}
            </div>
          </section>
        )
      })}

      {walkInRows.length > 0 && (
        <section className="village" aria-label="Not on the round">
          <header className="village-head">
            <div>
              <h2>Not on the round</h2>
              <p>Added on this device · syncs with the same receipt</p>
            </div>
            <span className="village-count">{walkInRows.length}</span>
          </header>

          <div className="visit-list">
            {walkInRows
              .slice()
              .sort((a, b) => a.visit.startedAt.localeCompare(b.visit.startedAt))
              .map(({ visit, household }) => (
                <VisitCard
                  key={visit.id}
                  visit={visit}
                  household={household}
                  time={clock(visit.startedAt)}
                  referral={referrals.find((row) => row.visitId === visit.id)}
                  onOpen={onOpenVisit}
                />
              ))}
          </div>
        </section>
      )}

      <p className="screen-foot-note">
        <Icon name="offline" size={14} /> All records stay on this device until you sync. Guidance
        comes from the protocol pack, not from a live connection.
      </p>

      {walkInOpen && (
        <WalkInSheet onClose={() => setWalkInOpen(false)} onOpenVisit={onOpenVisit} />
      )}
    </div>
  )
}

function VisitCard({
  visit,
  household,
  time,
  referral,
  onOpen,
}: {
  visit: VisitRecord
  household: Household
  time: string
  referral: Referral | undefined
  onOpen: (id: string) => void
}) {
  const done = Boolean(visit.completedAt)
  const touched = Object.keys(visit.answers).length > 0
  const dangerDraft = !done && touched && visit.guidance.some((item) => item.referral)

  const status = referral
    ? referral.status === 'received'
      ? 'Referral received'
      : 'Referral queued'
    : done
      ? 'Recorded'
      : dangerDraft
        ? 'Danger sign'
        : touched
          ? 'In progress'
          : 'Not started'
  const tone = referral
    ? referral.status === 'received'
      ? 'ok'
      : 'warn'
    : done
      ? 'ok'
      : dangerDraft
        ? 'danger'
        : 'neutral'

  return (
    <button
      className={`visit-card${done ? ' visit-card--done' : ''}${visit.walkIn ? ' visit-card--walkin' : ''}`}
      onClick={() => onOpen(visit.id)}
    >
      <span className="visit-time">
        {time}
        <span className="visit-dot" />
      </span>
      <span className="visit-main">
        <span className="visit-top">
          <span className={`reason reason--${visit.reason}`}>{REASON_LABEL[visit.reason]}</span>
          {visit.walkIn && <span className="chip chip--info chip--xs">Walk-in</span>}
          <span className={`chip chip--${tone} chip--xs`}>{status}</span>
        </span>
        <span className="visit-name">{household.label}</span>
        <span className="visit-meta">
          {visit.walkIn
            ? `${household.village} · not on the district round`
            : `${household.childAge ?? household.summary.split('·')[0]} · H-${household.houseNo.replace('H-', '')} · ${household.distanceKm} km`}
        </span>
      </span>
      <Icon name="chevron" size={16} className="visit-chevron" />
    </button>
  )
}
