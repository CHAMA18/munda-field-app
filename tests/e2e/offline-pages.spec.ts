import { test, expect } from '@playwright/test'
import { provision, signIn, stubFirebase, unlock, WORKER_EMAIL, WORKER_TOKEN } from './support/field-sign-in'
import { readFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { build, preview, type PreviewServer } from 'vite'

const round = JSON.parse(readFileSync(new URL('./round.json', import.meta.url), 'utf8'))

let outDir: string | undefined
let server: PreviewServer | undefined
let origin: string

test.beforeAll(async () => {
  // Keep the production build separate from the user's dist and the dev API tests.
  outDir = await mkdtemp(join(tmpdir(), 'munda-offline-'))
  await build({ logLevel: 'warn', build: { outDir, emptyOutDir: true } })
  server = await preview({
    logLevel: 'warn',
    build: { outDir },
    preview: { host: '127.0.0.1', port: 0, strictPort: true },
  })
  const address = server.httpServer.address()
  if (!address || typeof address === 'string') throw new Error('Offline preview has no HTTP port')
  origin = `http://127.0.0.1:${address.port}`
})

test.afterAll(async () => {
  await server?.close()
  if (outDir) await rm(outDir, { recursive: true, force: true })
})

const surfaces = [
  { name: 'landing page', path: '/', heading: /The clinic is/ },
  { name: 'field app', path: '/app.html', heading: 'This device works for one clinic.' },
  { name: 'clinic desk', path: '/clinic.html', heading: 'Sign in to the desk.' },
]

for (const { name, path, heading } of surfaces) {
  test(`the ${name} renders offline after one online visit`, async ({ context, page }) => {
    // Routing disables the browser HTTP cache. Leave shell requests online while
    // the worker installs and skip optional media and third-party requests.
    await context.route('**/*', (route) => {
      const url = new URL(route.request().url())
      return url.origin === origin && !url.pathname.endsWith('.mp4') ? route.continue() : route.abort()
    })

    const url = `${origin}${path}`
    const first = await page.goto(url)
    expect(first?.status()).toBe(200)
    expect(first?.fromServiceWorker()).toBe(false)
    await expect(page.getByRole('heading', { name: heading })).toBeVisible()
    await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated')

    await context.setOffline(true)
    await page.close()
    const reopened = await context.newPage()
    const navigation = await reopened.goto(url)
    expect(navigation?.fromServiceWorker()).toBe(true)
    expect(reopened.url()).toBe(url)
    await expect(reopened.getByRole('heading', { name: heading })).toBeVisible()
  })
}

test('the production field build unlocks offline after its first signed-in visit', async ({ context, page }) => {
  await stubFirebase(context)
  await context.route(`${origin}/api/**`, (route) => {
    const { pathname } = new URL(route.request().url())
    if (pathname === '/api/languages/reviewed') return route.fulfill({ json: { locales: [] } })
    if (route.request().headers().authorization !== `Bearer ${WORKER_TOKEN}`) {
      return route.fulfill({ status: 401, json: { error: 'Fixture sign-in required' } })
    }
    if (pathname === '/api/session') {
      return route.fulfill({ json: {
        uid: 'e2e-field-worker', email: WORKER_EMAIL, role: 'worker',
        clinicId: 'clinic-e2e', workerId: 'chw-e2e',
      } })
    }
    if (pathname === '/api/schedule') {
      return route.fulfill({ json: { ...round, worker: {
        id: 'chw-e2e', name: 'Tendai Moyo', role: 'Community health worker',
        clinicId: 'clinic-e2e', clinicName: 'Chikwanda Clinic', district: 'Chikwanda',
      } } })
    }
    return route.fulfill({ status: 503, json: { error: 'Unavailable in fixture' } })
  })
  await context.route('**/*.mp4', (route) => route.abort())
  const first = await page.goto(`${origin}/app.html`)
  expect(first?.fromServiceWorker()).toBe(false)
  await signIn(page)
  await provision(page)
  await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated')
  await expect(page.getByText('Offline ready', { exact: true })).toBeVisible()

  await context.setOffline(true)
  await page.close()
  const reopened = await context.newPage()
  const navigation = await reopened.goto(`${origin}/app.html`)
  expect(navigation?.fromServiceWorker()).toBe(true)
  await unlock(reopened)
  await expect(reopened.getByRole('button', { name: /Today's round, 0 of 1 recorded/ })).toBeVisible()
})
