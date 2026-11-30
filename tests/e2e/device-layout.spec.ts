import { test, expect } from '@playwright/test'
import { provision, signIn, stubFirebase } from './support/field-sign-in'

/**
 * The phone/web contract, in a real browser.
 *
 * device.test.ts proves the arithmetic with a stubbed `matchMedia`; this proves
 * the three portals actually lay out that way — the sign-in gates, the field
 * sidebar and tab bar, and the drawer's focus handling. The signed-in cases use
 * the same E2E auth seam as offline.spec.ts (vite.config.ts), not the emulator.
 */

const tracks = (page: import('@playwright/test').Page, selector: string) =>
  page.locator(selector).evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(' ').length)

test.describe('desk window at 1280px', () => {
  test.use({ viewport: { width: 1280, height: 900 } })

  test('gates are two-column and the field app keeps its sidebar', async ({ context, page }) => {
    await page.goto('/app.html')
    await expect(page.locator('html')).toHaveAttribute('data-device', 'web')
    expect(await tracks(page, '.auth')).toBe(2)

    await page.goto('/admin.html')
    await expect(page.locator('html')).toHaveAttribute('data-device', 'web')
    expect(await tracks(page, '.auth')).toBe(2)

    await page.goto('/clinic.html')
    await expect(page.locator('html')).toHaveAttribute('data-device', 'web')

    await page.goto('/app.html')
    await stubFirebase(context)
    await signIn(page)
    await provision(page)
    await expect(page.locator('nav.side-nav')).toBeVisible({ timeout: 30_000 })
    await expect(page.locator('.tabbar')).toBeHidden()
    await expect(page.locator('.hdr-menu')).toBeHidden()
  })
})

test.describe('narrow desk window at 850px', () => {
  test.use({ viewport: { width: 850, height: 900 } })

  test('the desks keep their chrome while the field app is already a phone', async ({ page }) => {
    await page.goto('/clinic.html')
    await expect(page.locator('html')).toHaveAttribute('data-device', 'web')

    await page.goto('/admin.html')
    await expect(page.locator('html')).toHaveAttribute('data-device', 'web')
    expect(await tracks(page, '.auth')).toBe(2)

    await page.goto('/app.html')
    await expect(page.locator('html')).toHaveAttribute('data-device', 'phone')
    expect(await tracks(page, '.auth')).toBe(1)
  })
})

test.describe('phone at 390px', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  test('every portal drops its desk chrome', async ({ page }) => {
    await page.goto('/app.html')
    await expect(page.locator('html')).toHaveAttribute('data-device', 'phone')
    expect(await tracks(page, '.auth')).toBe(1)
    await expect(page.locator('.auth-story-copy')).toBeHidden()

    await page.goto('/admin.html')
    await expect(page.locator('html')).toHaveAttribute('data-device', 'phone')
    expect(await tracks(page, '.auth')).toBe(1)

    await page.goto('/clinic.html')
    await expect(page.locator('html')).toHaveAttribute('data-device', 'phone')
  })
})

test.describe('phone in landscape at 844x390', () => {
  test.use({ viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true })

  test('stays a phone, and the field drawer holds and returns focus', async ({ context, page }) => {
    // The clinic breakpoint is 780px: only the pointer can make this a phone.
    await page.goto('/clinic.html')
    await expect(page.locator('html')).toHaveAttribute('data-device', 'phone')

    await page.goto('/app.html')
    await stubFirebase(context)
    await signIn(page)
    await provision(page)
    await expect(page.locator('html')).toHaveAttribute('data-device', 'phone')
    await expect(page.locator('.tabbar')).toBeVisible()
    await expect(page.locator('nav.side-nav')).toBeHidden()

    const menu = page.locator('.hdr-menu')
    await expect(menu).toBeVisible()
    await menu.click()
    const drawer = page.locator('.drawer')
    const close = drawer.getByRole('button', { name: /Close/ }).first()
    await expect(drawer).toBeVisible()
    await expect(close).toBeFocused()

    await page.keyboard.press('Shift+Tab')
    expect(await drawer.evaluate((el) => el.contains(document.activeElement))).toBe(true)
    await expect(close).not.toBeFocused()

    await page.keyboard.press('Escape')
    await expect(drawer).toBeHidden()
    await expect(menu).toBeFocused()
  })
})
