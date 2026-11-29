import { useEffect, useState, type ReactNode } from 'react'
import { Icon } from '../components/Icon'
import { LATEST_PACK, PROTOCOL_V1, PROTOCOL_V2 } from '../data/protocol'
import { Lockup, Mark } from './Logo'

/* ------------------------------------------------------------------ */
/*  Data                                                               */
/* ------------------------------------------------------------------ */

const MOMENTS = [
  {
    time: '06:40',
    title: 'At the clinic, before the walk',
    text: 'Morning sync pulls today’s eight households, the visiting order and protocol 2026.11-r1. The pack, the list and the schedule are now on the phone.',
    tag: 'Downloaded',
    tone: 'download',
  },
  {
    time: '08:20',
    title: 'Chikwanda · a feeding check',
    text: 'Baby Sibanda is three months old. The pack walks her through attachment, feeds in the last 24 hours, and the vaccines due this week.',
    tag: 'On device',
    tone: 'local',
  },
  {
    time: '09:40',
    title: 'Nyamhunga · six days old',
    text: 'The baby is not feeding and breathing fast. Two emergency rules fire. The guidance is on screen before anything is sent anywhere.',
    tag: 'Danger sign',
    tone: 'danger',
  },
  {
    time: '09:42',
    title: 'The referral leaves the visit',
    text: 'Household, landmark, 4.2 km and the sign that triggered it. Queued with a timestamp, because there is no signal to send it.',
    tag: 'Queued',
    tone: 'queue',
  },
  {
    time: '11:15',
    title: 'Mapfumo · the picture that fits no rule',
    text: 'She asks for a second opinion. The summary carries no name, no phone number and no house number. It waits beside the local guidance.',
    tag: 'Queued',
    tone: 'queue',
  },
  {
    time: '17:28',
    title: 'The school fence · one bar',
    text: 'The batch goes: eight visit records, one referral, one escalation. No retyping at night, no paper form in a bag.',
    tag: 'Synced',
    tone: 'online',
  },
  {
    time: '17:31',
    title: 'Chikwanda · the receipt',
    text: 'The clinic acknowledges the referral with a time. The worker sees it on the same phone that had no signal eight hours earlier.',
    tag: 'Received',
    tone: 'online',
  },
]

const PHONE_HAS = [
  'The protocol pack, versioned and signed',
  'Rule evaluation and danger-sign flags',
  'The visit record, notes and answers',
  'Referral and escalation queues',
  'Today’s list, order and landmarks',
]

const DISTRICT_HAS = [
  'Second opinions on mixed pictures',
  'The record of record for the district',
  'A referral receipt back to the worker',
  'Protocol versions published to phones',
  'An audit trail for every visit',
]

const PRINCIPLES = [
  {
    title: 'Approved content only',
    text: 'Nothing is invented for the demo. The pack is an adaptation of published danger-sign approaches, and it says so on every screen that shows guidance.',
  },
  {
    title: 'No black box at the bedside',
    text: 'Each card names the rule that fired and the pack section it came from, so a worker can see why the phone is telling her this.',
  },
  {
    title: 'The clinic decides',
    text: 'Referral and escalation hand a person to a clinician. The app never closes a case, never reassures on its own, never replaces the walk to the clinic.',
  },
]

const STEPS = [
  {
    title: 'Protocol pack',
    text: `A versioned pack: ${LATEST_PACK.rules.length} rules, each with the section it came from and the steps in plain language.`,
  },
  {
    title: 'Rules engine',
    text: 'Answers in, ordered steps and flags out. No network, no model call, no waiting.',
  },
  {
    title: 'Local record',
    text: 'Every visit is written to the phone before the next question is asked.',
  },
  {
    title: 'Queue',
    text: 'Referrals and escalations wait with a timestamp and a retry, not a spinner.',
  },
  {
    title: 'One batch',
    text: 'At the signal point the queue is sent in a single idempotent request.',
  },
  {
    title: 'Receipt',
    text: 'The district returns one acknowledgement per referral and one answer per escalation.',
  },
]

