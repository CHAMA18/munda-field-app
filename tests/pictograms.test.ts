import { describe, expect, test } from 'bun:test'
import { PACKS } from '../src/data/protocol'
import { pictogramFor, pictogramForRule } from '../src/lib/pictograms'
import { speak, speechAvailable, stopSpeaking } from '../src/lib/speak'
import type { GuidanceItem } from '../src/types'

/**
 * Low-literacy guidance only works if the map keeps up with the pack: a new
 * danger sign in a signed pack must arrive with its picture, not as a bare
 * sentence. These tests walk the real packs so a missing mapping fails here.
 */

describe('pictograms for danger signs', () => {
  test('every danger option in the shipped packs has a picture', () => {
    const missing: string[] = []
    for (const pack of PACKS) {
      for (const sections of Object.values(pack.sections)) {
        for (const section of sections) {
          for (const field of section.fields) {
            if (field.type === 'toggle' && !pictogramFor(field.id)) {
              missing.push(field.id)
            }
            for (const option of field.options ?? []) {
              if (option.tone === 'danger' && !pictogramFor(option.value)) {
                missing.push(option.value)
              }
            }
          }
        }
      }
    }
    expect(missing).toEqual([])
  })

  test('known identifiers resolve to known pictures', () => {
    expect(pictogramFor('fastBreathing')).toBe('lungs')
    expect(pictogramFor('convulsion')).toBe('fit')
    expect(pictogramFor('bloodInStool')).toBe('drop')
    expect(pictogramFor('fever')).toBe('thermo')
    expect(pictogramFor('nope')).toBeUndefined()
  })

  test('guidance cards resolve topics from the rule id', () => {
    expect(pictogramForRule('anc-convulsion', 'emergency')).toBe('fit')
    expect(pictogramForRule('nb-not-feeding', 'referral')).toBe('cup')
    expect(pictogramForRule('ch-fast-breathing', 'referral')).toBe('lungs')
    expect(pictogramForRule('anc-routine', 'routine')).toBeUndefined()
  })

  test('emergency guidance always has a picture, even an unmatched one', () => {
    const tone = 'emergency' as GuidanceItem['tone']
    expect(pictogramForRule('something-new', tone)).toBe('warning')
  })
})

describe('reading guidance aloud', () => {
  test('without a browser voice, speaking is a harmless no-op', () => {
    expect(speechAvailable()).toBe(false)
    expect(() => stopSpeaking()).not.toThrow()
    let done = false
    speak('Never mind.', 'en', () => {
      done = true
    })
    expect(done).toBe(true)
  })
})
