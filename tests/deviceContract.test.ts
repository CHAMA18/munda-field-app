import { readFileSync } from 'node:fs'
import { describe, expect, test } from 'bun:test'

/**
 * The classifier, the pre-paint scripts in the HTML shells and the stylesheets
 * are three files that have to agree. The unit tests in device.test.ts cover
 * the arithmetic; these read the sources and fail when one side drifts —
 * a breakpoint changed in one place, a storage key renamed, or a phone chrome
 * rule reintroduced under a width query, which is how the two layouts forked
 * in the first place.
 */

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')

interface Rule {
  atRules: string[]
  selector: string
  body: string
}

/** Declaration blocks with the at-rules around them. */
function rules(css: string): Rule[] {
  const source = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const found: Rule[] = []
  const stack: string[] = []
  let buffer = ''
  for (const char of source) {
    if (char === '{') {
      stack.push(buffer.trim())
      buffer = ''
    } else if (char === '}') {
      const head = stack.pop() ?? ''
      if (!head.startsWith('@')) {
        found.push({
          atRules: stack.filter((entry) => entry.startsWith('@')),
          selector: head,
          body: buffer,
        })
      }
      buffer = ''
    } else {
      buffer += char
    }
  }
  return found
}

const CHROME = /(^|[\s,>~+])\.(side|tabbar|hdr-menu|admin-rail|admin-menu|clinic-top|clinic-tabs)(?![\w-])/

describe('device contract', () => {
  const device = read('src/lib/device.ts')

  test('every HTML shell pins the same width breakpoint as device.ts', () => {
    const constants = {
      'app.html': /const PHONE_MAX_WIDTH = (\d+)/.exec(device)?.[1],
      'admin.html': /ADMIN_PHONE_MAX_WIDTH = (\d+)/.exec(device)?.[1],
      'clinic.html': /CLINIC_PHONE_MAX_WIDTH = (\d+)/.exec(device)?.[1],
    }
    for (const [page, expected] of Object.entries(constants)) {
      expect(expected, `${page} should have a breakpoint to check`).toBeTruthy()
      const pinned = /window\.innerWidth <= (\d+)/.exec(read(page))?.[1]
      expect(pinned, `${page} pre-paint width`).toBe(expected)
    }
  })

  test('the HTML shells remember the override under the same key', () => {
    const key = /DEVICE_OVERRIDE_KEY = '([^']+)'/.exec(device)?.[1]
    expect(key).toBeTruthy()
    for (const page of ['app.html', 'admin.html', 'clinic.html']) {
      const html = read(page)
      expect(html, `${page} should read the override`).toContain(`sessionStorage.setItem('${key}'`)
      expect(html, `${page} should pin a device before the module runs`).toContain(
        "document.documentElement.dataset.device = forced",
      )
      expect(html.indexOf('munda-device')).toBeLessThan(html.indexOf('type="module"'))
    }
  })

  test('phone chrome is never shown or hidden by a width query alone', () => {
    // Padding and type may still tune with width; whether a rail, tab bar or
    // drawer exists is the device's answer. A desk-only rule is allowed when it
    // is also gated on `data-device='web'`.
    const offenders = ['src/styles.css', 'src/admin/admin.css', 'src/clinic/clinic.css'].flatMap(
      (file) =>
        rules(read(file))
          .filter((rule) => rule.atRules.some((at) => /^@media[^{]*width/.test(at)))
          .filter((rule) => CHROME.test(rule.selector))
          .filter((rule) => /display\s*:/.test(rule.body))
          .filter((rule) => !rule.selector.includes("data-device='"))
          .map((rule) => `${file}: ${rule.selector}`),
    )
    expect(offenders).toEqual([])
  })
})