const FIREBASE = [
  { name: 'AI Logic', role: 'Gemini on the device and in the cloud, behind one interface.' },
  { name: 'Firestore', role: 'Visits, referrals and escalations, scoped to a clinic.' },
  { name: 'Authentication', role: 'The worker and her clinic — not a device id.' },
  { name: 'Remote Config', role: 'The protocol version a phone should be running.' },
  { name: 'App Check', role: 'Guards the sync and escalation endpoints.' },
]

/* ------------------------------------------------------------------ */
/*  Small pieces                                                       */
/* ------------------------------------------------------------------ */

function useReveal() {
  useEffect(() => {
    const nodes = Array.from(document.querySelectorAll<HTMLElement>('[data-reveal]'))
    if (!('IntersectionObserver' in window)) {
      nodes.forEach((node) => node.classList.add('is-in'))
      return
    }
    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            entry.target.classList.add('is-in')
            observer.unobserve(entry.target)
          }
        })
      },
      { rootMargin: '0px 0px -10% 0px', threshold: 0.06 },
    )
    nodes.forEach((node) => observer.observe(node))
    return () => observer.disconnect()
  }, [])
}

function usePastHero() {
  const [past, setPast] = useState(false)
  useEffect(() => {
    const onScroll = () => {
      const hero = document.querySelector('.hero')
      const end = hero ? hero.getBoundingClientRect().bottom : window.innerHeight
      setPast(end < 96)
    }
    onScroll()
    window.addEventListener('scroll', onScroll, { passive: true })
    window.addEventListener('resize', onScroll)
    return () => {
      window.removeEventListener('scroll', onScroll)
      window.removeEventListener('resize', onScroll)
    }
  }, [])
  return past
}

function Contours({ className = '', light = false }: { className?: string; light?: boolean }) {
  const lines = Array.from({ length: 17 }, (_, index) => {
    const y = 30 + index * 38
    const bend = index % 2 === 0 ? 1 : -1
    return `M -80 ${y} C 130 ${y - 44 * bend}, 250 ${y + 56 * bend}, 430 ${
      y - 10 * bend
    } S 700 ${y + 48 * bend}, 980 ${y - 30 * bend}`
  })
  return (
    <svg
      className={`contours ${light ? 'contours--light' : ''} ${className}`}
      viewBox="0 0 900 700"
      preserveAspectRatio="xMidYMid slice"
      aria-hidden="true"
      focusable="false"
    >
      {lines.map((d, index) => (
        <path key={index} d={d} fill="none" stroke="currentColor" strokeWidth="1" />
      ))}
    </svg>
  )
}

function SectionHead({
  index,
  label,
  title,
  lede,
  light = false,
}: {
  index: string
  label: string
  title: ReactNode
  lede?: string
  light?: boolean
}) {
  return (
    <header className={`sec-head${light ? ' sec-head--light' : ''}`} data-reveal>
      <p className="sec-label">
        <span className="sec-num">{index}</span>
        {label}
      </p>
      <h2 className="sec-title">{title}</h2>
      {lede && <p className="sec-lede">{lede}</p>}
    </header>
  )
}

/* ------------------------------------------------------------------ */
/*  Hero device                                                        */
/* ------------------------------------------------------------------ */

