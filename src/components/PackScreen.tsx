import { useApp } from '../store'
import { REASON_LABEL } from '../data/labels'
import { shortDate } from '../lib/time'
import { toneLabel } from '../lib/engine'
import type { VisitReason } from '../types'
import { Icon } from './Icon'
import { PackProvenanceCard } from './PackProvenance'

const REASONS: VisitReason[] = ['anc', 'newborn', 'growth', 'illness']

export function PackScreen({ onOpenProfile }: { onOpenProfile: () => void }) {
  const protocol = useApp((state) => state.protocol)
  const pendingPack = useApp((state) => state.pendingPack)
  const worker = useApp((state) => state.worker)
  const referrals = useApp((state) => state.referrals)
  const escalations = useApp((state) => state.escalations)

  return (
    <div className="screen-body">
      <section className="disclaimer-card">
        <span className="disclaimer-icon">
          <Icon name="shield" size={18} />
        </span>
        <div>
          <strong>Support, not diagnosis</strong>
          <p>{protocol.disclaimer}</p>
        </div>
      </section>

      <section className="pack-head">
        <p className="eyebrow">Protocol pack</p>
        <h2>{protocol.title}</h2>
        <div className="pack-meta">
          <span className="chip chip--neutral">v{protocol.version}</span>
          <span className="chip chip--neutral">Published {shortDate(protocol.publishedAt)}</span>
        </div>
        <p className="pack-source">{protocol.source}</p>
        {pendingPack && (
          <p className="pack-update">
            <Icon name="plus" size={13} /> {pendingPack.version} is ready in the Sync tab.
          </p>
        )}
      </section>

      <PackProvenanceCard pack={protocol} />

      <section className="pack-section">
        <header className="section-head">
          <h2>What it covers</h2>
          <span className="chip chip--neutral chip--xs">{protocol.rules.length} rules</span>
        </header>
        <div className="pack-grid">
          {REASONS.map((reason) => {
            const rules = protocol.rules.filter((rule) => rule.appliesTo.includes(reason))
            const referrals = rules.filter((rule) => rule.referral)
            return (
              <div className="pack-tile" key={reason}>
                <span className="pack-tile-label">{REASON_LABEL[reason]}</span>
                <strong>{rules.length}</strong>
                <span className="pack-tile-sub">
                  {referrals.length} with a referral threshold
                </span>
              </div>
            )
          })}
        </div>
      </section>

      <section className="pack-section">
        <header className="section-head">
          <h2>Every rule, in plain language</h2>
        </header>
        <div className="rules">
          {protocol.rules.map((rule) => (
            <details className={`rule rule--${rule.tone}`} key={rule.id}>
              <summary>
                <span className="rule-tone">{toneLabel(rule.tone)}</span>
                <span className="rule-title">{rule.title}</span>
                <Icon name="chevron" size={15} className="rule-chevron" />
              </summary>
              <div className="rule-body">
                <p className="rule-ref">{rule.protocolRef}</p>
                <p className="rule-note">{rule.note}</p>
                <ol className="g-steps">
                  {rule.steps.map((step) => (
                    <li key={step}>{step}</li>
                  ))}
                </ol>
                {rule.referral && (
                  <p className="rule-referral">
                    <Icon name="refer" size={14} />
                    {rule.referral.reason} ·{' '}
                    {rule.referral.urgency === 'immediate' ? 'go now' : 'same day'}
                  </p>
                )}
                <p className="rule-applies">
                  Applies to: {rule.appliesTo.map((reason) => REASON_LABEL[reason]).join(', ')}
                </p>
              </div>
            </details>
          ))}
        </div>
      </section>

      <section className="pack-section about">
        <header className="section-head">
          <h2>On this device</h2>
        </header>
        <dl className="detail-list detail-list--tight">
          <div>
            <dt>Worker</dt>
            <dd>
              {worker?.name ?? 'Not loaded yet'}
              <span>{worker?.role ?? 'Run a morning sync to load this profile'}</span>
            </dd>
          </div>
          <div>
            <dt>Clinic</dt>
            <dd>
              {worker?.clinicName ?? '—'}
              <span>{worker?.district ?? ''}</span>
            </dd>
          </div>
          <div>
            <dt>On device</dt>
            <dd>
              {protocol.rules.length} rules · {referrals.length} referral
              {referrals.length === 1 ? '' : 's'} · {escalations.length} second opinion
              {escalations.length === 1 ? '' : 's'}
            </dd>
          </div>
        </dl>
        <p className="hint">
          The pack, the household list and every visit are stored on this device, so a day without
          signal changes nothing about the visit.
        </p>
        <div className="pref-row">
          <span className="pref-label">
            <strong>Records on this device</strong>
            <span>Encrypted from your field passcode</span>
          </span>
          <span className="chip chip--ok chip--xs">
            <Icon name="lock" size={11} /> AES-256
          </span>
        </div>

        <button type="button" className="btn btn--outline" onClick={onOpenProfile}>
          Manage records on this device
        </button>
      </section>
    </div>
  )
}
