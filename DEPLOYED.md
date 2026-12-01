# What is deployed where

A short record of the live surfaces, so a deploy or a rollback starts from facts
rather than guesswork. Last verified 1 December 2026 at `d5385e2`.

| Surface | Address | Serves |
| --- | --- | --- |
| Web app | https://munda.thestackone.com | The built app: landing, field app, clinic desk, district admin |
| Vercel alias | https://munda-field-app.vercel.app | The same deployment as the domain |
| District API | https://munda-napster.chungu424.workers.dev | `/district/v1/api/*`, backed by D1 |
| Netlify (older copy) | https://munda-field-app.netlify.app | The same three portals, from an earlier build |
| Firebase | project `munda-bbe80` | Auth, optional Firestore mirror, Remote Config, App Check |

- **Web app — Vercel.** Built from `CHAMA18/munda-field-app`, branch `main`, with
  `bun run build` and output `dist`. A push to `main` deploys automatically.
  `munda.thestackone.com` is the primary domain and points at Vercel's DNS;
  `munda-field-app.vercel.app` is the project alias for the same build.
- **District API — Cloudflare Worker.** `/district/v1/api/*` on the Worker above,
  with D1 as the store (`/district/v1/api/health` reports `storage: d1`).
  `vercel.json` rewrites `/api/*` on the web domain to this Worker, so the browser
  only ever talks to one origin.
- **Netlify — a second, older copy.** `munda-field-app.netlify.app` is live and
  serves all three portals, but from an earlier build: its asset hashes do not
  match the Vercel deployment, and its `/api/health` answers without the
  `storage: d1` field. Its API runs as a Netlify function (`netlify.toml`), not
  through the Worker. It is not the domain and is not the copy of record; if it is
  kept, it needs its own rebuild and it will drift again, so prefer retiring it.
- **Firebase.** The `munda-bbe80` project holds sign-in identities. Firestore,
  Remote Config and App Check are wired in code but only active once set up in the
  console — see the README section "Enabling the Firebase services".

The custom domain is the surface to check after a deploy. Vercel's copy is current
when its content-hashed assets match a local `bun run build` of the commit on
`main`.
