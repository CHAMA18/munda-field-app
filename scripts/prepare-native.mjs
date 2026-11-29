/**
 * Finish the native web bundle.
 *
 * `vite build --mode native` writes only the field app into `native/www`, with
 * `app.html` as the entry. Capacitor loads `index.html` from the bundle root,
 * so the entry is renamed. The landing page and the clinic desk are web-only
 * surfaces and are left out of the binary.
 *
 * Run by `bun run native:build`; `cap sync` copies the result into the
 * Android and iOS projects.
 */
import { readFile, writeFile, rm, access } from 'node:fs/promises'
import { join } from 'node:path'

const WWW = 'native/www'

const exists = async (path) =>
  access(path).then(
    () => true,
    () => false,
  )

const entry = join(WWW, 'app.html')
if (!(await exists(entry))) {
  console.error(
    `[native] ${entry} is missing. Build first: vite build --mode native`,
  )
  process.exit(1)
}

// The web app manifest describes an installable web page; the bundle is already
// installed. Its link would 404 once the file is gone below.
const html = (await readFile(entry, 'utf8')).replace(/\n *<link rel="manifest"[^>]*>/, '')
await writeFile(join(WWW, 'index.html'), html)
await rm(entry)

// Nothing in the installed app links to these; shipping them would only add
// weight (and a service worker competing with the binary's own bundle).
for (const file of ['clinic.html', 'sw.js', 'manifest.webmanifest']) {
  const path = join(WWW, file)
  if (await exists(path)) await rm(path)
}

// The landing page's background film is 1.8 MB of video the field app never
// plays (it uses the still poster for the sign-in story).
await rm(join(WWW, 'video/dawn.mp4'), { force: true })

// The native bundle needs a district origin to authorize first sign-in and sync.
const envFile = await readFile('.env.native', 'utf8').catch(() => '')
const apiBase =
  process.env.VITE_API_BASE ?? envFile.match(/^\s*VITE_API_BASE\s*=\s*(.+)$/m)?.[1]?.trim() ?? ''

if (!apiBase) {
  console.warn(
    '\n[native] VITE_API_BASE is not set: first sign-in and sync need the district.\n' +
      '         Set it in .env.native (or the shell) before shipping, e.g.\n' +
      '         VITE_API_BASE=https://your-district.example.org\n',
  )
} else {
  console.log(`[native] District API base: ${apiBase}`)
}

console.log(`[native] ${WWW}/index.html ready`)
