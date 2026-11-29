import { describe, expect, test } from 'bun:test'
import {
  decryptString,
  deriveKey,
  encryptString,
  newSalt,
  parseEnvelope,
  PBKDF2_ITERATIONS,
} from '../src/lib/vault'

const FAST = 1_000
const SECRET = JSON.stringify({
  worker: 'Tendai Moyo',
  household: 'Baby of Grace Sibanda',
  answers: { feeding: 'not-at-all' },
})

describe('vault cryptography', () => {
  test('the passcode key round-trips the record', async () => {
    const salt = newSalt()
    const key = await deriveKey('2011', salt, FAST)
    const envelope = await encryptString(key, SECRET, salt, FAST)
    const opened = await decryptString(await deriveKey('2011', salt, FAST), envelope)
    expect(opened).toBe(SECRET)
  })

  test('a different passcode cannot open the record', async () => {
    const salt = newSalt()
    const envelope = await encryptString(await deriveKey('2011', salt, FAST), SECRET, salt, FAST)
    const wrong = await deriveKey('9999', salt, FAST)

    let failed = false
    try {
      await decryptString(wrong, envelope)
    } catch {
      failed = true
    }
    expect(failed).toBe(true)
  })

  test('what sits on the phone does not contain the record or the passcode', async () => {
    const salt = newSalt()
    const envelope = await encryptString(await deriveKey('2011', salt, FAST), SECRET, salt, FAST)
    const stored = JSON.stringify(envelope)

    expect(stored).not.toContain('Tendai')
    expect(stored).not.toContain('Sibanda')
    expect(stored).not.toContain('not-at-all')
    expect(stored).not.toContain('2011')
  })

  test('every save uses a fresh IV, and both still open', async () => {
    const salt = newSalt()
    const key = await deriveKey('2011', salt, FAST)
    const first = await encryptString(key, SECRET, salt, FAST)
    const second = await encryptString(key, SECRET, salt, FAST)

    expect(first.iv).not.toBe(second.iv)
    expect(first.ct).not.toBe(second.ct)
    expect(await decryptString(key, first)).toBe(SECRET)
    expect(await decryptString(key, second)).toBe(SECRET)
  })

  test('tampered ciphertext fails authentication instead of opening', async () => {
    const salt = newSalt()
    const key = await deriveKey('2011', salt, FAST)
    const envelope = await encryptString(key, SECRET, salt, FAST)
    const bytes = envelope.ct
    const flipped = (bytes[0] === 'A' ? 'B' : 'A') + bytes.slice(1)

    let failed = false
    try {
      await decryptString(key, { ...envelope, ct: flipped })
    } catch {
      failed = true
    }
    expect(failed).toBe(true)
  })

  test('the envelope is versioned and names its derivation', async () => {
    const salt = newSalt()
    const envelope = await encryptString(await deriveKey('2011', salt, FAST), SECRET, salt, FAST)
    expect(envelope.v).toBe(1)
    expect(envelope.kdf).toBe('PBKDF2-SHA256')
    expect(envelope.iterations).toBeGreaterThanOrEqual(FAST)
    expect(envelope.salt).toBe(salt)
  })

  test('plain JSON from an older build is not mistaken for an envelope', () => {
    expect(parseEnvelope('{"state":{"visits":[]}}')).toBeNull()
    expect(parseEnvelope(null)).toBeNull()
    expect(parseEnvelope('not json')).toBeNull()
  })

  test('two phones get different salts', () => {
    expect(newSalt()).not.toBe(newSalt())
  })

  test('the shipped derivation cost is high enough to slow guessing', () => {
    expect(PBKDF2_ITERATIONS).toBeGreaterThanOrEqual(150_000)
  })
})
