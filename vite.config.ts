import { defineConfig, loadEnv, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { demoAuthOrigin, demoCredentials, demoProject, demoRoster, seedDemoAccounts, verifyDemoToken } from './scripts/demo-auth'

/** Stamp the browser worker with the assets needed by the three offline pages. */
function offlineShell(): Plugin {
  return {
    name: 'munda-offline-shell',
    apply: 'build',
    generateBundle: {
      order: 'post',
      handler(_, bundle) {
        const pages = ['index.html', 'app.html', 'clinic.html']
        const assets = new Set<string>()
        const collect = (name: string) => {
          const file = bundle[name]
          if (!file || assets.has(name)) return
          assets.add(name)
          if (file.type === 'chunk') {
            file.imports.forEach(collect)
            file.dynamicImports.forEach(collect)
            file.viteMetadata?.importedCss.forEach(collect)
            file.viteMetadata?.importedAssets.forEach(collect)
          }
        }

        const source = readFileSync(resolve('public/sw.js'), 'utf8')
        const revision = createHash('sha256').update(source)
        for (const page of pages) {
          const html = bundle[page]
          const entry = Object.values(bundle).find((file) =>
            file.type === 'chunk' && file.isEntry && file.facadeModuleId === resolve(page),
          )
          if (!entry || html?.type !== 'asset') this.error(`Missing offline build entry for ${page}`)
          collect(entry.fileName)
          revision.update(html.source)
        }
        const files = [...assets].sort().map((name) => `/${name}`)
        const id = revision.update(JSON.stringify(files)).digest('hex').slice(0, 16)
        this.emitFile({
          type: 'asset',
          fileName: 'sw.js',
          source: `const MUNDA_OFFLINE_BUILD = ${JSON.stringify({ id, files })};\n${source}`,
        })
      },
    },
  }
}

/**
 * `google-services.json` is the native app config for this Firebase project. It is
 * the single source of the project's identity (project id, storage bucket, sender
 * id), so the web config cannot drift from it. Only those three fields are inlined
 * into the browser bundle — the Android app id, package name and its API key stay
 * out of the web app.
 */
function nativeFirebaseIdentity() {
  const path = resolve(process.cwd(), 'google-services.json')
  const parsed = JSON.parse(readFileSync(path, 'utf8')) as {
    project_info?: { project_number?: string; project_id?: string; storage_bucket?: string }
  }
  const info = parsed.project_info
  if (!info?.project_number || !info.project_id || !info.storage_bucket) {
    throw new Error('google-services.json is missing project_info.project_number/project_id/storage_bucket')
  }
  return {
    projectNumber: info.project_number,
    projectId: info.project_id,
    storageBucket: info.storage_bucket,
  }
}

/**
 * Serves the district API from the same Hono app the Worker uses, so local
 * development has real sync behaviour without a second process.
 */
function districtApi(runtime: Record<string, string | undefined>, demo: boolean): Plugin {
  return {
    name: 'district-api',
    async configureServer(server) {
      if (demo) {
        if (server.config.server.host !== 'localhost') throw new Error('Munda demo must listen on localhost.')
        await seedDemoAccounts()
      }
      server.middlewares.use('/api', async (req: IncomingMessage, res: ServerResponse, next) => {
        try {
          const chunks: Buffer[] = []
          for await (const chunk of req) chunks.push(chunk as Buffer)

          // connect strips the mount path, so put /api back for the router.
          const rawPath = req.url ?? '/'
          const path = rawPath.startsWith('/api') ? rawPath : `/api${rawPath}`
          const url = new URL(path, `http://${req.headers.host ?? '127.0.0.1'}`)
          if (demo && req.method === 'GET' && url.pathname === '/api/demo/credentials') {
            const credentials = demoCredentials(url.searchParams.get('role'))
            res.statusCode = credentials ? 200 : 404
            res.setHeader('content-type', 'application/json')
            res.setHeader('cache-control', 'no-store')
            res.end(JSON.stringify(credentials))
            return
          }
          const headers = new Headers()
          if (typeof req.headers['content-type'] === 'string') {
            headers.set('content-type', req.headers['content-type'])
          }
          // The sync endpoint authenticates with the Firebase ID token, so the
          // dev server has to pass the bearer header through like the Worker does.
          if (typeof req.headers.authorization === 'string') {
            headers.set('authorization', req.headers.authorization)
          }
          // The installed apps call the district cross-origin
          // (`https://localhost`), so the dev server must forward Origin for
          // src/server/app.ts to answer the preflight as the Worker would.
          if (typeof req.headers.origin === 'string') {
            headers.set('origin', req.headers.origin)
          }

          const request = new Request(url, {
            method: req.method,
            headers,
            body:
              req.method === 'GET' || req.method === 'HEAD' || chunks.length === 0
                ? undefined
                : Buffer.concat(chunks),
          })

          const { createApp } = await server.ssrLoadModule('/src/server/app.ts')
          const { verifyFirebaseToken } = await server.ssrLoadModule('/src/server/auth.ts')

          // Local-only seam for the offline end-to-end run: the E2E dev server
          // accepts two fixed tokens named by its own environment, and only when
          // it is also told which roster emails they stand for. Anything else
          // goes through real Google JWKS verification. This wrapper exists only
          // in this Vite dev middleware — the deployed Worker never imports it.
          const e2eWorker = runtime.E2E_TOKEN
          const e2eClinic = runtime.E2E_CLINIC_TOKEN
          const e2eAdmin = runtime.E2E_ADMIN_TOKEN
          const verify = demo ? verifyDemoToken : e2eWorker || e2eClinic || e2eAdmin
            ? async (token: string) => {
                if (e2eWorker && token === e2eWorker && runtime.E2E_EMAIL) {
                  return { uid: 'e2e-field-worker', email: runtime.E2E_EMAIL }
                }
                if (e2eClinic && token === e2eClinic && runtime.E2E_CLINIC_EMAIL) {
                  return { uid: 'e2e-clinic-desk', email: runtime.E2E_CLINIC_EMAIL }
                }
                if (e2eAdmin && token === e2eAdmin && runtime.E2E_ADMIN_EMAIL) {
                  return { uid: 'e2e-district-admin', email: runtime.E2E_ADMIN_EMAIL }
                }
                return verifyFirebaseToken(token)
              }
            : verifyFirebaseToken

          const app = createApp(verify)
          let response: Response = await app.fetch(request, demo ? {
            MUNDA_ROSTER: demoRoster,
            // The demo has no D1, so roster additions live in the dev server's
            // memory until it restarts. The deployed Worker never sets this.
            MUNDA_DEMO_ROSTER: '1',
            MUNDA_REVIEWED_PACKS: runtime.MUNDA_REVIEWED_PACKS,
            NAPSTER_API_KEY: runtime.NAPSTER_API_KEY,
            NAPSTER_AGENT_ID: runtime.NAPSTER_AGENT_ID,
            NAPSTER_FIELD_AGENT_ID: runtime.NAPSTER_FIELD_AGENT_ID,
            NAPSTER_CLINIC_AGENT_ID: runtime.NAPSTER_CLINIC_AGENT_ID,
            NAPSTER_VIDEO_AGENT_ID: runtime.NAPSTER_VIDEO_AGENT_ID,
          } : {
            FIRESTORE_SYNC: runtime.FIRESTORE_SYNC,
            FIRESTORE_SERVICE_ACCOUNT: runtime.FIRESTORE_SERVICE_ACCOUNT,
            FIREBASE_PROJECT_ID: runtime.FIREBASE_PROJECT_ID,
            MUNDA_ROSTER: runtime.MUNDA_ROSTER,
            MUNDA_REVIEWED_PACKS: runtime.MUNDA_REVIEWED_PACKS,
            NAPSTER_API_KEY: runtime.NAPSTER_API_KEY,
            NAPSTER_AGENT_ID: runtime.NAPSTER_AGENT_ID,
            NAPSTER_FIELD_AGENT_ID: runtime.NAPSTER_FIELD_AGENT_ID,
            NAPSTER_CLINIC_AGENT_ID: runtime.NAPSTER_CLINIC_AGENT_ID,
            NAPSTER_VIDEO_AGENT_ID: runtime.NAPSTER_VIDEO_AGENT_ID,
          })

          // The district has no schedule store in development, so the offline
          // end-to-end run supplies the round it expects from `E2E_ROUND`. Only
          // this Vite middleware reads it; the deployed Worker never does.
          if (!demo && runtime.E2E_ROUND && response.ok && url.pathname === '/api/schedule') {
            const round = JSON.parse(
              readFileSync(resolve(process.cwd(), runtime.E2E_ROUND), 'utf8'),
            ) as { households?: unknown[]; schedule?: unknown[] }
            response = Response.json({
              ...((await response.json()) as Record<string, unknown>),
              households: round.households ?? [],
              schedule: round.schedule ?? [],
            })
          }

          res.statusCode = response.status
          response.headers.forEach((value, key) => {
            if (key.toLowerCase() === 'content-length') return
            res.setHeader(key, value)
          })
          res.end(Buffer.from(await response.arrayBuffer()))
        } catch (error) {
          next(error as Error)
        }
      })
    },
  }
}

export default defineConfig(({ mode, command, isPreview }) => {
  // Read `.env` here so the district roster and local flags can be configured
  // without exporting shell variables. Real shell values win over the file.
  const runtime = { ...loadEnv(mode, process.cwd(), ''), ...process.env }
  // `--mode native` builds only the installed app's surface; see capacitor.config.ts.
  const native = mode === 'native'
  const demo = command === 'serve' && !isPreview && mode === 'demo'
  const inputs: Record<string, string> = native
    ? { app: resolve(process.cwd(), 'app.html') }
    : {
        landing: resolve(process.cwd(), 'index.html'),
        app: resolve(process.cwd(), 'app.html'),
        clinic: resolve(process.cwd(), 'clinic.html'),
        admin: resolve(process.cwd(), 'admin.html'),
      }

  return {
    define: {
      __FIREBASE_NATIVE__: JSON.stringify(nativeFirebaseIdentity()),
      __MUNDA_DEMO_AUTH__: JSON.stringify(demo ? { origin: demoAuthOrigin, projectId: demoProject } : null),
      ...(demo ? {
        'import.meta.env.VITE_API_BASE': '""',
        'import.meta.env.VITE_APP_ORIGIN': '""',
        'import.meta.env.VITE_FIREBASE_APPCHECK_SITE_KEY': '""',
      } : {}),
    },
    appType: 'mpa',
    plugins: [react(), districtApi(runtime, demo), ...(!native ? [offlineShell()] : [])],
    server: { port: 5180, strictPort: true },
    build: {
      // The installed app is one surface, bundled into the binary; the web
      // deployment keeps all surfaces. `scripts/prepare-native.mjs` finishes the
      // native output.
      outDir: native ? 'native/www' : 'dist',
      rollupOptions: { input: inputs },
    },
  }
})
