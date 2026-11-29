import { useEffect, useState } from 'react'
import { districtUrl } from './api'
import { requestDistrictJson } from './districtRequest'
import { DEFAULT_LOCALE, isLocale, isTranslated, readDeskLocale, writeDeskLocale, type Desk, type Locale } from './i18n'

const CACHE_KEY = 'munda.reviewed-packs'

const translatedLocales = (ids: unknown[]): Locale[] =>
  ids.filter((id): id is Locale => isLocale(id) && isTranslated(id))

export function reviewedLocale(locale: Locale, reviewed: ReadonlySet<Locale>): Locale {
  return reviewed.has(locale) ? locale : DEFAULT_LOCALE
}

export function readReviewedPacks(): ReadonlySet<Locale> {
  try {
    const cached: unknown = JSON.parse(localStorage.getItem(CACHE_KEY) ?? 'null')
    return new Set(Array.isArray(cached) ? translatedLocales(cached) : [])
  } catch {
    return new Set()
  }
}

/** Keep the last successful list available offline and check again on return. */
export function watchReviewedPacks(onChange: (reviewed: ReadonlySet<Locale>) => void): () => void {
  let request: AbortController | undefined
  function refresh() {
    if (!navigator.onLine) return
    request?.abort()
    const next = new AbortController()
    request = next
    void fetchReviewedPacks(next.signal).then((ids) => {
      if (next.signal.aborted) return
      try { localStorage.setItem(CACHE_KEY, JSON.stringify(ids)) } catch { /* Memory still holds the approvals. */ }
      onChange(new Set(ids))
    }).catch(() => {})
  }
  refresh()
  window.addEventListener('focus', refresh)
  window.addEventListener('online', refresh)
  return () => {
    request?.abort()
    window.removeEventListener('focus', refresh)
    window.removeEventListener('online', refresh)
  }
}

export function useReviewedDeskLocale(desk: Desk) {
  const [reviewed, setReviewed] = useState(readReviewedPacks)
  const [preferred, setPreferred] = useState(() => readDeskLocale(desk))
  useEffect(() => watchReviewedPacks(setReviewed), [])
  return {
    language: reviewedLocale(preferred, reviewed),
    reviewed,
    onLanguageChange(next: Locale) {
      setPreferred(next)
      writeDeskLocale(desk, next)
    },
  }
}

export interface PackReview {
  locale: string
  reviewedBy: string
  reviewedEmail: string
  reviewedAt: string | null
}

export interface LanguageReviewState {
  reviewed: PackReview[]
  canReview: boolean
  generatedAt: string
}

/**
 * The packs the district has reviewed.
 *
 * Public on purpose: the field and clinic language pickers are offered before
 * sign-in, and the answer — which chrome a district approved — identifies no
 * one. It carries locale ids only, never the reviewer's name.
 */
async function fetchReviewedPacks(signal: AbortSignal): Promise<Locale[]> {
  const response = await fetch(districtUrl('/api/languages/reviewed'), {
    headers: { accept: 'application/json' },
    cache: 'no-store',
    signal,
  })
  if (!response.ok) throw new Error('The reviewed language packs are unavailable.')
  const body = await response.json() as { reviewed?: unknown } | null
  if (!Array.isArray(body?.reviewed)) throw new Error('Invalid reviewed language packs response.')
  return translatedLocales(body.reviewed)
}

export function fetchLanguageReview(token: string, signal?: AbortSignal): Promise<LanguageReviewState> {
  return requestDistrictJson('/api/admin/languages', token, { signal })
}

export function reviewLanguagePack(token: string, locale: string, reviewed: boolean): Promise<{ reviewed: PackReview[] }> {
  return requestDistrictJson('/api/admin/languages', token, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ locale, reviewed }),
  })
}
