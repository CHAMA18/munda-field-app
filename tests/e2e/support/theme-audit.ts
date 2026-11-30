import { expect, type Page } from '@playwright/test'

/**
 * Dark-mode surface audit.
 *
 * Two questions, asked of the live DOM after a portal is signed in and the dark
 * theme is applied:
 *
 * 1. Is any panel-sized surface still painted light? A cream card, sheet or
 *    sidebar is the failure we hit twice — a hard-coded background outranking
 *    the theme. Pills, badges and buttons are deliberately inverse (cream with
 *    dark ink), so the threshold is area-based: panels, not controls.
 * 2. Is any text unreadable against whatever is actually behind it? The colour
 *    is resolved up the tree, because a link on a cream sidebar has no
 *    background of its own — that is exactly how the sidebar bug looked.
 *
 * Thresholds follow WCAG AA: 4.5:1 for body text, 3:1 for large text.
 */

interface Rgb {
  r: number
  g: number
  b: number
  a: number
}

const audit = () => {
  const parse = (value: string): Rgb | null => {
    const match = value.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/)
    if (!match) return null
    return { r: +match[1], g: +match[2], b: +match[3], a: match[4] === undefined ? 1 : +match[4] }
  }
  const firstStop = (value: string): Rgb | null => {
    const match = value.match(/rgba?\([^)]*\)|#[0-9a-fA-F]{3,8}\b/)
    if (!match) return null
    if (match[0].startsWith('#')) {
      let hex = match[0].slice(1)
      if (hex.length === 3) hex = [...hex].map((c) => c + c).join('')
      return { r: parseInt(hex.slice(0, 2), 16), g: parseInt(hex.slice(2, 4), 16), b: parseInt(hex.slice(4, 6), 16), a: 1 }
    }
    return parse(match[0])
  }
  const relative = ({ r, g, b }: Rgb) => {
    const channel = (value: number) => {
      const v = value / 255
      return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
    }
    return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b)
  }
  const luminance = (c: Rgb) => relative(c)
  const contrast = (a: Rgb, b: Rgb) => {
    const x = relative(a)
    const y = relative(b)
    return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
  }

  /** The paint behind this element, walking out until something is opaque. */
  const backdrop = (start: Element): Rgb => {
    let node: Element | null = start
    while (node) {
      const style = getComputedStyle(node)
      const own = parse(style.backgroundColor)
      if (own && own.a >= 0.85) return own
      const image = style.backgroundImage
      if (image && image !== 'none' && image.includes('gradient')) {
        const stop = firstStop(image)
        if (stop && stop.a >= 0.85) return stop
      }
      node = node.parentElement
    }
    return { r: 20, g: 17, b: 13, a: 1 }
  }

  const describe = (el: Element) => {
    const id = el.id ? `#${el.id}` : ''
    const classes = [...el.classList].slice(0, 2).map((name) => `.${name}`).join('')
    return `${el.tagName.toLowerCase()}${id}${classes}`
  }

  const visible = (el: Element) => {
    const rect = el.getBoundingClientRect()
    if (rect.width === 0 || rect.height === 0) return null
    const style = getComputedStyle(el)
    if (style.visibility === 'hidden' || style.display === 'none' || Number(style.opacity) === 0) return null
    return { rect, style }
  }

  const lightPanels: string[] = []
  const unreadable: string[] = []
  let panels = 0
  let painted = 0

  for (const el of Array.from(document.querySelectorAll('body *'))) {
    const shown = visible(el)
    if (!shown) continue
    const { rect, style } = shown
    const own = parse(style.backgroundColor)
    const image = style.backgroundImage

    // 1. Panel-sized painted surfaces.
    if (rect.width * rect.height >= 60_000) {
      panels += 1
      const paint = own && own.a >= 0.85
        ? own
        : image && image !== 'none' && image.includes('gradient') && !style.backgroundColor.startsWith('rgba(0, 0, 0, 0)')
          ? firstStop(image)
          : null
      if (paint && paint.a >= 0.85) {
        painted += 1
        if (luminance(paint) > 0.82) {
          lightPanels.push(`${describe(el)} ${Math.round(rect.width)}x${Math.round(rect.height)} ${style.backgroundColor}`)
        }
      }
    }

    // 2. Text against its real backdrop.
    const text = [...el.childNodes]
      .filter((node) => node.nodeType === Node.TEXT_NODE)
      .map((node) => node.textContent ?? '')
      .join('')
      .trim()
    if (!text) continue
    const ink = parse(style.color)
    if (!ink || ink.a < 0.1) continue
    const behind = backdrop(el)
    const ratio = contrast(ink, behind)
    const size = parseFloat(style.fontSize)
    const weight = Number(style.fontWeight) || 400
    const large = size >= 24 || (size >= 18.66 && weight >= 700)
    const floor = large ? 3 : 4.5
    if (ratio < floor) {
      unreadable.push(
        `${describe(el)} "${text.slice(0, 24)}" ${style.color} on rgb(${behind.r}, ${behind.g}, ${behind.b}) ${ratio.toFixed(2)}:1`,
      )
    }
  }

  return {
    lightPanels: [...new Set(lightPanels)],
    unreadable: [...new Set(unreadable)],
    panels,
    painted,
  }
}

/** Fails if a panel-sized surface is still light, or text cannot be read. */
export async function expectDarkSurfaces(page: Page, label: string) {
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  const result = await page.evaluate(audit)
  // A portal that failed to render would otherwise pass both checks silently.
  await expect(page.locator('body')).toContainText(/\w{4,}/)
  expect(result.panels, `${label}: no panel-sized element found — did the portal render?`).toBeGreaterThan(0)
  expect(result.lightPanels, `${label}: surfaces still painted light in dark mode`).toEqual([])
  expect(result.unreadable, `${label}: text below readable contrast in dark mode`).toEqual([])
}
