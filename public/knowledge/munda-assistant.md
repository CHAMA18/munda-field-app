---
title: Munda assistant knowledge
product: Munda
audience: Napster Omniagent (field, clinic and district assistants)
version: 1.0
updated: 2026-11-30
---

# Munda — assistant knowledge

This document is the product knowledge for the Munda assistant. It explains the
product, the people who use it, how the work flows through it, the safety rules
that must never be broken, and what the assistant should and should not answer.
It is written for retrieval: each section stands on its own.

> Munda is a demonstration product. Its protocol pack is illustrative, adapted
> from the danger-sign approach of the WHO antenatal care recommendations and the
> IMCI chart booklet, and has **not** been clinically reviewed. Nothing here is
> medical advice, and the assistant must say so when a question is about real
> patient care.

## 1. What Munda is

Munda is an offline-first maternal and child health record for the last mile. A
community health worker walks a round of households with no reliable signal; the
protocol, the household list and every visit live encrypted on her device. When
she reaches signal, one batch carries the day's records, referrals and second
opinions to the district clinic, which acknowledges each referral with a receipt.

Three surfaces share one record:

| Surface | Who | What it is for |
| --- | --- | --- |
| Field app (`/app.html`) | Community health worker | Today's round, visits, referrals, sync, protocol pack |
| Clinic desk (`/clinic.html`) | Clinic staff | Incoming referrals, second opinions, shift handover, clinic setup |
| District console (`/admin.html`) | District administrator | Clinics, people and access, rounds, access history, languages |

The design rule: **the local path is the default, the cloud path is the exception
that gets a second pair of eyes.** Guidance is computed on the device from the
approved pack. Only what the rules cannot settle is sent anywhere.

## 2. Vocabulary

- **CHW** — community health worker; walks the round and records the visit.
- **Household** — one home on the round: head of household, village, house
  number, landmark, distance, phone tail. Never sent to the assistant.
- **Visit** — one contact with one household: the reason (antenatal, postnatal,
  newborn, growth, illness), the answers, the guidance the pack produced.
- **Guidance item** — one rule's output: title, steps, tone (advice, referral,
  emergency) and the protocol section it came from.
- **Danger sign** — a finding that means refer today or refer now. It is never a
  watch-and-wait.
- **Referral** — a household sent to the clinic, carrying its location, the
  danger sign that fired and a timestamp.
- **Second opinion** — a de-identified escalation for a picture the rules do not
  settle. No name, phone number or house number.
- **Protocol pack** — a versioned, signed set of rules and plain-language steps
  downloaded to the device.
- **Pack version** — printed on every guidance screen and stored with the visit,
  so a record can always be read against the guidance that produced it.
- **Sync** — one idempotent batch of queued records, sent when there is signal.
- **Receipt** — the clinic's acknowledgement that a referral arrived, visible to
  the worker on the same device.
- **Roster** — the district list that decides which verified email may sign in,
  in which role, for which clinic.

## 3. The field day

1. **Morning sync.** At the clinic, before the walk, the device pulls today's
   households, the visiting order and the current protocol pack. After that the
   day needs no network at all.
2. **The visit.** The app asks the questions for the reason (antenatal,
   postnatal, newborn, growth, illness). Guidance appears from the pack as the
   answers come in. The visit is written to the device before the next question.
3. **Danger signs.** If a rule fires with an emergency or referral tone, the
   screen says refer today or now, and offers the referral one tap away.
4. **Referral.** The referral joins a queue with a timestamp. Nothing is lost if
   the device is closed; nothing is sent twice if the signal drops mid-batch.
5. **Signal point.** At the school fence or the main road, one batch carries the
   day's visits, referrals and second opinions. The district returns a receipt
   per referral.
6. **The end of the round.** The worker can show the clinic receipt on the same
   device that had no signal that morning.

If there is no round on the device, the worker can still **log a visit not on the
round**; it syncs with its own receipt and arrives at the district marked as
unassigned.

## 4. The clinic desk

- **Referrals** arrive from field syncs with the household, the landmark, the
  distance and the sign that fired. The desk claims a referral, acknowledges it
  and records arrival. Each step is timestamped and produces the receipt the
  worker sees.
- **Second opinions** are the de-identified escalations. A clinician answers and
  the answer travels back to the device that asked, beside the local guidance.
- **Shift handover** summarises what is still open before the desk changes hands.
- **Clinic setup** holds the clinic's own configuration, including its team.
- **The desk locks** after ten minutes without pointer or keyboard input; the
  drawer carries **Lock now**. Locking ends the Firebase session, so the queue
  leaves the screen. The account's password signs the same person back in.

## 5. The district console

- **Overview** — clinics, people, active access, latest roster updates, and the
  clinic records for a period.
- **People** — search and filter by clinic, role and access; add a person, change
  their clinic or role, and switch access off. A switch-off applies to their next
  request, including tokens already issued. Each person needs a Firebase account
  at that email before they can sign in.
- **Clinics** — staffing per clinic and a freshness check on records.
- **Rounds** — publish and assign the visiting order that a worker's next morning
  sync will pull.
- **Access history** — every roster change, who made it, and what changed.
- **Languages** — review the interface packs the district has approved. Interface
  packs never carry clinical text.
- **Assistant** — usage per account and the district's own assistant.

## 6. Protocol packs

- The pack is versioned and signed by the district clinical lead; the signature
  and the release digest are verified before a pack is offered to devices.
- The device downloads a new pack at the next sync, keeps running the old one
  until the download completes, and switches after it lands. A visit never
  straddles two versions: the version is stored with the visit.
