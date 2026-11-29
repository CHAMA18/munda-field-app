import en from './locales/en.json'
import af from './locales/af.json'
import bem from './locales/bem.json'
import bwg from './locales/bwg.json'
import fr from './locales/fr.json'
import kck from './locales/kck.json'
import loz from './locales/loz.json'
import nd from './locales/nd.json'
import ndc from './locales/ndc.json'
import nmq from './locales/nmq.json'
import ny from './locales/ny.json'
import ptPT from './locales/pt-PT.json'
import sn from './locales/sn.json'
import st from './locales/st.json'
import sw from './locales/sw.json'
import tn from './locales/tn.json'
import toi from './locales/toi.json'
import ts from './locales/ts.json'
import tum from './locales/tum.json'
import ve from './locales/ve.json'
import xh from './locales/xh.json'
import zu from './locales/zu.json'

/** The interface catalogue excludes protocol text, danger signs and care instructions. */
export const LOCALES = [
  { id: 'en', label: 'English', native: 'English' },
  { id: 'sn', label: 'Shona', native: 'ChiShona' },
  { id: 'nd', label: 'Zimbabwean Ndebele', native: 'isiNdebele' },
  { id: 'ny', label: 'Chewa', native: 'Chichewa' },
  { id: 'ndc', label: 'Ndau', native: 'ChiNdau' },
  { id: 'ts', label: 'Shangani / Tsonga', native: 'itsonga' },
  { id: 'st', label: 'Sotho', native: 'Sesotho' },
  { id: 'tn', label: 'Tswana', native: 'Setswana' },
  { id: 've', label: 'Venda', native: 'Tshivenḓa' },
  { id: 'xh', label: 'Xhosa', native: 'isiXhosa' },
  { id: 'bem', label: 'Bemba', native: 'Icibemba' },
  { id: 'tum', label: 'Tumbuka', native: 'ChiTumbuka' },
  { id: 'zu', label: 'Zulu', native: 'isiZulu' },
  { id: 'af', label: 'Afrikaans', native: 'Afrikaans' },
  { id: 'pt-PT', label: 'Portuguese', native: 'Português' },
  { id: 'sw', label: 'Swahili', native: 'Kiswahili' },
  { id: 'fr', label: 'French', native: 'Français' },
  { id: 'toi', label: 'Tonga', native: 'ChiTonga' },
  { id: 'loz', label: 'Lozi', native: 'Silozi' },
  { id: 'bwg', label: 'Chibarwe', native: 'Chibarwe' },
  { id: 'kck', label: 'Kalanga', native: 'Ikalanga' },
  { id: 'nmq', label: 'Nambya', native: 'ChiNambya' },
] as const

export type Locale = (typeof LOCALES)[number]['id']
export type MessageKey = keyof typeof en
export const DEFAULT_LOCALE: Locale = 'en'
export const MESSAGE_COUNT = Object.keys(en).length

const catalogues: Partial<Record<Locale, Record<MessageKey, string>>> = {
  en, af, bem, bwg, fr, kck, loz, nd, ndc, nmq, ny, 'pt-PT': ptPT, sn, st, sw, tn, toi, ts, tum, ve, xh, zu,
}

export const isLocale = (value: unknown): value is Locale =>
  LOCALES.some((locale) => locale.id === value)

export const localeLabel = (locale: Locale): string =>
  LOCALES.find((entry) => entry.id === locale)?.label ?? 'English'

export const isTranslated = (locale: Locale): boolean => Boolean(catalogues[locale])

export function localeCoverage(locale: Locale): number {
  const catalogue = catalogues[locale]
  return catalogue ? Object.keys(catalogue).length : 0
}

export function t(locale: Locale, key: MessageKey): string {
  return catalogues[locale]?.[key] ?? en[key]
}

export type Desk = 'admin' | 'clinic'

export function readDeskLocale(desk: Desk): Locale {
  try {
    const saved = localStorage.getItem(`munda.${desk}.language`)
    return isLocale(saved) && isTranslated(saved) ? saved : DEFAULT_LOCALE
  } catch {
    return DEFAULT_LOCALE
  }
}

export function writeDeskLocale(desk: Desk, locale: Locale): void {
  try {
    localStorage.setItem(`munda.${desk}.language`, locale)
  } catch {
    // The selection still applies until reload when storage is unavailable.
  }
}
