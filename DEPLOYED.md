# What is deployed where

A short record of the live surfaces, so a deploy or a rollback starts from facts
rather than guesswork. Last verified 1 December 2026 at `6c386e8`.

| Surface | Address | Serves |
| --- | --- | --- |
| Web app | https://munda.thestackone.com | The built app: landing, field app, clinic desk, district admin |
| Vercel alias | https://munda-field-app.vercel.app | The same deployment as the domain |
| District API + app copy | https://munda-napster.chungu424.workers.dev | `/district/v1/api/*` on D1, and the built app at `/`, `/app`, `/clinic`, `/admin` |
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
- **The Worker also serves the app itself.** `wrangler.jsonc` mounts `./dist` as
  static assets, so the Worker origin is a full second copy of the portals, not
  just the API. It redirects the `.html` paths to clean URLs (`/app.html` → `/app`).
  It is deployed separately from Vercel, so a push alone does not update it: it
  needs `npx wrangler deploy` after a build. It was brought to this build on
  1 December 2026 (version `9f38d163`) and now serves the same asset hashes as the
  domain.
- **Netlify — a second, older copy.** `munda-field-app.netlify.app` is live and
  serves all three portals, but from an earlier build: its asset hashes do not
  match the Vercel deployment, and its `/api/health` answers without the
  `storage: d1` field. Its API runs as a Netlify function (`netlify.toml`), not
  through the Worker. It is not the domain and is not the copy of record; if it is
  kept, it needs its own rebuild and it will drift again, so prefer retiring it.
- **Demo accounts.** The domain is a one-click demo. `worker@`, `clinic@` and
  `admin@munda-demo.test` are verified users in `munda-bbe80`, roster rows in the
  district D1 database under clinic `demo-clinic`, and pre-filled on the sign-in
  pages from `public/demo-accounts.json`. Removing that file turns pre-fill off for
  every surface at the next deploy; removing the roster rows (or setting them
  inactive in the admin People page) revokes access. Anyone with the URL can sign
  in as clinic or admin, so treat this domain as a review environment.
- **Firebase.** The `munda-bbe80` project holds sign-in identities. Firestore,
  Remote Config and App Check are wired in code but only active once set up in the
  console — see the README section "Enabling the Firebase services".

The custom domain is the surface to check after a deploy. Vercel's copy is current
when its content-hashed assets match a local `bun run build` of the commit on
`main`.
