import { createRemoteJWKSet, jwtVerify } from 'jose'
import nativeConfig from '../../google-services.json'

/**
 * Firebase ID-token verification for the district API.
 *
 * The token is checked against Google's public keys for the project named in
 * `google-services.json` — issuer and audience included — so a token minted for
 * another Firebase project, or an expired one, is refused. Nothing here trusts a
 * worker or clinic id from the request body.
 */
export const FIREBASE_PROJECT_ID = nativeConfig.project_info.project_id

export interface Identity {
  uid: string
  email: string
  /**
   * Firebase's `email_verified` claim. Optional so tests can build an identity
   * without it; only an explicit `false` is treated as unverified.
   */
  emailVerified?: boolean
  /** When the session last signed in, for the roster's revocation cutoff. */
  authTime?: number
}

export type IdentityVerifier = (token: string) => Promise<Identity | null>

/** True unless the token says the address was never confirmed. */
export const hasVerifiedEmail = (identity: Identity): boolean => identity.emailVerified !== false

/** One place to turn verified claims into an identity, shared with tests. */
export function identityFromClaims(payload: Record<string, unknown>): Identity | null {
  const email = typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : ''
  const sub = typeof payload.sub === 'string' ? payload.sub : ''
  if (!sub || !email) return null
  return {
    uid: sub,
    email,
    emailVerified: payload.email_verified === true,
    authTime: typeof payload.auth_time === 'number' ? payload.auth_time : undefined,
  }
}

const JWKS = createRemoteJWKSet(
  new URL('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com'),
)

export const verifyFirebaseToken: IdentityVerifier = async (token) => {
  if (!token) return null
  try {
    const { payload } = await jwtVerify(token, JWKS, {
      issuer: `https://securetoken.google.com/${FIREBASE_PROJECT_ID}`,
      audience: FIREBASE_PROJECT_ID,
      algorithms: ['RS256'],
    })
    return identityFromClaims(payload as Record<string, unknown>)
  } catch {
    return null
  }
}