function DeviceDemo() {
  const [online, setOnline] = useState(false)
  const [referred, setReferred] = useState(false)

  const state = referred && online ? 'sent' : referred ? 'queued' : 'idle'
  const caption =
    state === 'sent'
      ? 'Received at the clinic. The same phone had no signal all morning.'
      : state === 'queued'
        ? 'Queued with a timestamp. Nothing is lost on the walk to the road.'
        : 'This is the live screen, not a screenshot. Tap Refer today, then find signal.'

  return (
    <div className="device-shell" data-reveal>
      <div className="device">
        <div className="device-bar">
          <span className="d-time">09:41</span>
          <button
            className={`d-signal${online ? ' d-signal--on' : ''}`}
            onClick={() => setOnline((value) => !value)}
            aria-pressed={online}
            aria-label="Toggle signal"
          >
            <span className="d-dot" />
            {online ? 'Signal' : 'No signal'}
            <Icon name={online ? 'signal' : 'offline'} size={13} />
          </button>
        </div>

        <div className="device-appbar">
          <p className="d-eyebrow">Newborn · Nyamhunga</p>
          <h3 className="d-title">Baby of Nomsa Dube</h3>
          <p className="d-sub">6 days · H-119 · 4.2 km · 56 min walk</p>
        </div>

        <div className="device-body">
          <article className="d-g d-g--danger">
            <div className="d-g-head">
              <span className="d-tag">Emergency</span>
              <span className="d-ref">Newborn danger signs</span>
            </div>
            <h4>Not feeding well — refer today</h4>
            <p className="d-note">A newborn who stops feeding can become sick very quickly.</p>
            <ol className="d-steps">
              <li>Refer now. Do not wait for tomorrow.</li>
              <li>Keep the baby skin-to-skin while transport is arranged.</li>
            </ol>
          </article>

          <article className="d-g d-g--danger">
            <div className="d-g-head">
              <span className="d-tag">Emergency</span>
              <span className="d-ref">Danger signs · breathing</span>
            </div>
            <h4>Fast breathing — refer now</h4>
            <p className="d-note">Possible infection in a newborn.</p>
          </article>

          <div className={`d-queue d-queue--${state}`} aria-live="polite">
            {state === 'idle' && (
              <>
                <Icon name="offline" size={14} />
                <span>8 visits on this phone · queue empty</span>
              </>
            )}
            {state === 'queued' && (
              <>
                <Icon name="clock" size={14} />
                <span>Referral queued · 09:42 · waits for signal</span>
              </>
            )}
            {state === 'sent' && (
              <>
                <Icon name="check" size={14} />
                <span>Referral received · Chikwanda Clinic 17:31</span>
              </>
            )}
          </div>
        </div>

        <div className="device-foot">
          <div className="d-status">
            <span className="d-pulse" />
            Referral recommended today
          </div>
          <div className="d-actions">
            <span className="d-btn">Second opinion</span>
            <button
              className={`d-btn d-btn--clay${referred ? ' d-btn--done' : ''}`}
              onClick={() => setReferred(true)}
              disabled={referred}
            >
              {referred ? 'Queued ✓' : 'Refer today'}
            </button>
          </div>
        </div>
      </div>
      <p className="device-caption">
        <span className="caption-mark" />
        {caption}
      </p>
    </div>
  )
}

/* ------------------------------------------------------------------ */
/*  Page                                                               */
/* ------------------------------------------------------------------ */