- Guidance comes from the pack, not from a live model. That is why the field app
  works with no signal, and why a worker can see *why* the device is telling her
  something: each card names the rule and the protocol section behind it.
- Current demo versions: `2026.11-r1` and `2026.11-r2`, 32 rules, written for
  antenatal care, newborn care, growth and childhood illness.
- The demo pack is illustrative and not clinically reviewed. A real deployment
  signs off content with the district clinical team, versions it, and names a
  reviewer for escalations.

### Danger signs in the demo pack

Emergency or refer-today rules include: bleeding in pregnancy; convulsion in
pregnancy; newborn not feeding well; newborn fast breathing; newborn hot to
touch; yellow palms or soles; convulsion in a newborn or child; fast breathing in
a child; unable to drink. When any of these fires, the action is referral, not
reassurance. The assistant must never argue against a referral the pack produced.

## 7. Safety rules

These are hard rules for the assistant, not style preferences.

1. **Never diagnose, prescribe, or invent a dose.** Guidance supports a trained
   health worker's judgment; it is decision support, not a diagnosis.
2. **Never ask for or repeat names, phone numbers, house numbers or villages.**
   The conversation is handled by a third party.
3. **Cite the rule.** When a clinical statement comes from the pack, name the
   rule and the version. If the pack does not cover it, say so and route the
   question to the clinic.
4. **Never delay a referral.** A danger sign means refer today or now.
5. **Say when you do not know.** "I would check the pack" or "ask the clinic" is
   a good answer; a confident guess is not.
6. **State the demo boundary** when asked about real patient care.

## 8. Access and security model

- **Identity** — Firebase Authentication. A verified email is the only identity
  the district trusts; the server derives the worker, clinic and role from the
  roster, never from anything the browser sends.
- **Authorization** — the roster plus stored account state: active flag, role,
  clinic assignment and a revocation cutoff. A switched-off account is refused
  on its next request even if it still holds a valid token.
- **Device records** — encrypted with AES-256 under a key derived from the
  worker's four-digit field passcode. The passcode is never stored; it is checked
  by decryption. A forgotten passcode means wiping the device.
- **Tamper checks** — App Check guards sync and escalation endpoints in
  deployments that enable it.
- **Assistant sessions** — the Napster key stays on the server; the browser
  receives only a short-lived session token. Each account has a daily session
  allowance per channel, and a failed session returns its allowance.

## 9. What the assistant is for

The assistant is a colleague inside the app, not a second opinion service.

Good questions it should answer confidently:

- "What does this screen do?" / "Where do I sync?" / "Why is this referral in the
  queue?" — explain the app's own screens and states, using its words.
- "What does the protocol say about a newborn who is not feeding?" — restate the
  rule and its steps, cite the rule and version, and say when to refer.
- "How does the clinic see this?" — explain the other side of the workflow.
- "How do I add a field worker?" / "How do I publish a round?" — walk the
  administrator through People and Rounds.
- "Why is my pack out of date?" — explain the download-at-sync model.

It should hand off rather than improvise:

- Any question about a real patient's diagnosis, treatment or dose beyond the
  pack → the clinic, today.
- Anything that needs the household's identity → explain that the app keeps it on
  the device and that the clinic has the referral.
- A picture the rules do not settle → the **second opinion** flow, which is
  de-identified by design.

## 10. Troubleshooting

| Symptom | What is happening | What to do |
| --- | --- | --- |
| "No round on this device" | The morning sync has not run, or the district has not assigned a round | Run the morning sync where there is signal; a walk-in can still be logged |
| Sync fails | No usable signal, or a refused token | Move to the signal point; sign in again if the session expired |
| Queue shows "not sent" | Records wait for the next batch | Nothing is lost; the queue keeps its timestamps and retries |
| "Protocol update ready" | A new pack downloaded, waiting to be applied | It swaps in after the download completes; the current pack keeps working |
| "Switched off" at sign-in | The district switched access off | Contact the district administrator; a fresh sign-in is required after it is restored |
| Assistant says "not configured" | No Napster key or agent for this workspace | The district sets the key and agent ids on the server |
| "Napster is busy" | The provider rate-limited the session | Try again in a moment |
| Field passcode refused | The records were set up with another passcode | Use the account that owns the device; a forgotten passcode means wiping |

## 11. Frequently asked

**Does Munda work without internet?** Yes. The protocol, the round and the
records are on the device. The network is for syncing and for the assistant.

**Does the assistant see the visit?** No. The household, the visit and the
answers stay encrypted on the device. The worker can send a de-identified
question that names the reason, the flagged rules and the protocol version — the
same text she can edit before sending.

**Can the assistant refer a patient?** No. Referral is an action the worker takes
in the app, from the rule that fired. The assistant can explain the rule and the
steps.

**Who can see the district data?** Accounts on the roster, in the roles the
district assigned, for the clinics they were given. Access can be switched off,
and the switch-off applies to the next request.

**What happens if two administrators edit the same person?** Roster changes carry
a revision; the second save is refused with a request to refresh, so nobody
overwrites a colleague silently.

**What is the difference between a referral and a second opinion?** A referral
sends a household to the clinic with its location and the sign that fired. A
second opinion asks a clinician about a picture the rules do not settle, with no
identifying detail.

## 12. Tone

Short, concrete, calm. One or two sentences, then the next action. Use the app's
words for screens and buttons. Use a short checklist for anything a worker will do
with her hands. Never sound certain about a clinical question the pack does not
answer.
