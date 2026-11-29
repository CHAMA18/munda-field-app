import { DISTRICT_WORKER_PREFIX } from '../../src/lib/api'

const FUNCTION_PREFIX = '/.netlify/functions/api'

/**
 * The `/api/*` rewrite may arrive with the function's own URL instead of the
 * public one, so put `/api` back before the router sees it.
 */
function publicPath(request: Request): Request {
  const url = new URL(request.url)
  if (url.pathname === FUNCTION_PREFIX || url.pathname.startsWith(`${FUNCTION_PREFIX}/`)) {
    url.pathname = `/api${url.pathname.slice(FUNCTION_PREFIX.length)}`
    return new Request(url, request)
  }
  return request
}

const DISTRICT_NAPSTER_ORIGIN = 'https://munda-napster.chungu424.workers.dev'

/** The production web host forwards district traffic to the authoritative Worker. */
export function forwardDistrict(origin: string) {
  const district = URL.parse(origin)
  const unavailable = () => Response.json({ error: 'The district service is temporarily unavailable.' },
    { status: 503, headers: { 'cache-control': 'no-store' } })
  return async (request: Request): Promise<Response> => {
    if (!district || district.protocol !== 'https:' || district.username || district.password ||
      district.pathname !== '/' || district.search || district.hash) return unavailable()
    const { pathname, search } = new URL(publicPath(request).url)
    if (!pathname.startsWith('/api/')) return new Response('Not found', { status: 404 })
    const headers = new Headers()
    for (const key of ['authorization', 'content-type', 'accept', 'origin', 'x-firebase-appcheck', 'access-control-request-method', 'access-control-request-headers']) {
      const value = request.headers.get(key)
      if (value) headers.set(key, value)
    }
    try {
      const response = await fetch(new URL(`${DISTRICT_WORKER_PREFIX}${pathname}${search}`, district.origin), {
        method: request.method,
        headers,
        body: request.body ? await request.arrayBuffer() : undefined,
        redirect: 'error',
        cache: 'no-store',
        signal: AbortSignal.timeout(24_000),
      })
      if (response.status === 404 && (pathname.includes('/assistant/') ||
        !response.headers.get('content-type')?.includes('application/json'))) return unavailable()
      const outputHeaders = new Headers(response.headers)
      outputHeaders.delete('content-encoding')
      outputHeaders.delete('content-length')
      outputHeaders.set('cache-control', 'no-store')
      return new Response(response.body, { status: response.status, headers: outputHeaders })
    } catch {
      return unavailable()
    }
  }
}

export default forwardDistrict(process.env.MUNDA_DISTRICT_URL ?? DISTRICT_NAPSTER_ORIGIN)
