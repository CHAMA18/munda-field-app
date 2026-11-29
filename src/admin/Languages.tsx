import { useEffect, useState } from 'react'
import { currentIdToken } from '../lib/firebase'
import { AccessError } from '../lib/access'
import { DEFAULT_LOCALE, LOCALES, MESSAGE_COUNT, localeCoverage, t, type Locale } from '../lib/i18n'
import { fetchLanguageReview, reviewLanguagePack, type LanguageReviewState } from '../lib/packReview'

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })

export function Languages({
  language,
  onChange,
  uid,
  onDenied,
}: {
  language: Locale
  onChange: (language: Locale) => void
  uid: string
  onDenied: (message: string) => void
}) {
  const [state, setState] = useState<LanguageReviewState | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState<string | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    void (async () => {
      try {
        const token = await currentIdToken(uid)
        if (!token) throw new AccessError(401, 'Sign in again to review language packs.')
        const next = await fetchLanguageReview(token, controller.signal)
        if (!controller.signal.aborted) setState(next)
      } catch (cause) {
        if (controller.signal.aborted) return
        const message = cause instanceof Error ? cause.message : 'Language review could not be loaded.'
        if (cause instanceof AccessError && (cause.status === 401 || cause.status === 403)) onDenied(message)
        else setError(message)
      }
    })()
    return () => controller.abort()
  }, [uid, onDenied])

  async function toggle(locale: Locale, reviewed: boolean) {
    if (busy) return
    setBusy(locale)
    setError('')
    setNotice('')
    try {
      const token = await currentIdToken(uid)
      if (!token) throw new AccessError(401, 'Sign in again to review language packs.')
      const next = await reviewLanguagePack(token, locale, reviewed)
      setState((current) => (current ? { ...current, reviewed: next.reviewed } : current))
      const label = LOCALES.find((pack) => pack.id === locale)?.label ?? locale
      setNotice(reviewed
        ? `${label} is reviewed and now offered in the field app.`
        : `${label} is back to draft and no longer offered in the field app.`)
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : 'The review could not be saved.'
      if (cause instanceof AccessError && (cause.status === 401 || cause.status === 403)) onDenied(message)
      else setError(message)
    } finally {
      setBusy(null)
    }
  }

  const reviews = new Map((state?.reviewed ?? []).map((review) => [review.locale, review]))

  return (
    <div className="admin-languages" lang={language}>
      <header className="admin-page-head">
        <h1>{t(language, 'nav.languages')}</h1>
        <p>{t(language, 'languages.lede')}</p>
      </header>

      {language !== DEFAULT_LOCALE && (
        <p className="lang-banner" role="status">
          {t(language, 'language.draft')}
        </p>
      )}

      {error && <div className="admin-alert" role="alert">{error}</div>}
      {notice && <div className="admin-feedback" role="status">{notice}</div>}
      {state && !state.canReview && (
        <div className="admin-feedback">
          This deployment reads its reviewed packs from configuration, so marks cannot be changed here.
        </div>
      )}

      <div className="lang-grid">
        {LOCALES.map((pack) => {
          const coverage = localeCoverage(pack.id)
          const translated = coverage > 0
          const active = language === pack.id
          const review = reviews.get(pack.id)
          return (
            <section
              key={pack.id}
              className={`admin-section lang-card${active ? ' lang-card--on' : ''}`}
              aria-label={`${pack.native} (${pack.label})`}
            >
              <div className="lang-card-head">
                <div>
                  <h2 lang={pack.id}>{pack.native}</h2>
                  {pack.native !== pack.label && <p lang="en">{pack.label}</p>}
                </div>
                <span
                  className={`lang-chip${active ? ' lang-chip--on' : translated ? ' lang-chip--draft' : ''}`}
                >
                  {active
                    ? t(language, 'language.active')
                    : pack.id === DEFAULT_LOCALE
                      ? t(language, 'language.ready')
                      : translated
                        ? t(language, 'language.draftShort')
                        : t(language, 'language.untranslated')}
                </span>
              </div>

              <p className="lang-meta">
                {coverage}/{MESSAGE_COUNT} {t(language, 'languages.coverage')}
              </p>

              {pack.id !== DEFAULT_LOCALE && translated && (
                <div className="lang-review" lang="en">
                  <p>
                    {review
                      ? <>Reviewed by {review.reviewedBy}{review.reviewedAt ? ` · ${dateFormat.format(new Date(review.reviewedAt))}` : ' · configured'}</>
                      : 'Not reviewed — hidden in the field app'}
                  </p>
                  {state?.canReview && (
                    <button
                      type="button"
                      className="admin-button admin-button--outline"
                      disabled={busy !== null}
                      onClick={() => void toggle(pack.id, !review)}
                    >
                      {busy === pack.id ? 'Saving…' : review ? 'Withdraw review' : 'Mark reviewed'}
                    </button>
                  )}
                </div>
              )}

              <button
                type="button"
                className="admin-button admin-button--outline"
                disabled={!translated || active}
                onClick={() => onChange(pack.id)}
              >
                {active ? t(language, 'language.active') : t(language, 'languages.use')}
              </button>
            </section>
          )
        })}
      </div>

      {language !== DEFAULT_LOCALE && (
        <button
          type="button"
          className="admin-button admin-button--outline lang-reset"
          onClick={() => onChange(DEFAULT_LOCALE)}
        >
          {t(language, 'languages.reset')}
        </button>
      )}
    </div>
  )
}
