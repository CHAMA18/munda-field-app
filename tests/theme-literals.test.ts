import { describe, expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * The theme owns every colour. Component stylesheets paint with tokens only, so
 * a surface cannot outrank `[data-theme='dark']` the way the cream sidebar did:
 * a hard-coded background won on specificity and the theme never applied.
 *
 * `styles.css` is older and still carries literals for one-off tints and
 * gradients. It is held to the rule that matters there: a light background is a
 * decision, so it must have a dark-theme counterpart. Translucent overlays
 * (rgba with alpha below 1) are allowed everywhere — a scrim or a wash is not a
 * surface, and it is deliberately theme-neutral.
 */

const stripComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '')

const read = (path: string) => stripComments(readFileSync(path, 'utf8'))

const COMPONENT_SHEETS = [
  ...readdirSync('src/components')
    .filter((file) => file.endsWith('.css'))
    .map((file) => join('src/components', file)),
  'src/admin/admin.css',
  'src/clinic/clinic.css',
]

/** Properties that paint a surface or ink. Shadows and masks are not surfaces. */
const SURFACE_PROPERTIES = new Set(['background', 'background-color', 'color', 'border-color'])

const declarations = (css: string) =>
  [...css.matchAll(/([a-z-]+)\s*:\s*([^;{}]+);/g)].map((match) => ({
    property: match[1].toLowerCase(),
    value: match[2].trim(),
  }))

/** Hex, or an opaque rgb()/rgba() — anything that paints a fixed colour. */
const literalColour = (value: string) => {
  if (/#[0-9a-fA-F]{3,8}\b/.test(value)) return true
  const rgb = value.match(/rgba?\(\s*\d+\s*,\s*\d+\s*,\s*\d+(?:\s*,\s*([\d.]+))?\s*\)/)
  if (!rgb) return false
  return rgb[1] === undefined || Number(rgb[1]) >= 1
}

const luminance = (hex: string) => {
  let digits = hex.replace('#', '')
  if (digits.length === 3) digits = [...digits].map((digit) => digit + digit).join('')
  if (digits.length < 6) return null
  const [r, g, b] = [0, 2, 4].map((index) => parseInt(digits.slice(index, index + 2), 16))
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255
}

const rules = (css: string) =>
  [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((match) => ({
    selector: match[1].trim(),
    body: match[2],
  }))

const darkSelectors = (css: string) => {
  const covered = new Set<string>()
  for (const { selector } of rules(css)) {
    for (const part of selector.split(',')) {
      const trimmed = part.trim()
      if (trimmed.startsWith("[data-theme='dark']")) {
        covered.add(trimmed.slice("[data-theme='dark']".length).trim())
      }
    }
  }
  return covered
}

describe('the theme owns the colours', () => {
  test('component stylesheets paint with tokens, not literals', () => {
    const offenders: string[] = []
    for (const sheet of COMPONENT_SHEETS) {
      for (const { property, value } of declarations(read(sheet))) {
        if (!SURFACE_PROPERTIES.has(property)) continue
        if (literalColour(value)) offenders.push(`${sheet}: ${property}: ${value}`)
      }
    }
    expect(offenders).toEqual([])
  })

  test('a light background in styles.css has a dark-theme counterpart', () => {
    const css = read('src/styles.css')
    const covered = darkSelectors(css)
    const offenders: string[] = []
    for (const { selector, body } of rules(css)) {
      if (selector.includes("[data-theme='dark']")) continue
      for (const { property, value } of declarations(body)) {
        if (property !== 'background' && property !== 'background-color') continue
        for (const hex of value.match(/#[0-9a-fA-F]{3,8}\b/g) ?? []) {
          const level = luminance(hex)
          if (level === null || level < 0.8) continue
          const bases = selector.split(',').map((part) => part.trim())
          if (bases.every((base) => covered.has(base))) continue
          offenders.push(`${selector} { ${property}: ${value} } — ${hex} stays light in dark mode`)
        }
      }
    }
    expect(offenders).toEqual([])
  })

  test('surface tokens are defined for both themes', () => {
    const theme = read('src/theme.css')
    const block = (pattern: RegExp) => theme.match(pattern)?.[0] ?? ''
    const lightBlock = block(/^:root\s*\{[\s\S]*?\n\}/m)
    const darkBlock = block(/^\[data-theme='dark'\]\s*\{[\s\S]*?\n\}/m)
    for (const token of ['--side-bg', '--clay-solid', '--on-clay', '--card', '--paper', '--ink']) {
      expect({ token, light: lightBlock.includes(token), dark: darkBlock.includes(token) })
        .toEqual({ token, light: true, dark: true })
    }
  })
})
