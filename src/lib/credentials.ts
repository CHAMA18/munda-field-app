export function readSignInFields(form: HTMLFormElement) {
  const data = new FormData(form)
  return {
    email: String(data.get('username') ?? '').trim(),
    password: String(data.get('password') ?? ''),
  }
}

export type SignInRole = 'worker' | 'clinic' | 'admin'

export interface DemoSignIn {
  email: string
  password: string
  /** Only the field worker has a demo device passcode. */
  passcode?: string
}

/**
 * One fetch per role per page: the field gate, the prefill and the demo
 * auto-sign-in all ask for the same account, so they share the answer.
 * The shared fetch carries no caller's signal — one caller unmounting (or
 * StrictMode's double effect) must not abort it out from under the others;
 * a caller that is already aborted is refused instead. A failure is evicted
 * immediately — the demo server may still be starting, and the next caller
 * must be able to retry.
 */
const demoSignInCache = new Map<SignInRole, Promise<DemoSignIn>>()

export function getDemoSignIn(role: SignInRole, signal: AbortSignal): Promise<DemoSignIn> {
  if (signal.aborted) return Promise.reject(new DOMException('Aborted', 'AbortError'))
  let pending = demoSignInCache.get(role)
  if (!pending) {
    pending = (async () => {
      const response = await fetch(`/api/demo/credentials?role=${role}`, { cache: 'no-store' })
      if (!response.ok) throw new Error('The local demo account could not be loaded.')
      return (await response.json()) as DemoSignIn
    })().catch((error) => {
      demoSignInCache.delete(role)
      throw error
    })
    demoSignInCache.set(role, pending)
  }
  return pending
}

/**
 * Remember this login in the browser's own credential store, so the next visit
 * can fill it with Use Credentials. Nothing is kept by the app: the credential
 * lives behind the browser's store (and its own lock), and this only writes
 * after a sign-in that Firebase already accepted. Best-effort — a browser that
 * refuses the store must never fail a sign-in that already worked.
 */
export async function storeSavedSignIn(email: string, password: string): Promise<void> {
  try {
    const CredentialCtor = (window as unknown as { PasswordCredential?: new (data: { id: string; password: string }) => Credential }).PasswordCredential
    if (!CredentialCtor || !navigator.credentials?.store || !email || !password) return
    await navigator.credentials.store(new CredentialCtor({ id: email, password }))
  } catch {
    // The store is an optional convenience, never part of the sign-in itself.
  }
}

export async function getSavedSignIn(signal: AbortSignal): Promise<{ email: string; password: string } | null> {
  if (!('PasswordCredential' in window) || !navigator.credentials?.get) return null
  const options: CredentialRequestOptions & { password: true } = { password: true, mediation: 'required', signal }
  const credential = await navigator.credentials.get(options) as (Credential & { password?: unknown }) | null
  if (credential?.type !== 'password' || !credential.id || typeof credential.password !== 'string' || !credential.password) return null
  return { email: credential.id, password: credential.password }
}
