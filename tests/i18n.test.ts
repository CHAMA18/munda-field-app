import { describe, expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { isTranslated, LOCALES, localeCoverage } from '../src/lib/i18n'

/**
 * The desk catalogues translate chrome only, and every pack must mirror
 * `en.json` key for key. This test is the guard against the silent regressions
 * the audit found: a pack that lost a key, a value left blank, an unregistered
 * import (every key silently falling back to English), and a "Back to English"
 * button that named the pack's own language instead — Venda said Tshivenḓa and
 * Tswana said Setswana.
 */

const directory = join(import.meta.dir, '..', 'src', 'lib', 'locales')

function readCatalogue(id: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(directory, `${id}.json`), 'utf8')) as Record<string, unknown>
}

/**
 * The word each pack uses for English in `languages.reset`, matched
 * case-insensitively. Wording may be revised in review; when it is, update the
 * word here so the check keeps testing the thing that matters — that the string
 * names English rather than the local language.
 */
const ENGLISH_WORD: Record<string, string> = {
  sn: 'chirungu',
  nd: 'ngisini',
  ny: 'chingerezi',
  ndc: 'chirungu',
  ts: 'xinghezi',
  st: 'senyesemane',
  tn: 'senyesemane',
  ve: 'luisimane',
  xh: 'ngesi',
  bem: 'ngeleshi',
  tum: 'chingelezi',
  zu: 'ngisini',
  af: 'engels',
  'pt-PT': 'inglês',
  sw: 'kiingereza',
  fr: 'anglais',
  toi: 'cingelesi',
  loz: 'sikuezi',
  bwg: 'chirungu',
  kck: 'chirungu',
  nmq: 'chirungu',
}

describe('language packs', () => {
  test('every catalogue has every English key, a value for each, and a reset that names English', () => {
    const englishKeys = Object.keys(readCatalogue('en'))
    const problems: string[] = []
    const files = readdirSync(directory).filter((file) => file.endsWith('.json')).map((file) => file.slice(0, -5))

    for (const file of files) {
      if (!LOCALES.some((locale) => locale.id === file)) {
        problems.push(`src/lib/locales/${file}.json is not a locale in LOCALES`)
      }
    }

    for (const locale of LOCALES) {
      const { id } = locale
      if (!files.includes(id)) {
        problems.push(`LOCALES lists ${id} but src/lib/locales/${id}.json is missing`)
        continue
      }
      const catalogue = readCatalogue(id)

      // A file that exists but was never imported is invisible to the app.
      if (!isTranslated(id)) problems.push(`${id} is not registered in the catalogues map in src/lib/i18n.ts`)
      else if (localeCoverage(id) !== englishKeys.length) {
        problems.push(`${id} registers ${localeCoverage(id)} of ${englishKeys.length} keys in src/lib/i18n.ts`)
      }

      for (const key of englishKeys) {
        if (!(key in catalogue)) problems.push(`${id}: missing "${key}"`)
        else if (typeof catalogue[key] !== 'string' || (catalogue[key] as string).trim() === '') {
          problems.push(`${id}: "${key}" is empty`)
        }
      }

      if (id === 'en') continue
      const reset = catalogue['languages.reset']
      const word = ENGLISH_WORD[id]
      if (!word) problems.push(`${id}: add the pack's word for English to ENGLISH_WORD in tests/i18n.test.ts`)
      else if (typeof reset !== 'string' || !reset.toLowerCase().includes(word)) {
        problems.push(`${id}: languages.reset ${JSON.stringify(reset)} does not name English (expected "${word}")`)
      }
    }

    expect(problems).toEqual([])
  })
})
