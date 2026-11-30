import { afterAll, describe, expect, test } from 'bun:test'

/**
 * The portals used to ask only how wide the window was, so a handheld in
 * landscape (932px wide, coarse pointer) was laid out as a desk. These cases
 * pin the classification that the stylesheets and the drawers now share.
 */

const originalWindow = (globalThis as { window?: unknown }).window

/**
 * `coarse` is the main touch pointer; `fine` is any trackpad or mouse. `search`
 * stands in for `location.search`, and `stored` for the session's override.
 */
function viewport(width: number, coarse: boolean, fine = false, search = '', stored: Record<string, string> = {}) {
  ;(globalThis as { window?: unknown }).window = {
    innerWidth: width,
    location: { search },
    sessionStorage: {
      getItem: (key: string) => stored[key] ?? null,
      setItem: (key: string, value: string) => { stored[key] = value },
      removeItem: (key: string) => { delete stored[key] },
    },
    matchMedia: (query: string) => ({
      matches:
        (query === '(pointer: coarse)' && coarse) || (query === '(any-pointer: fine)' && fine),
    }),
    addEventListener: () => {},
    removeEventListener: () => {},
  }
  return stored
}

afterAll(() => {
  if (originalWindow === undefined) delete (globalThis as { window?: unknown }).window
  else (globalThis as { window?: unknown }).window = originalWindow
})

describe('device kind', () => {
  test('a narrow window is a phone and a wide one is web', async () => {
    const { deviceKind } = await import('../src/lib/device')
    viewport(390, false)
    expect(deviceKind()).toBe('phone')
    viewport(1280, false)
    expect(deviceKind()).toBe('web')
  })

  test('a handheld in landscape stays a phone past the window breakpoint', async () => {
    const { deviceKind } = await import('../src/lib/device')
    viewport(1000, true)
    expect(deviceKind()).toBe('phone')
    viewport(899, false)
    expect(deviceKind()).toBe('phone')
  })

  test('a touch-only screen is a phone at any width, in either orientation', async () => {
    const { deviceKind } = await import('../src/lib/device')
    // A tablet, the same device rotated: the kind must not change with width.
    viewport(1024, true)
    expect(deviceKind()).toBe('phone')
    viewport(1366, true)
    expect(deviceKind()).toBe('phone')
  })

  test('?device= answers the layout question, and the answer survives the page', async () => {
    const { deviceKind, DEVICE_OVERRIDE_KEY } = await import('../src/lib/device')
    // Forced to the phone layout on a wide desk window...
    viewport(1280, false, true, '?device=phone')
    expect(deviceKind()).toBe('phone')
    // ...and kept for the rest of the tab, even on a touch-only phone.
    const stored = { [DEVICE_OVERRIDE_KEY]: 'web' }
    viewport(390, true, false, '', stored)
    expect(deviceKind()).toBe('web')
    // ?device=auto hands the decision back to the device.
    viewport(390, true, false, '?device=auto', stored)
    expect(deviceKind()).toBe('phone')
    expect(stored[DEVICE_OVERRIDE_KEY]).toBeUndefined()
  })

  test('a touch-screen laptop keeps the desk even with a coarse touch pointer', async () => {
    const { deviceKind, ADMIN_PHONE_MAX_WIDTH, CLINIC_PHONE_MAX_WIDTH } = await import(
      '../src/lib/device'
    )
    // 1000px wide, touch screen, but a trackpad or mouse is present too.
    viewport(1000, true, true)
    expect(deviceKind()).toBe('web')
    expect(deviceKind(ADMIN_PHONE_MAX_WIDTH)).toBe('web')
    expect(deviceKind(CLINIC_PHONE_MAX_WIDTH)).toBe('web')
    // A fine pointer alone, with no coarse one, is also a desk.
    viewport(1000, false, true)
    expect(deviceKind()).toBe('web')
    // Only a touch-only screen up to the handheld width is still a phone.
    viewport(1000, true, false)
    expect(deviceKind()).toBe('phone')
  })

  test('a narrow desktop window keeps the desk chrome on the desks', async () => {
    const { deviceKind, ADMIN_PHONE_MAX_WIDTH, CLINIC_PHONE_MAX_WIDTH } = await import('../src/lib/device')
    viewport(850, false)
    // The field app gives up at 899; both desks still draw their rail and tabs.
    expect(deviceKind()).toBe('phone')
    expect(deviceKind(ADMIN_PHONE_MAX_WIDTH)).toBe('web')
    expect(deviceKind(CLINIC_PHONE_MAX_WIDTH)).toBe('web')
  })

  test('a real phone drops the desk chrome at any desk width', async () => {
    const { deviceKind, ADMIN_PHONE_MAX_WIDTH, CLINIC_PHONE_MAX_WIDTH } = await import('../src/lib/device')
    viewport(850, true)
    expect(deviceKind(ADMIN_PHONE_MAX_WIDTH)).toBe('phone')
    expect(deviceKind(CLINIC_PHONE_MAX_WIDTH)).toBe('phone')
    // Each desk keeps its chrome down to its own breakpoint, then gives up:
    // the district at 801, the clinic at 781. A narrow desktop window above
    // those keeps the desk even though the field app would already be a phone.
    viewport(850, false)
    expect(deviceKind()).toBe('phone')
    expect(deviceKind(CLINIC_PHONE_MAX_WIDTH)).toBe('web')
    expect(deviceKind(ADMIN_PHONE_MAX_WIDTH)).toBe('web')
    viewport(801, false)
    expect(deviceKind(ADMIN_PHONE_MAX_WIDTH)).toBe('web')
    expect(deviceKind(CLINIC_PHONE_MAX_WIDTH)).toBe('web')
    viewport(800, false)
    expect(deviceKind(ADMIN_PHONE_MAX_WIDTH)).toBe('phone')
    viewport(781, false)
    expect(deviceKind(CLINIC_PHONE_MAX_WIDTH)).toBe('web')
    viewport(780, false)
    expect(deviceKind(CLINIC_PHONE_MAX_WIDTH)).toBe('phone')
  })
})
