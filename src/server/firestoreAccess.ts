import { importPKCS8, SignJWT } from 'jose'
import { FirestoreError } from './firestore'

const OAUTH_URL = 'https://oauth2.googleapis.com/token'

let cached: { credential: string; token: string; expiresAt: number } | undefined
let pending: { credential: string; exchange: Promise<string> } | undefined

async function exchange(credential: string): Promise<string> {
  const { client_email: email, private_key: key } = JSON.parse(credential) as {
    client_email?: string
    private_key?: string
  }
  if (!email || !key) throw new Error('Missing service account details')
  const assertion = await new SignJWT({ scope: 'https://www.googleapis.com/auth/datastore' })
    .setProtectedHeader({ alg: 'RS256' })
    .setIssuer(email)
    .setAudience(OAUTH_URL)
    .setIssuedAt()
    .setExpirationTime('1h')
    .sign(await importPKCS8(key, 'RS256'))
  const response = await fetch(OAUTH_URL, {
    method: 'POST',
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }),
  })
  if (!response.ok) throw new Error('OAuth exchange refused')
  const { access_token: token, expires_in: lifetime } = await response.json() as {
    access_token?: string
    expires_in?: number
  }
  if (!token || !lifetime || !Number.isFinite(lifetime) || lifetime <= 0) {
    throw new Error('Invalid OAuth response')
  }
  cached = { credential, token, expiresAt: Date.now() + lifetime * 1000 }
  return token
}

/** Firestore is private to the district backend when its storage mode is enabled. */
export async function firestoreAccessToken(credential: string | undefined): Promise<string> {
  if (!credential) throw new FirestoreError(503, 'Firestore service credentials are missing')
  if (cached?.credential === credential && cached.expiresAt > Date.now() + 60_000) return cached.token
  const request = pending?.credential === credential ? pending.exchange : exchange(credential)
  pending = { credential, exchange: request }
  try {
    return await request
  } catch {
    throw new FirestoreError(503, 'Firestore authentication is unavailable')
  } finally {
    if (pending?.exchange === request) pending = undefined
  }
}
