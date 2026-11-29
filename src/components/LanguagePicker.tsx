import { isLocale, LOCALES, t, type Locale } from '../lib/i18n'
import { reviewedLocale } from '../lib/packReview'
import './language-picker.css'

export function LanguagePicker({ language, reviewed, onChange, showLabel = false }: {
  language: Locale
  reviewed: ReadonlySet<Locale>
  onChange: (language: Locale) => void
  showLabel?: boolean
}) {
  const selection = reviewedLocale(language, reviewed)
  const label = t(selection, 'language.title')
  const picker = (
    <select
      className="language-picker"
      aria-label={showLabel ? undefined : label}
      lang={selection}
      value={selection}
      onChange={(event) => {
        const next = event.target.value
        if (isLocale(next) && reviewedLocale(next, reviewed) === next) onChange(next)
      }}
    >
      {LOCALES.filter(({ id }) => reviewedLocale(id, reviewed) === id).map(({ id, label, native }) => (
        <option key={id} lang={id} value={id}>
          {native === label ? label : `${native} · ${label}`}
        </option>
      ))}
    </select>
  )
  return showLabel ? <label className="language-picker-label" lang={selection}><span>{label}</span>{picker}</label> : picker
}
