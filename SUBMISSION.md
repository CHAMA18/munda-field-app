# Munda — submission summary

Munda is the working day of a maternal and child health worker in Blantyre District:
one encrypted device, one round of households, the clinical protocol that governs it,
and the clinic desk and district office that receive what it sends. Three portals, one
record. Napster is not a chat widget bolted to the side: it is the second opinion at
the moment guidance fires, briefed from the visit and the protocol version that
produced it.

## Why this is a Napster product, not an LLM wrapper (30%)

- **Three agents, one per role.** Field workers, the clinic desk and the district
  office each connect to their own Napster agent (`NAPSTER_FIELD_AGENT_ID`,
  `NAPSTER_CLINIC_AGENT_ID`, `NAPSTER_AGENT_ID`). The agent is chosen server-side from
  the verified roster role; the browser cannot ask for a different one.
- **Two channels.** WebSocket text sessions for chat, and WebRTC sessions rendered by
  the Napster Web SDK for video — including the token handoff the SDK requires. The
  field app disables video where the workspace does not offer it.
- **The assistant arrives at the clinical moment.** A visit sheet has **Ask about this
  visit**. It builds a de-identified brief — visit reason, the rules that actually
  fired, their `protocolRef`s, and the pack version — and opens the assistant with
  that question drafted. The assistant is briefed with the same protocol the worker is
  holding; no name, village, household id or phone tail is sent.
- **The assistant is briefed like a colleague, not a stranger.** Every session
  carries a small, structured brief built server-side (`src/lib/assistantProfile.ts`):
  role, portal, clinic and district, the protocol version and the rule index, with an
  opening written for the role. The prose — workflows, safety rules, vocabulary,
  troubleshooting — lives once, in the product manual
  (`public/knowledge/munda-assistant.md`) attached as a Napster knowledge base by
  `scripts/attach-assistant-knowledge.ts`. A hashed stable client id turns on
  Napster's cross-session memory without an email or uid, and `tags` label the session
  in Napster's own list. Nothing is paid for twice: retrieval is the authority, the
  brief is the index.
- **The key never reaches the browser.** Sessions are created in the Worker
  (`src/server/napster.ts`) with `X-Api-Key` server-side and `redirect: 'manual'`; the
  returned token is decoded and rejected unless it is an `https:`/`wss:` URL with a
  handshake token and no embedded credentials.
- **Metered like a district resource.** A D1-backed per-account daily session quota
  (default 40, district day in `Africa/Blantyre`) is reserved before the upstream call
  and released if the call fails, so a timeout never burns an allowance. Napster 429s,
  key refusals, timeouts and malformed sessions each map to a message a nurse can act
  on, never to a stack trace.

## Technical execution (25%)

- Offline-first field app: encrypted local vault, queued referrals/opinions with
  individual send state, deterministic engine over a signed protocol pack, morning sync
  and per-item receipts.
- RBAC on every district endpoint; role checked against the roster, uid and email
  compared with the token.
- 212 unit tests plus Playwright proofs for offline cold start, back navigation, device
  layout, dark-mode surfaces and idle desk locking. Dark mode is held by a committed
  contrast/surface scan and by a rule that component stylesheets use theme tokens only.
- The clinic and district desks lock after ten minutes idle or on **Lock now**; the lock
  ends the Firebase session and re-authentication is a password prompt.
- Honest failure copy everywhere: no signal, refused key, expired session, quota spent.

## Originality (25%)

The scenario is specific and unglamorous in the right way: a worker walking between
households in a district with patchy signal, a clinic desk that has to claim a referral
before it can act, and an assistant that is briefed with a protocol version instead of
a personality. The strongest idea is the smallest: the assistant is invoked **from the
visit**, with the rules that fired and the citation that grounds them.

## Presentation (20%)

- Landing page, then three coherent portals with one design language, light and dark.
- Demo accounts for each role, plus an unverified account that shows the
  email-confirmation screens.
- This document, plus `README.md` for setup and deployment.

### Three-minute demo script

1. **0:00 — the day.** Field app, dashboard: today's round, offline pack provenance.
2. **0:30 — the visit.** Open a household, answer the ANC section, watch guidance appear
   with its `protocolRef`. Press **Ask about this visit**: the assistant opens with a
   de-identified brief citing the protocol version and the flag that fired. Send it.
3. **1:15 — the walk away.** Complete the visit offline; show the referral queued with a
   timestamp; sync when signal returns.
4. **1:45 — the desk.** Clinic portal: claim the referral, acknowledge with a note, mark
   arrived. In the drawer, **Lock now** — the queue leaves the screen and the password is
   asked for again.
5. **2:20 — the district.** Admin portal: overview, roster, rounds, access history; push
   a round from a CSV and see the device pick it up.
6. **2:45 — close.** One record, three rooms, and an assistant briefed by the protocol
   rather than by the internet.

## Limitations, stated plainly

- The clinical packs are illustrative until the district approves a release; the app
  labels them as such.
- Assistants are not a clinical authority: guidance is protocol rules, the assistant
  helps interpret them, and every screen carries the disclaimer.
- Napster sessions need connectivity; the field app's records do not.
