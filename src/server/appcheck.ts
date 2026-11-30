import { createRemoteJWKSet, jwtVerify } from 'jose'
import nativeConfig from '../../google-services.json'

/**
 * App Check enforcement for the district API.
 *
 * The device sends a short-lived App Check token in `X-Firebase-AppCheck` on
 * sync and escalation calls. The token is a JWT signed by Google, so it can be
 * verified without a service account: signature against the public JWKS, then
 * issuer (`firebaseappcheck.googleapis.com/<project number>`) and audience
 * (`projects/<project number>`). Keys are cached for their maximum six hours.
 *
 * This is the JWKS path Firebase documents for backends that cannot run the
 * Admin SDK. It proves the token was minted for this project's app; it does not
 * consume the token, so replay protection (a once-only token) is not applied.
 * Identity is still required separately: a valid App Check token alone gets no
 * data. `APP_CHECK_REQUIRED` turns enforcement on for the Worker.
 */

const PROJECT_NUMBER = String(nativeConfig.project_info.project_number)
const ISSUER = `firebaseappcheck.googleapis.com/${PROJECT_NUMBER}`
const AUDIENCE = `projects/${PROJECT_NUMBER}`

const JWKS = createRemoteJWKSet(
  new URL('https://firebaseappcheck.googleapis.com/v1/jwks'),
  { cacheMaxAge: 6 * 60 * 60 * 1000 },
)

export interface AppCheckEnv {
  APP_CHECK_REQUIRED?: string
  /** Optional comma-separated app ids; when set, `sub` must be one of them. */
  APP_CHECK_APP_IDS?: string
}

export function appCheckRequired(env: AppCheckEnv): boolean {
  const value = (env.APP_CHECK_REQUIRED ?? '').trim().toLowerCase()
  return value === '1' || value === 'true' || value === 'yes'
}

export async function verifyAppCheckToken(
  token: string,
  env: AppCheckEnv,
): Promise<boolean> {
  if (!token) return false

  try {
    const { payload } = await jwtVerify(token, JWKS, {
      algorithms: ['RS256'],
      typ: 'JWT',
      issuer: ISSUER,
      audience: AUDIENCE,
      clockTolerance: 60,
    })

    const allowed = (env.APP_CHECK_APP_IDS ?? '')
      .split(',')
      .map((id) => id.trim())
      .filter(Boolean)
    if (allowed.length > 0 && !allowed.includes(String(payload.sub ?? ''))) return false

    return true
  } catch {
    return false
  }
}