export default function Landing() {
  useReveal()
  const pastHero = usePastHero()
  const [version, setVersion] = useState<'r1' | 'r2'>('r2')

  return (
    <div className="site" id="top">
      <div className="progress" aria-hidden="true" />

      <header className={`nav${pastHero ? ' nav--scrolled' : ' nav--film'}`}>
        <div className="nav-inner">
          <a className="brand" href="#top" aria-label="Munda home">
            <Lockup tone={pastHero ? 'dark' : 'light'} />
          </a>
          <nav className="nav-links" aria-label="Sections">
            <a href="#day">One round</a>
            <a href="#split">The split</a>
            <a href="#protocol">Protocol</a>
            <a href="#safety">Safety</a>
          </nav>
          <div className="nav-auth">
            <a className="nav-cta" href="/app.html?mode=register">
              Register
              <Icon name="refer" size={15} />
            </a>
            <a className="nav-login" href="/app.html">
              Login
            </a>
          </div>
        </div>
      </header>

      <main>
        {/* ---------------- hero ---------------- */}
        <section className="hero">
          <div className="hero-media" aria-hidden="true">
            <video
              className="hero-video"
              autoPlay
              muted
              loop
              playsInline
              preload="auto"
              poster="/video/dawn-poster.jpg"
            >
              <source src="/video/dawn.mp4" type="video/mp4" />
            </video>
          </div>
          <div className="hero-veil" aria-hidden="true" />
          <p className="hero-scene" aria-hidden="true">
            Chikwanda valley · first light, 05:52
          </p>
          <div className="wrap hero-inner">
            <div className="hero-copy">
              <p className="kicker">
                <span className="kicker-dot" />
                Maternal &amp; child health, offline first
              </p>
              <h1 className="hero-title">
                The clinic is <em>half a day</em> away.
                <br />
                The record still gets there.
              </h1>
              <p className="hero-lede">
                Munda is a field app for community health workers where signal is a place you
                walk to, not a promise. The protocol pack lives on the phone. Referrals queue with
                a timestamp and leave the moment she reaches the school.
              </p>
              <div className="hero-actions">
                <a className="btn btn--clay" href="/app.html">
                  Open the field app
                  <Icon name="refer" size={16} />
                </a>
                <a className="btn btn--quiet" href="#day">
                  Follow one round
                </a>
              </div>
              <p className="hero-note">
                Staff access only: a confirmed clinic email, a place on the district roster, and
                the round assigned at the morning sync. The app opens offline once that phone is
                provisioned.
              </p>
              <dl className="hero-facts">
                <div>
                  <dt>{LATEST_PACK.rules.length}</dt>
                  <dd>protocol rules on the phone</dd>
                </div>
                <div>
                  <dt>0</dt>
                  <dd>bars needed at the household</dd>
                </div>
                <div>
                  <dt>1</dt>
                  <dd>batch at the signal point</dd>
                </div>
              </dl>
            </div>
            <div className="hero-device">
              <DeviceDemo />
            </div>
          </div>
        </section>

        {/* ---------------- proof strip ---------------- */}
        <section className="strip" aria-label="What Munda guarantees">
          <div className="wrap strip-inner">
            <span>Works with no signal</span>
            <i />
            <span>Referrals timestamped</span>
            <i />
            <span>Protocol updates without an app store</span>
            <i />
            <span>De-identified escalation</span>
          </div>
        </section>

        {/* ---------------- the day ---------------- */}
        <section className="section day" id="day">
          <div className="wrap">
            <SectionHead
              index="01"
              label="One round"
              title={
                <>
                  Seven moments in a <em>half-day walk</em>.
                </>
              }
              lede="Tendai covers 80 households across three villages. Chikwanda sits by the clinic; Mapfumo is a seven-kilometre walk with signal only at the river crossing. This is the shape of a Tuesday."
            />

            <div className="day-grid">
              <aside className="day-aside" data-reveal>
                <div className="aside-card">
                  <p className="aside-label">Today</p>
                  <p className="aside-big">8</p>
                  <p className="aside-sub">households · 3 villages</p>
                  <div className="aside-rule" />
                  <dl className="aside-list">
                    <div>
                      <dt>Furthest</dt>
                      <dd>7.1 km · Mapfumo</dd>
                    </div>
                    <div>
                      <dt>Signal</dt>
                      <dd>School fence, main road</dd>
                    </div>
                    <div>
                      <dt>Protocol</dt>
                      <dd>2026.11-r1</dd>
                    </div>
                  </dl>
                </div>
                <p className="aside-note">
                  The list, the order and the pack are downloaded before she leaves. The rest of
                  the day needs no network at all.
                </p>
              </aside>

              <ol className="timeline">
                {MOMENTS.map((moment, index) => (
                  <li
                    className="moment"
                    key={moment.time}
                    data-reveal
                    style={{ transitionDelay: `${Math.min(index, 5) * 55}ms` }}
                  >
                    <span className="moment-time">{moment.time}</span>
                    <span className={`moment-dot moment-dot--${moment.tone}`} />
                    <div className="moment-body">
                      <div className="moment-head">
                        <h3>{moment.title}</h3>
                        <span className={`tag tag--${moment.tone}`}>{moment.tag}</span>
                      </div>
                      <p>{moment.text}</p>
                    </div>
                  </li>
                ))}
              </ol>
            </div>
          </div>
        </section>

        {/* ---------------- the split ---------------- */}
        <section className="split" id="split">
          <Contours className="split-contours" light />
          <div className="wrap">
            <SectionHead
              index="02"
              label="The split"
              light
              title={
                <>
                  The split is <em>the product</em>.
                </>
              }
              lede="A local model that only works online is a demo. A cloud model that only works in the district office is a brochure. Munda runs the approved rules on the phone and sends only what the rules cannot settle."
            />

            <div className="split-grid">
              <div className="split-col" data-reveal>
                <div className="split-head">
                  <span className="split-icon">
                    <Icon name="offline" size={18} />
                  </span>
                  <div>
                    <h3>On the phone</h3>
                    <p>Always</p>
                  </div>
                </div>
                <ul className="split-list">
                  {PHONE_HAS.map((item) => (
                    <li key={item}>
                      <span className="tick" />
                      {item}
                    </li>
                  ))}
                </ul>
                <p className="split-foot">No network. No model call. No waiting.</p>
              </div>

              <div className="split-link" aria-hidden="true">
                <span className="split-link-line" />
                <span className="split-link-label">
                  one batch,
                  <br />
                  at the signal
                </span>
                <span className="split-link-line" />
              </div>

              <div className="split-col split-col--cloud" data-reveal>
                <div className="split-head">
                  <span className="split-icon">
                    <Icon name="cloud" size={18} />
                  </span>
                  <div>
                    <h3>At the district</h3>
                    <p>When there is signal</p>
                  </div>
                </div>
                <ul className="split-list">
                  {DISTRICT_HAS.map((item) => (
                    <li key={item}>
                      <span className="tick tick--cloud" />
                      {item}
                    </li>
                  ))}
                </ul>
                <p className="split-foot">De-identified. Queued. Idempotent per visit.</p>
              </div>
            </div>

            <p className="split-note" data-reveal>
              The local path is not a fallback. It is the default, and the cloud path is the
              exception that gets a second pair of eyes.
            </p>
          </div>
        </section>

        {/* ---------------- referral ---------------- */}
        <section className="section referral" id="escalation">
          <div className="wrap">
            <SectionHead
              index="03"
              label="Escalation"
              title={
                <>
                  She does not wait for a reply <em>to act</em>.
                </>
              }
              lede="Guidance appears first, from the pack, in plain language. The referral is one tap from the rule that fired. The clinic gets the household, the location and the danger sign — and the worker gets a receipt."
            />

            <div className="ref-grid">
              <article className="ref-card ref-card--guide" data-reveal>
                <div className="ref-card-head">
                  <span className="tag tag--danger">Emergency</span>
                  <span className="ref-card-ref">Field guide · Newborn danger signs</span>
                </div>
                <h3>Not feeding well — refer today</h3>
                <p className="ref-note">A newborn who stops feeding can become sick very quickly.</p>
                <ol className="ref-steps">
                  <li>Refer now. Do not wait for tomorrow.</li>
                  <li>Keep the baby skin-to-skin while transport is arranged.</li>
                  <li>Tell the clinic the feeding changed, and when.</li>
                </ol>
                <p className="ref-caution">
                  <Icon name="shield" size={13} /> Decision support, not a diagnosis.
                </p>
              </article>

              <div className="ref-flow" data-reveal>
                <div className="ref-step">
                  <span className="ref-step-time">09:42</span>
                  <span className="ref-step-body">
                    <strong>Queued</strong>
                    <em>Household, landmark, 4.2 km, the sign that fired.</em>
                  </span>
                </div>
                <div className="ref-step">
                  <span className="ref-step-time">17:28</span>
                  <span className="ref-step-body">
                    <strong>Sent</strong>
                    <em>One batch, at the school fence.</em>
                  </span>
                </div>
                <div className="ref-step ref-step--ok">
                  <span className="ref-step-time">17:31</span>
                  <span className="ref-step-body">
                    <strong>Received</strong>
                    <em>Chikwanda Rural Clinic acknowledges the referral.</em>
                  </span>
                </div>
              </div>

              <article className="ref-card ref-card--receipt" data-reveal>
                <div className="ref-receipt-top">
                  <span className="receipt-check">
                    <Icon name="check" size={15} />
                  </span>
                  <span>Referral received</span>
                </div>
                <p className="ref-receipt-time">17:31 · Chikwanda Rural Clinic</p>
                <dl className="ref-receipt-list">
                  <div>
                    <dt>Household</dt>
                    <dd>Baby of Nomsa Dube · 6 days</dd>
                  </div>
                  <div>
                    <dt>Where</dt>
                    <dd>H-119, Nyamhunga · third homestead after the school fence</dd>
                  </div>
                  <div>
                    <dt>Why</dt>
                    <dd>Newborn not feeding · fast breathing</dd>
                  </div>
                </dl>
                <p className="ref-receipt-note">
                  The worker sees this on the same phone that was offline all morning.
                </p>
              </article>
            </div>
          </div>
        </section>

        {/* ---------------- protocol ---------------- */}
        <section className="section protocol" id="protocol">
          <div className="wrap">
            <SectionHead
              index="04"
              label="Protocol"
              title={
                <>
                  A new rule, without an <em>app update</em>.
                </>
              }
              lede="The district publishes a pack version. Phones pick it up at the next morning sync, keep running the old one until the download completes, and switch without losing a visit."
            />

            <div className="proto-grid">
              <div className="proto-panel" data-reveal>
                <div className="seg2" role="group" aria-label="Protocol version">
                  <button
                    className={version === 'r1' ? 'on' : ''}
                    onClick={() => setVersion('r1')}
                    aria-pressed={version === 'r1'}
                  >
                    2026.11-r1
                  </button>
                  <button
                    className={version === 'r2' ? 'on' : ''}
                    onClick={() => setVersion('r2')}
                    aria-pressed={version === 'r2'}
                  >
                    2026.11-r2
                    <span className="seg-new">new</span>
                  </button>
                </div>

                <div className="proto-meta">
                  <span>
                    {(version === 'r2' ? PROTOCOL_V2 : PROTOCOL_V1).rules.length} rules
                  </span>
                  <span className="dot" />
                  <span>{version === 'r2' ? 'Published 24 Nov' : 'Published 2 Nov'}</span>
                  <span className="dot" />
                  <span>Signed by the district</span>
                </div>

                <p className="proto-list-label">Three of them, as the phone shows them</p>

                <ul className={`proto-rules proto-rules--${version}`} key={version}>
                  {version === 'r2' && (
                    <li className="proto-rule proto-rule--new">
                      <span className="proto-badge">New</span>
                      <div>
                        <strong>Yellow face only — feed often, check in two days</strong>
                        <p>
                          Feed eight times a day, look again in daylight, refer the same day if it
                          reaches the palms or the baby stops feeding.
                        </p>
                      </div>
                    </li>
                  )}
                  <li className="proto-rule">
                    <span className="proto-badge proto-badge--quiet">
                      {version === 'r2' ? 'Revised' : 'Rule'}
                    </span>
                    <div>
                      <strong>Not feeding well — refer today</strong>
                      <p>
                        {version === 'r2'
                          ? 'Added: if the family refuses to go, ask the village health worker to speak with the household head.'
                          : 'Refer now, keep the baby skin-to-skin while transport is arranged, and tell the clinic when the feeding changed.'}
                      </p>
                    </div>
                  </li>
                  <li className="proto-rule">
                    <span className="proto-badge proto-badge--quiet">Rule</span>
                    <div>
                      <strong>Fast breathing — refer now</strong>
                      <p>Count the breaths for a full minute and record the number.</p>
                    </div>
                  </li>
                </ul>

                <p className="proto-foot">
                  Downloaded at the clinic, stored on the phone, applied without an app-store
                  release.
                </p>
              </div>

              <aside className="proto-side" data-reveal>
                <div className="proto-side-card">
                  <p className="aside-label">Why it matters</p>
                  <p>
                    A protocol that takes six weeks to reach a phone is a protocol that is six
                    weeks out of date in a village.
                  </p>
                  <p>
                    Publishing is an operational act, not a release train. The pack carries its
                    own version and date, so every visit record says which guidance was used.
                  </p>
                </div>
                <div className="proto-stat">
                  <span className="proto-stat-num">r1 → r2</span>
                  <span className="proto-stat-label">one new rule, two revised, no download bar</span>
                </div>
              </aside>
            </div>
          </div>
        </section>

        {/* ---------------- safety ---------------- */}
        <section className="safety" id="safety">
          <div className="wrap">
            <div className="safety-head" data-reveal>
              <p className="sec-label">
                <span className="sec-num">05</span>
                Safety
              </p>
              <p className="safety-quote">
                Support for judgment.
                <br />
                <em>Never a diagnosis.</em>
              </p>
            </div>

            <div className="safety-grid">
              <div className="safety-copy" data-reveal>
                <p>
                  Every screen says what the guidance is: an approved protocol applied to the
                  answers, presented to a trained worker who decides. The app never tells a mother
                  that her child is fine, and it never tells a worker that she is wrong.
                </p>
                <p>
                  The demo pack is illustrative and labelled as such, on the pack, in the visit,
                  and on every second opinion. Before a pilot it is signed off by the district
                  clinical team, versioned, and paired with a named reviewer for escalations.
                </p>
              </div>

              <ol className="safety-list">
                {PRINCIPLES.map((principle, index) => (
                  <li key={principle.title} data-reveal>
                    <span className="safety-num">{String(index + 1).padStart(2, '0')}</span>
                    <div>
                      <h3>{principle.title}</h3>
                      <p>{principle.text}</p>
                    </div>
                  </li>
                ))}
              </ol>
            </div>
          </div>
        </section>

        {/* ---------------- inside ---------------- */}
        <section className="section inside" id="inside">
          <div className="wrap">
            <SectionHead
              index="06"
              label="Inside"
              title={
                <>
                  Small on the phone. <em>Boring at the district</em>.
                </>
              }
              lede="The interesting part is not the model. It is the contract between a device that may not have signal and a record that has to be right."
            />

            <ol className="flow">
              {STEPS.map((step, index) => (
                <li key={step.title} data-reveal style={{ transitionDelay: `${index * 45}ms` }}>
                  <span className="flow-num">{String(index + 1).padStart(2, '0')}</span>
                  <h3>{step.title}</h3>
                  <p>{step.text}</p>
                </li>
              ))}
            </ol>

            <div className="fb">
              <div className="fb-head" data-reveal>
                <p className="aside-label">The stack this is built against</p>
                <p className="fb-lede">
                  Offline guidance and cloud escalation behind one interface, with the district as
                  the record of record.
                </p>
              </div>
              <div className="fb-grid">
                {FIREBASE.map((item) => (
                  <div className="fb-chip" key={item.name} data-reveal>
                    <strong>{item.name}</strong>
                    <span>{item.role}</span>
                  </div>
                ))}
              </div>
              <p className="fb-note" data-reveal>
                This build runs the district on a Worker and D1, with a deterministic clinical desk
                standing in for the model call. The payloads, the de-identification and the
                escalation interface are Gemini-ready, and the demo reply is labelled simulated.
              </p>
            </div>
          </div>
        </section>

        {/* ---------------- cta ---------------- */}
        <section className="cta">
          <Contours className="cta-contours" light />
          <div className="wrap cta-inner" data-reveal>
            <Mark size={44} variant="light" />
            <h2 className="cta-title">Walk the round.</h2>
            <p className="cta-lede">
              Take the six-day-old from Nyamhunga through a queued referral to a clinic receipt.
              The app already behaves as if the signal is gone — because for most of the day, it
              is.
            </p>
            <div className="cta-actions">
              <a className="btn btn--cream" href="/app.html">
                Open the field app
                <Icon name="refer" size={16} />
              </a>
              <a className="btn btn--ghostlight" href="#safety">
                Read the safety note
              </a>
            </div>
            <p className="cta-note">No sign-in. No signal needed. Reset any time from the Pack tab.</p>
          </div>
        </section>
      </main>

      <footer className="footer">
        <div className="wrap">
          <div className="footer-top">
            <div className="footer-brand">
              <Lockup size={34} />
              <p>
                Maternal and child health visits for the last mile: the protocol on the phone, the
                referral in the queue, the receipt in her hand.
              </p>
            </div>
            <nav className="footer-cols" aria-label="Footer">
              <div>
                <p className="footer-col-title">Product</p>
                <a href="/app.html">Field app</a>
                <a href="/clinic.html">Clinic desk</a>
                <a href="/admin.html">District admin</a>
                <a href="#day">One round</a>
                <a href="#split">The split</a>
              </div>
              <div>
                <p className="footer-col-title">Demo</p>
                <a href="#protocol">Protocol</a>
                <a href="#safety">Safety</a>
                <a href="#inside">Inside</a>
              </div>
            </nav>
          </div>
          <div className="footer-bottom">
            <p>Munda · a demonstration build. Names, households and clinical answers are invented.</p>
            <p>Illustrative content only — not for clinical use. No patient data.</p>
          </div>
        </div>
      </footer>
    </div>
  )
}
