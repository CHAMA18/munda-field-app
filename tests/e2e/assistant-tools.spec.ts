import { test, expect } from '@playwright/test'
import { provision, signIn, stubFirebase } from './support/field-sign-in'
import { answerFor, emitNapster, fakeNapster, napsterSent } from './support/fake-napster'

/**
 * Proves both tool paths through the real chat component.
 *
 * The worker signs in, opens Munda help, and starts a chat. Napster's socket is
 * replaced at the browser boundary by a fake that speaks the same event JSON, so
 * the test can deliver `function_implicitly_called` exactly as the platform does
 * and inspect what the app sends back. Everything between — the draft card, the
 * approval, the note write, the follow-up message — is the shipped code.
 *
 * Two calls go through it: a draft, which the device composes and saves only on
 * approval, and a tool the district owns, which is posted to the executor and
 * answered with the executor's own sentence.
 */

/**
 * The offline shell's service worker answers `/api` GETs itself (`public/sw.js`),
 * and Playwright's routes never see a request a worker made. With it live, the
 * `/api/assistant/status` stub below was bypassed, the real dev server answered
 * `video: true`, and the launcher opened a video session instead of the chat
 * button this spec clicks. Blocking the worker is what lets the stub win.
 */
test.use({ serviceWorkers: 'block' })

test('a drafted visit note appears, saves on approval, and the agent replies', async ({ context, page }) => {
  await stubFirebase(context)
  await fakeNapster(page)
  await page.route('**/api/assistant/status', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ configured: true, channels: { chat: true, video: false } }),
    }),
  )
  await page.route('**/api/assistant/connection', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ channel: 'chat', url: 'ws://fake-napster/session?token=test' }),
    }),
  )

  await page.goto('/app.html')
  await signIn(page)
  await provision(page)

  await page.getByRole('button', { name: 'Start Munda video' }).click()
  const panel = page.locator('.assistant-bubble-panel')
  await expect(panel).toBeVisible()
  await panel.getByRole('button', { name: 'Start chat' }).click()
  await expect(panel.getByText('Connected to Napster')).toBeVisible()

  // Napster delivers the call exactly as the platform does over the socket.
  await emitNapster(page, {
    event: 'function_implicitly_called',
    data: {
      item_id: 'item_1',
      call_id: 'call_1',
      name: 'draft_visit_note',
      arguments: { reference: 'v1', note: 'Fever, given ORS.' },
    },
  })

  const draft = panel.locator('.assistant-chat-draft')
  await expect(draft).toBeVisible()
  await expect(draft).toContainText('Visit note for v1')
  await expect(draft).toContainText('Fever, given ORS.')
  await expect(draft).toContainText('nothing is saved until you approve it')

  // The call was answered with an interim result, in the platform's shape.
  await expect.poll(() => answerFor(page, 'call_1')).toContain('Awaiting the worker')
  const interim = await answerFor(page, 'call_1')
  // A string, not an object: the platform hands an object to the model as "{}".
  expect(typeof interim).toBe('string')
  expect(interim).toContain('Fever, given ORS.')

  // A tool this device does not answer goes to the district: the call is posted
  // to the executor with its turn, and the sentence the executor returns is what
  // the agent hears. The field role cannot call the desk's acknowledge tool, and
  // only the district can say so — the device would have answered "There is no
  // tool called acknowledge_referral.", which is the string this rules out.
  const posted = page.waitForRequest((request) =>
    request.method() === 'POST' && request.url().includes('/api/assistant/tools/acknowledge_referral'))
  await emitNapster(page, {
    event: 'function_implicitly_called',
    data: {
      item_id: 'item_2',
      call_id: 'call_2',
      name: 'acknowledge_referral',
      arguments: { referralId: 'ref-1', note: 'Called the family' },
    },
  })
  const request = await posted
  const sentBody = request.postDataJSON() as { callId?: unknown; turnId?: unknown; arguments?: unknown }
  expect(sentBody.callId).toBe('call_2')
  expect(sentBody.arguments).toEqual({ referralId: 'ref-1', note: 'Called the family' })
  expect(typeof sentBody.turnId).toBe('string')
  expect(request.headers().authorization).toMatch(/^Bearer \S+/)

  // The executor's answer, not the device's: read it off the socket it answered.
  await expect.poll(() => answerFor(page, 'call_2'))
    .toBe('The worker role cannot call acknowledge_referral.')

  await draft.getByRole('button', { name: 'Save to visit' }).click()
  await expect(draft).toHaveCount(0)

  const afterSave = await napsterSent(page)
  const told = afterSave
    .filter((entry) => entry.type === 'send_message')
    .map((entry) => String(entry.data?.text ?? ''))
  expect(told.join(' ')).toContain('approved')
  expect(told.join(' ')).toContain('Fever, given ORS.')

  // The agent's reply to the approval lands in the conversation.
  await emitNapster(page, {
    event: 'message_received',
    data: { message: { role: 'assistant', action: 'completed', item_id: 'm2', content: 'Saved to the visit.' } },
  })
  await expect(panel.locator('.assistant-chat-log')).toContainText('Saved to the visit.')

  // Close the panel and read the record the save wrote.
  await page.keyboard.press('Escape')
  await expect(panel).toHaveCount(0)
  await page.locator('nav.side-nav').getByRole('button', { name: 'Today', exact: true }).click()
  await page.locator('button.visit-card', { hasText: '10:30' }).click()
  const notes = page.getByLabel('Anything else you noticed')
  await expect(notes).toHaveValue('Fever, given ORS.')
})
