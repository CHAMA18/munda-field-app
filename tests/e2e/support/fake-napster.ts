import type { Page } from '@playwright/test'

/**
 * Napster's socket, replaced at the browser boundary by a fake that speaks the
 * same event JSON.
 *
 * The real chat component, its draft card and its executor bridge all run; only
 * the transport is ours, so a test can deliver `function_implicitly_called`
 * exactly as the platform does and read back what the app sent.
 */

declare global {
  interface Window {
    __napster?: unknown
    __napsterSent?: unknown[]
    __napsterEmit?: (payload: unknown) => void
  }
}

export type NapsterSent = { type?: string; data?: Record<string, unknown> }

export async function fakeNapster(page: Page) {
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

/** Delivers one platform event to the live session. */
export async function emitNapster(page: Page, payload: unknown) {
  await page.evaluate((event) => window.__napsterEmit?.(event), payload)
}

/** Everything the app has sent on the socket so far. */
export async function napsterSent(page: Page): Promise<NapsterSent[]> {
  return (await page.evaluate(() => window.__napsterSent ?? [])) as NapsterSent[]
}

/** The `send_function_output` answer for one call, once the app has sent it. */
export async function answerFor(page: Page, callId: string): Promise<string | undefined> {
  const answer = (await napsterSent(page))
    .find((entry) => entry.type === 'send_function_output' && entry.data?.call_id === callId)
  return typeof answer?.data?.output === 'string' ? answer.data.output : undefined
}
