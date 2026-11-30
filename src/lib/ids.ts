/**
 * IDs for records created on the device.
 *
 * Every item that can be queued gets its id here, on the device, before it is
 * ever sent. The same id is reused on every retry, which is what lets the
 * district recognise a resend instead of storing a second copy.
 */
export function newItemId(prefix: string): string {
  const uuid = globalThis.crypto?.randomUUID?.()
  if (uuid) return `${prefix}-${uuid.replace(/-/g, '').slice(0, 20)}`

  // Older WebViews have no randomUUID; two random draws plus the clock is
  // enough to keep device-local ids from colliding.
  const random = () => Math.random().toString(36).slice(2, 10)
  return `${prefix}-${random()}${random()}${Date.now().toString(36)}`
}

/** One attempt at sending a batch. Recorded on the server with each receipt. */
export function newBatchId(): string {
  return newItemId('batch')
}
