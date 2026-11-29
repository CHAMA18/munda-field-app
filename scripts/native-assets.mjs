/**
 * Render the app icon and launch images from the brand mark.
 *
 * `public/brand/mark.svg` is the source of truth for the mark, but the app
 * stores need raster PNGs at fixed sizes. Chromium (already installed for the
 * Playwright tests) renders them, then `capacitor-assets generate` fans them out
 * to the Android mipmaps and the iOS asset catalogue.
 *
 *   node scripts/native-assets.mjs
 *   npx capacitor-assets generate --android --ios
 *
 * Both are wrapped by `bun run native:assets`.
 */
import { mkdir } from 'node:fs/promises'
import { chromium } from '@playwright/test'

const OUT = 'native/assets'
const FOREST = '#24331F'
const CREAM = '#F4E8D3'
const CLAY = '#B8482B'
const PAPER = '#FBF4E8'

/** The seal from public/brand/mark.svg, as a standalone glyph. */
function mark({ disc, stroke, dot }) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96">
    <circle cx="48" cy="48" r="46" fill="${disc}" />
    <path d="M22 66 L22 44 A 10 10 0 0 1 42 44 L42 66 M42 44 A 10 10 0 0 1 62 44 L62 66"
      fill="none" stroke="${stroke}" stroke-width="7" stroke-linecap="round" stroke-linejoin="round" />
    <circle cx="74" cy="64" r="4.8" fill="${dot}" />
  </svg>`
}

const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1024, height: 1024 } })

/** Screenshot one square composition at `size`, with an optional background. */
async function render(file, size, { background, glyph, glyphSize }) {
  await page.setViewportSize({ width: size, height: size })
  await page.setContent(
    `<!doctype html><html><head><style>
       html, body { margin: 0; height: 100%; }
       body {
         display: grid; place-items: center;
         background: ${background ?? 'transparent'};
       }
       svg { width: ${glyphSize}px; height: ${glyphSize}px; display: block; }
     </style></head><body>${glyph}</body></html>`,
  )
  await page.screenshot({ path: `${OUT}/${file}`, omitBackground: true })
}

await mkdir(OUT, { recursive: true })

const seal = mark({ disc: FOREST, stroke: CREAM, dot: CLAY })
const sealInverse = mark({ disc: CREAM, stroke: FOREST, dot: CLAY })

// Store icon: the seal on paper with breathing room.
await render('icon.png', 1024, { background: PAPER, glyph: seal, glyphSize: 780 })

// Android adaptive icon: the glyph must sit inside the 66% safe circle, and the
// background is a separate plate the launcher can mask.
await render('icon-foreground.png', 1024, { glyph: seal, glyphSize: 560 })
await render('icon-background.png', 1024, { background: PAPER, glyph: '', glyphSize: 0 })

// Launch images: 2732 square, cropped to the device, mark near the middle.
await render('splash.png', 2732, { background: CREAM, glyph: seal, glyphSize: 480 })
await render('splash-dark.png', 2732, { background: FOREST, glyph: sealInverse, glyphSize: 480 })

await browser.close()
console.log(`[native] icon and launch images written to ${OUT}/`)
