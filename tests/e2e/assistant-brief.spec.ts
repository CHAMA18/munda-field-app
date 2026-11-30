import { test, expect } from '@playwright/test'
import { provision, signIn, stubFirebase } from './support/field-sign-in'

/**
 * The assistant is briefed from the visit, not from the household.
 *
 * Opening a visit and pressing "Ask about this visit" opens Munda help with a
 * draft built from the visit's guidance and the protocol version that produced
 * it. The draft carries rule references and no name, village or household id —
 * the chat is a third party, so the brief is the only way clinical context
 * reaches it.
 */

test('a visit briefs Munda help without naming the household', async ({ context, page }) => {
  await stubFirebase(context)
  await page.goto('/app.html')
  await signIn(page)
  await provision(page)

  const nav = page.locator('nav.side-nav')
  await nav.getByRole('button', { name: 'Today', exact: true }).click()
  await page.locator('button.visit-card', { hasText: '10:30' }).click()
  await expect(page.locator('.sheet')).toBeVisible()

  await page.getByRole('button', { name: 'Ask about this visit' }).click()

  const panel = page.locator('.assistant-bubble-panel')
  await expect(panel).toBeVisible()
  const brief = (await page.locator('.assistant-chat-brief').innerText()).replace(/\s+/g, ' ')
  expect(brief).toContain('Grounded in Protocol')
  expect(brief).toContain('Drafted from this visit')

  // The household the visit belongs to must not appear anywhere in the panel.
  const panelText = (await panel.innerText()).toLowerCase()
  for (const identifier of ['amara bello', 'bello household', 'testville']) {
    expect(panelText).not.toContain(identifier)
  }
})
