import { test, expect, type Page } from '@playwright/test'
import { provision, signIn, stubFirebase } from './support/field-sign-in'

/**
 * Proves the draft-and-approve loop through the real chat component.
 *
 * The worker signs in, opens Munda help, and starts a chat. Napster's socket is
 * replaced at the browser boundary by a fake that speaks the same event JSON, so
 * the test can deliver `function_implicitly_called` exactly as the platform does
 * and inspect what the app sends back. Everything between — the draft card, the
 * approval, the note write, the follow-up message — is the shipped code.
 */

declare global {
  interface Window {
    __napster?: unknown
    __napsterSent?: unknown[]
    __napsterEmit?: (payload: unknown) => void
  }
}

async function fakeNapster(page: Page) {
  await page.addInitScript(() => {
    const Real = window.WebSocket
    class FakeSocket {
      static OPEN = 1
      readyState = 1
      private listeners: Record<string, Array<(event: { data: string }) => void>> = {}
      constructor() {
        window.__napster = this
        window.__napsterSent = []
        setTimeout(() => this.emit({ event: 'avatar_state_changed', data: { state: 'ready' } }), 60)
      }
      addEventListener(type: string, listener: (event: { data: string }) => void) {
        ;(this.listeners[type] ??= []).push(listener)
      }
      emit(payload: unknown) {
        for (const listener of this.listeners.message ?? []) listener({ data: JSON.stringify(payload) })
      }
      send(raw: string) {
        window.__napsterSent?.push(JSON.parse(raw))
      }
      close() {
        this.readyState = 3
      }
    }
    function Patched(this: unknown, url: string | URL, protocols?: string | string[]) {
      if (String(url).startsWith('ws://fake-napster')) return new FakeSocket() as unknown as WebSocket
      return new Real(url, protocols)
    }
    Patched.prototype = Real.prototype
    ;(Patched as unknown as { OPEN: number }).OPEN = 1
    window.WebSocket = Patched as unknown as typeof WebSocket
    window.__napsterEmit = (payload: unknown) =>
      (window.__napster as unknown as { emit: (p: unknown) => void } | undefined)?.emit(payload)
  })
}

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
  await page.evaluate(() =>
    window.__napsterEmit?.({
      event: 'function_implicitly_called',
      data: {
        item_id: 'item_1',
        call_id: 'call_1',
        name: 'draft_visit_note',
        arguments: { reference: 'v1', note: 'Fever, given ORS.' },
      },
    }),
  )

  const draft = panel.locator('.assistant-chat-draft')
  await expect(draft).toBeVisible()
  await expect(draft).toContainText('Visit note for v1')
  await expect(draft).toContainText('Fever, given ORS.')
  await expect(draft).toContainText('nothing is saved until you approve it')

  // The call was answered with an interim result, in the platform's shape.
  const answered = await page.evaluate(() => window.__napsterSent ?? [])
  const interim = answered.find((entry) => (entry as { type?: string }).type === 'send_function_output') as
    | { data: { call_id: string; output: unknown } }
    | undefined
  expect(interim?.data.call_id).toBe('call_1')
  // A string, not an object: the platform hands an object to the model as "{}".
  expect(typeof interim?.data.output).toBe('string')
  expect(interim?.data.output).toContain('Awaiting the worker')
  expect(interim?.data.output).toContain('Fever, given ORS.')

  await draft.getByRole('button', { name: 'Save to visit' }).click()
  await expect(draft).toHaveCount(0)

  const afterSave = await page.evaluate(() => window.__napsterSent ?? [])
  const told = afterSave
    .filter((entry) => (entry as { type?: string }).type === 'send_message')
    .map((entry) => (entry as { data: { text: string } }).data.text)
  expect(told.join(' ')).toContain('approved')
  expect(told.join(' ')).toContain('Fever, given ORS.')

  // The agent's reply to the approval lands in the conversation.
  await page.evaluate(() =>
    window.__napsterEmit?.({
      event: 'message_received',
      data: { message: { role: 'assistant', action: 'completed', item_id: 'm2', content: 'Saved to the visit.' } },
    }),
  )
  await expect(panel.locator('.assistant-chat-log')).toContainText('Saved to the visit.')

  // Close the panel and read the record the save wrote.
  await page.keyboard.press('Escape')
  await expect(panel).toHaveCount(0)
  await page.locator('nav.side-nav').getByRole('button', { name: 'Today', exact: true }).click()
  await page.locator('button.visit-card', { hasText: '10:30' }).click()
  const notes = page.getByLabel('Anything else you noticed')
  await expect(notes).toHaveValue('Fever, given ORS.')
})
