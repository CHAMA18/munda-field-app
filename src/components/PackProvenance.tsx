import type { ProtocolPack } from '../types'
import { isClinicallyReviewed } from '../data/protocol'
import { provenanceDate, shortHash, verifyPack } from '../lib/provenance'
import { shortDate } from '../lib/time'
import { Icon } from './Icon'

export function PackProvenanceLine({ pack }: { pack: ProtocolPack }) {
  const { hash } = verifyPack(pack)
  const reviewed = isClinicallyReviewed(pack)
  const { provenance } = pack
  return (
    <p className={`prov${reviewed ? '' : ' prov--warn'}`}>
      <Icon name={reviewed ? 'shield' : 'refer'} size={13} />
      <span>
        Pack {pack.version} · {reviewed
          ? `Clinically reviewed by ${provenance.reviewer} · effective ${provenanceDate(provenance.effectiveFrom)}`
          : 'Illustrative guidance · district clinical approval pending'}
      </span>
      <code title={`Content hash ${hash}`}>{shortHash(hash)}</code>
    </p>
  )
}

export function PackProvenanceCard({ pack }: { pack: ProtocolPack }) {
  const { hash, verified } = verifyPack(pack)
  const reviewed = isClinicallyReviewed(pack)
  const { provenance } = pack
  return (
    <section className={`prov-card${reviewed ? '' : ' prov-card--warn'}`}>
      <header className="prov-card-head">
        <span className="eyebrow">Provenance</span>
        <span className={`chip chip--xs ${reviewed ? 'chip--ok' : 'chip--warn'}`}>
          {reviewed ? 'District clinical approval verified' : 'Illustrative pack'}
        </span>
      </header>
      <dl className="detail-list detail-list--tight">
        {reviewed && <>
          <div><dt>Written by</dt><dd>{provenance.author}<span>{provenance.authorRole}</span></dd></div>
          <div><dt>Reviewed by</dt><dd>{provenance.reviewer}<span>{provenance.reviewerRole} · {provenanceDate(provenance.reviewedAt)}</span></dd></div>
          <div><dt>Effective</dt><dd>{provenanceDate(provenance.effectiveFrom)}</dd></div>
        </>}
        <div><dt>Published</dt><dd>{shortDate(pack.publishedAt)}</dd></div>
        <div>
          <dt>Content hash</dt>
          <dd className="prov-hash"><code>{hash}</code>
            <span>{verified ? 'Matches the published content hash' : 'Content integrity check failed'}</span>
          </dd>
        </div>
      </dl>
    </section>
  )
}
