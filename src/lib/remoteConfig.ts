import { firebaseApp } from './firebase'

/**
 * The protocol version the district wants on devices, published in Firebase
 * Remote Config.
 *
 * The parameter is `protocol_pack_version` and its value is a pack version this
 * Worker ships (`v1`, `v2`, ...). A device asks the Worker for exactly that pack;
 * if the value is missing or names a pack the Worker does not have, the Worker
 * serves its latest, so a bad config cannot leave a worker without guidance.
 *
 * Remote Config is best-effort offline: the SDK's own cache is used and a
 * failed fetch returns null, which means "whatever the Worker calls latest".
 */

export const PROTOCOL_VERSION_PARAM = 'protocol_pack_version'

/** A slow Remote Config fetch must not hold up the morning list on a device. */
const FETCH_TIMEOUT_MS = 4000

export async function remoteProtocolVersion(): Promise<string | null> {
  if (__MUNDA_DEMO_AUTH__) return null
  const version = await Promise.race([
    fetchProtocolVersion(),
    new Promise<null>((resolve) => setTimeout(() => resolve(null), FETCH_TIMEOUT_MS)),
  ])
  return version
}

async function fetchProtocolVersion(): Promise<string | null> {
  try {
    const [{ getRemoteConfig, fetchAndActivate, getString }, app] = await Promise.all([
      import('firebase/remote-config'),
      firebaseApp(),
    ])

    const config = getRemoteConfig(app)
    // In development a published change should show up on the next sync.
    config.settings.minimumFetchIntervalMillis = import.meta.env.DEV ? 0 : 5 * 60 * 1000

    await fetchAndActivate(config)
    const version = getString(config, PROTOCOL_VERSION_PARAM).trim()
    return version || null
  } catch {
    return null
  }
}
