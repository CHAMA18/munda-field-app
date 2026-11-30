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

export async function getDemoSignIn(role: SignInRole, signal: AbortSignal): Promise<DemoSignIn> {
  const response = await fetch(`/api/demo/credentials?role=${role}`, { cache: 'no-store', signal })
  if (!response.ok) throw new Error('The local demo account could not be loaded.')
  return response.json() as Promise<DemoSignIn>
}

export async function getSavedSignIn(signal: AbortSignal): Promise<{ email: string; password: string } | null> {
  if (!('PasswordCredential' in window) || !navigator.credentials?.get) return null
  const options: CredentialRequestOptions & { password: true } = { password: true, mediation: 'required', signal }
  const credential = await navigator.credentials.get(options) as (Credential & { password?: unknown }) | null
  if (credential?.type !== 'password' || !credential.id || typeof credential.password !== 'string' || !credential.password) return null
  return { email: credential.id, password: credential.password }
}
