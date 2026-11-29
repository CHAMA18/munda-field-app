/**
 * Checks the deployed offline shell end to end: the service worker installs on
 * the live origin, each surface is cached under its own URL, and all three
 * reopen with the network actually cut.
 *
 *   bun scripts/check-offline-live.ts https://munda-field-app.netlify.app
 *
 * Two scenarios are measured, because the answer differs:
 *
 *   1. A surface visited once, then offline. The shell installs during that
 *      load, so the page's own entry bundle was requested before the worker was
 *      in control and is not in the cache.
 *   2. Every surface visited, then visited again under the worker, then offline.
 *      This is the documented behaviour and what the offline end-to-end test
 *      exercises against the dev server.
 *
 * This is deliberately not part of `bun run test:e2e`: that run is hermetic and
 * offline itself. This one needs the deployment and the open internet.
 */
import { chromium } from '@playwright/test'

const base = (process.argv[2] || 'https://munda-field-app.netlify.app').replace(/\/$/, '')

const pages = [
  {
    path: '/',
    titles: ['Munda — the record keeps walking when the signal stops'],
  },
  {
    path: '/app.html',
    // The field app retitles itself once it reaches the gate.
    titles: ['Munda · Field app', 'Sign in · Munda'],
  },
  { path: '/clinic.html', titles: ['Munda · Clinic desk'] },
]

const failures: string[] = []
const gaps: string[] = []
const check = (ok: boolean, label: string) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`)
  if (!ok) failures.push(label)
}
const note = (ok: boolean, label: string) => {
  console.log(`${ok ? 'PASS' : 'GAP '}  ${label}`)
  if (!ok) gaps.push(label)
}

const cachedPaths = (page: import('@playwright/test').Page) =>
  page.evaluate(async () => {
    const names = await caches.keys()
    const paths: string[] = []
    for (const name of names) {
      for (const request of await (await caches.open(name)).keys()) {
        paths.push(new URL(request.url).pathname)
      }
    }
    return paths
  })

const rendered = async (page: import('@playwright/test').Page, timeout = 60_000) => {
  try {
    await page.waitForFunction(
      () => {
        const root = document.getElementById('root')
        return Boolean(root && root.childElementCount > 0)
      },
      null,
      { timeout },
    )
    return true
  } catch {
    return false
  }
}

const WAIT = 240_000
const browser = await chromium.launch()

/**
 * Netlify's edge can be slow from some networks, and the shell install shares
 * the browser's connection pool with whatever the page is streaming. The hero
 * film and the third-party Firebase calls are neither shell nor app code, so
 * they are stopped: what is left is the document, its bundles and the shell
 * precache.
 */
const prepare = async (page: import('@playwright/test').Page) => {
  page.setDefaultTimeout(WAIT)
  page.setDefaultNavigationTimeout(WAIT)
  for (const pattern of ['**/*.mp4', '**googleapis.com/**', '**firebaseio.com/**', '**gstatic.com/**']) {
    await page.route(pattern, (route) => route.abort())
  }
  return page
}

/* ------------------------------------------------------------------ */
/*  Scenario 1: one visit, then offline                                */
/* ------------------------------------------------------------------ */
{
  console.log('\n— single visit —')
  const context = await browser.newContext()
  const page = await prepare(await context.newPage())

  const first = await page.goto(`${base}/`, { waitUntil: 'load' })
  check(first?.status() === 200, `landing responds 200 (${first?.status()})`)
  console.log(`      cache-control: ${first?.headers()['cache-control'] ?? 'none'}`)

  await page.waitForFunction(() => Boolean(navigator.serviceWorker?.controller), null, {
    timeout: WAIT,
  })
  check(true, 'service worker registered and controlling the page')

  const shell = await cachedPaths(page)
  console.log(`      cached keys: ${shell.join(' ')}`)
  for (const entry of pages) {
    const cached = shell.includes(entry.path)
    note(cached, `${entry.path} HTML cached at install`)
  }
  note(
    shell.some((path) => path.startsWith('/fonts/Satoshi')),
    'Satoshi precached with the shell',
  )

  const entryScript = await page.evaluate(
    () =>
      (document.querySelector('script[type="module"]') as HTMLScriptElement | null)?.src ?? '',
  )
  const entryPath = entryScript ? new URL(entryScript).pathname : ''
  note(
    entryPath !== '' && shell.includes(entryPath),
    `this page's entry bundle cached after one visit (${entryPath || 'none'})`,
  )

  await context.setOffline(true)
  const offline = await page.goto(`${base}/`, { waitUntil: 'load' })
  check(offline?.fromServiceWorker() ?? false, '/ offline served from the service worker')
  const landingTitle = await page.title()
  check(
    pages[0].titles.includes(landingTitle),
    `/ offline is its own page (title: ${landingTitle})`,
  )
  note(await rendered(page, 30_000), '/ offline paints its app after a single visit')

  await context.close()
}

/* ------------------------------------------------------------------ */
/*  Scenario 2: every surface opened, then offline                     */
/* ------------------------------------------------------------------ */
{
  console.log('\n— every surface opened, then offline —')
  const context = await browser.newContext()
  const page = await prepare(await context.newPage())

  for (const pass of ['install', 'again under the worker']) {
    for (const entry of pages) {
      const response = await page.goto(`${base}${entry.path}`, { waitUntil: 'load' })
      check(response?.status() === 200, `${entry.path} loads online (${pass}, ${response?.status()})`)
      await page.waitForFunction(() => Boolean(navigator.serviceWorker?.controller), null, {
        timeout: WAIT,
      })
    }
  }

  const shell = await cachedPaths(page)
  for (const entry of pages) {
    check(shell.includes(entry.path), `${entry.path} cached under its own key`)
  }

  await context.setOffline(true)

  for (const entry of pages) {
    const response = await page.goto(`${base}${entry.path}`, { waitUntil: 'load' })
    check(response?.fromServiceWorker() ?? false, `${entry.path} offline served by the worker`)

    const title = await page.title()
    check(
      entry.titles.includes(title),
      `${entry.path} offline is its own page (title: ${title})`,
    )
    check(await rendered(page), `${entry.path} offline paints its own app`)

    const text = await page.evaluate(() =>
      (document.body.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 70),
    )
    console.log(`      ${entry.path} → "${text}"`)
  }

  const api = await page.evaluate(async () => {
    try {
      const response = await fetch('/api/health')
      return { status: response.status, body: await response.text() }
    } catch (error) {
      return { status: 0, body: String(error) }
    }
  })
  check(api.status === 503, `/api/* offline answers 503, not a hang (${api.status}: ${api.body.slice(0, 40)})`)

  await context.close()
}

await browser.close()

if (gaps.length > 0) {
  console.log(`\n${gaps.length} gap(s):`)
  for (const gap of gaps) console.log(`  - ${gap}`)
}
console.log(
  failures.length === 0
    ? `\nALL CHECKS PASSED${gaps.length ? ` (${gaps.length} gap(s) above)` : ''}`
    : `\n${failures.length} CHECK(S) FAILED`,
)
process.exit(failures.length === 0 ? 0 : 1)
