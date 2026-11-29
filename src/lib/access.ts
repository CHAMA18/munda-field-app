import { useEffect, useState } from 'react'
import { districtUrl, OfflineError } from './api'
import { currentIdToken, type SignedInUser } from './firebase'

export type DistrictSession = { uid: string; email: string } & (
  | { role: 'worker'; workerId: string; clinicId: string }
  | { role: 'clinic'; clinicId: string }
  | { role: 'admin'; clinicIds: string[] }
)

export type WorkerAccess = Extract<DistrictSession, { role: 'worker' }>

export function sameWorker(a: WorkerAccess, b: WorkerAccess): boolean {
  return a.uid === b.uid && a.clinicId === b.clinicId && a.workerId === b.workerId
}

export class AccessError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
  }
}

export async function requireDistrictRole<R extends DistrictSession['role']>(
  role: R,
  signal?: AbortSignal,
): Promise<Extract<DistrictSession, { role: R }>> {
  let token: string | null
  let response: Response
  try {
    token = await currentIdToken()
    if (!token) throw new AccessError(401, 'Sign in again to check district access.')
    response = await fetch(districtUrl('/api/session'), {
      headers: { authorization: `Bearer ${token}` },
      signal,
      cache: 'no-store',
    })
  } catch (error) {
    if (error instanceof AccessError) throw error
    throw new OfflineError('The district cannot be reached.')
  }
  if (response.status >= 500) throw new OfflineError('The district is unavailable.')
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { error?: string } | null
    throw new AccessError(response.status, body?.error ?? 'District access could not be confirmed.')
  }
  const session = (await response.json()) as DistrictSession
  if (session.role !== role) {
    const labels = { worker: 'field worker', clinic: 'clinic staff', admin: 'district administrator' }
    throw new AccessError(403, `This workspace requires a ${labels[role]} account.`)
  }
  return session as Extract<DistrictSession, { role: R }>
}

type RoleCheck<R extends DistrictSession['role']> =
  | { status: 'checking' }
  | { status: 'allowed'; session: Extract<DistrictSession, { role: R }> }
  | { status: 'offline' | 'denied'; message: string }

export function useDistrictRole<R extends DistrictSession['role']>(
  role: R,
  user: SignedInUser | null | undefined,
  online = true,
): RoleCheck<R> {
  const [checked, setChecked] = useState<{ user: SignedInUser; online: boolean; result: RoleCheck<R> }>()
  useEffect(() => {
    if (!user?.emailVerified) return
    const request = new AbortController()
    const finish = (result: RoleCheck<R>) => {
      if (!request.signal.aborted) setChecked({ user, online, result })
    }
    if (!online) {
      finish({ status: 'offline', message: 'Connect to the district to confirm access.' })
    } else {
      void requireDistrictRole(role, request.signal).then((session) => {
        if (session.uid !== user.uid || session.email !== user.email.trim().toLowerCase()) {
          finish({ status: 'denied', message: 'Sign in again to confirm district access.' })
        } else {
          finish({ status: 'allowed', session })
        }
      }).catch((error: unknown) => finish({
        status: error instanceof OfflineError ? 'offline' : 'denied',
        message: error instanceof Error ? error.message : 'District access could not be confirmed.',
      }))
    }
    return () => request.abort()
  }, [role, user, online])
  return checked?.user === user && checked?.online === online ? checked.result : { status: 'checking' }
}
