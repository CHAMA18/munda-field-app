import { AccessError } from './access'

export async function requestDistrictJson<T>(url: string, token: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers)
  headers.set('authorization', `Bearer ${token}`)
  let response: Response
  try {
    response = await fetch(url, { ...init, headers, cache: 'no-store' })
  } catch (error) {
    if (init?.signal?.aborted) throw error
    throw new AccessError(0, 'The district cannot be reached. Check your connection and try again.')
  }
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { error?: string } | null
    throw new AccessError(response.status, body?.error ?? 'The district could not complete this request.')
  }
  return response.json() as Promise<T>
}
