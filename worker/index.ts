import { DISTRICT_WORKER_PREFIX } from '../src/lib/api'
import { createApp } from '../src/server/app'
import type { IdentityVerifier } from '../src/server/auth'
import { DISTRICT_CLINIC_CHAT_PATH, districtVideoPath } from '../src/server/napster'
import type { DistrictEnv } from '../src/server/store'
import { createNapsterProxy, type NapsterProxyEnv } from './napster-proxy'

export function createDistrictWorker(verify?: IdentityVerifier) {
  const napster = createNapsterProxy(verify)
  const callNapster = (path: string, method: string, token: string, env: DistrictEnv) =>
    Promise.resolve(napster.request(path, { method, headers: { authorization: `Bearer ${token}` } }, env))
  const app = createApp(verify, {
    video: (role, action, token, env) => callNapster(districtVideoPath(role), action === 'status' ? 'GET' : 'POST', token, env),
    clinicChat: (token, env) => callNapster(DISTRICT_CLINIC_CHAT_PATH, 'POST', token, env),
  })
  return {
    async fetch(request: Request, env: DistrictEnv & NapsterProxyEnv): Promise<Response> {
      const url = new URL(request.url)
      if (url.pathname.startsWith(`${DISTRICT_WORKER_PREFIX}/api/`)) {
        if (!env.DB) return Response.json({ error: 'District storage is unavailable' }, { status: 503 })
        url.pathname = url.pathname.slice(DISTRICT_WORKER_PREFIX.length)
        request = new Request(url, request)
      }
      const path = url.pathname
      if (path === '/health' || path === DISTRICT_CLINIC_CHAT_PATH ||
        path === districtVideoPath('worker') || path === districtVideoPath('clinic') || path === districtVideoPath('admin')) {
        return napster.fetch(request, env)
      }
      if (!path.startsWith('/api/')) {
        return env.ASSETS ? env.ASSETS.fetch(request) : new Response('Not found', { status: 404 })
      }
      if (path === '/api/health') {
        return Response.json({ ok: true, service: 'district-sync', storage: env.DB ? 'd1' : 'memory' },
          { headers: { 'cache-control': 'no-store' } })
      }
      return app.fetch(request, { ...env, ROSTER_READ_ONLY: !env.DB })
    },
  }
}

export default createDistrictWorker()
