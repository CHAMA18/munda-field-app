import { test, expect } from '@playwright/test'
import { provision, signIn, stubFirebase } from './support/field-sign-in'
import { signInDesk, stubDeskFirebase } from './support/desk-sign-in'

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

  /**
   * The rails live in the corner of the screen, not floating in the page, and
   * all three run the full height of the window: flush to the left edge, from
   * the very top to the bottom, with the topbar beside the rail rather than
   * across it. The clinic rail once floated below its topbar.
   */
  test('the clinic rail is flush to the corner, full height, with the topbar beside it', async ({ context, page }) => {
    await stubDeskFirebase(context, {
      token: 'e2e-clinic-token',
      email: 'desk@chikwanda.munda.health',
      name: 'Sister Rudo',
      uid: 'e2e-clinic-desk',
    })
    await page.goto('/clinic.html')
    await signInDesk(page, 'desk@chikwanda.munda.health', 'Clinic email')

    const rail = page.locator('.clinic-sidebar')
    await expect(rail).toBeVisible({ timeout: 30_000 })

    const geometry = await page.evaluate(() => {
      const railBox = (document.querySelector('.clinic-sidebar') as HTMLElement).getBoundingClientRect()
      const topbar = (document.querySelector('.clinic-top') as HTMLElement).getBoundingClientRect()
      const box = (selector: string) => (document.querySelector(selector) as HTMLElement).getBoundingClientRect()
      return {
        x: Math.round(railBox.x),
        top: Math.round(railBox.y),
        bottom: Math.round(railBox.bottom),
        width: Math.round(railBox.width),
        topbarRight: Math.round(topbar.right),
        topbarBottom: Math.round(topbar.bottom),
        mainLeft: Math.round(box('.clinic-main').left),
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
      }
    })

    expect(geometry.x, 'the rail touches the left edge').toBe(0)
    expect(geometry.top, 'the rail starts at the top of the window').toBe(0)
    expect(geometry.bottom, 'the rail runs to the bottom of the screen').toBe(geometry.viewportHeight)
    expect(geometry.topbarBottom, 'the topbar is one bar tall').toBe(64)
    expect(geometry.mainLeft, 'the queue starts beside the rail').toBe(geometry.width)
    expect(geometry.topbarRight, 'the topbar spans only the queue, not the rail').toBe(geometry.viewportWidth)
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
