import { useEffect, useRef } from 'react'
import type { NapsterCompanionApiInstance } from '@touchcastllc/napster-companion-api'
import { AccessError } from '../lib/access'
import { requestDistrictJson } from '../lib/districtRequest'
import { currentIdToken } from '../lib/firebase'

// The SDK supports one widget per page. The dashboard and floating panel can
// both be open, so hold the slot until teardown (including cancelled startup).
let videoInUse = false

export function AssistantVideo({ endpoint, uid, onEnd }: {
  endpoint: string
  uid: string
  onEnd: (error?: string) => void
}) {
  const mount = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const container = mount.current
    if (!container) return
    const request = new AbortController()
    let instance: NapsterCompanionApiInstance | undefined
    let destroyed = false

    async function start(mountContainer: HTMLDivElement) {
      if (videoInUse) {
        onEnd('A video session is already open. Close it before starting another.')
        return
      }
      videoInUse = true
      try {
        const [{ NapsterCompanionApiSdk }] = await Promise.all([
          import('@touchcastllc/napster-companion-api'),
          import('@touchcastllc/napster-companion-api/styles'),
        ])
        if (request.signal.aborted) return
        const created = await NapsterCompanionApiSdk.init(async () => {
          const token = await currentIdToken(uid)
          request.signal.throwIfAborted()
          if (!token) throw new AccessError(401, 'Sign in again to use the assistant.')
          const session = await requestDistrictJson<{ token: string }>(
            `${endpoint}/video`, token, { method: 'POST', signal: request.signal },
          )
          return session.token
        }, {
          layout: { type: 'inline', mountContainer },
          style: { view: 'rectangle' },
          features: { screenShare: { enabled: false }, faceTracking: { enabled: false } },
          onError: (error) => {
            if (request.signal.aborted) return
            if (error instanceof AccessError) onEnd(error.message)
            else if (error.name === 'MediaError' || error.message === 'Failed to access user media') {
              onEnd('Check that a microphone is available and that your browser allows Munda to use it.')
            } else onEnd('Napster video could not connect. Try again.')
          },
          onDestroy: () => {
            destroyed = true
            if (!request.signal.aborted) onEnd()
          },
        })
        if (destroyed) return
        if (request.signal.aborted) created.destroy()
        else instance = created
      } catch {
        if (!request.signal.aborted) onEnd('Napster video could not start. Try again.')
      } finally {
        if (!instance) videoInUse = false
      }
    }

    // Strict Mode can tear down the initial mount before it starts the SDK.
    queueMicrotask(() => {
      if (!request.signal.aborted) void start(container)
    })
    return () => {
      request.abort()
      if (instance) {
        if (!destroyed) instance.destroy()
        videoInUse = false
      }
    }
  }, [endpoint, uid, onEnd])

  return <div className="assistant-video" ref={mount} aria-label="Napster video session" />
}
