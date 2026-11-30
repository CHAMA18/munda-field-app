import { del, get, set } from 'idb-keyval'

/**
 * The local vault.
 *
 * Everything the app stores about households, visits and referrals lives in one
 * IndexedDB record. That record is encrypted with AES-256-GCM under a key
 * derived from the field passcode (PBKDF2-SHA-256). The passcode is never
 * stored, and the salt is random per device, so a lost device yields ciphertext
 * and a salt — nothing that opens without the four digits.
 *
 * A four-digit passcode is a weak secret by design here: it is a demo gate, and
 * the derivation cost only slows guessing down. A real deployment pairs this
 * with a device keystore or a longer PIN.
 */

export const PBKDF2_ITERATIONS = 150_000
const ENVELOPE_VERSION = 1

export interface VaultEnvelope {
  v: typeof ENVELOPE_VERSION
  kdf: 'PBKDF2-SHA256'
  iterations: number
  /** Base64 salt; also kept in the vault meta record so the key can be derived. */
  salt: string
  /** Base64 AES-GCM nonce, fresh for every save. */
  iv: string
  /** Base64 ciphertext. */
  ct: string
}

interface VaultMeta {
  salt: string
  iterations: number
  createdAt: string
}

/* ---------------------------------------------------------------- */
/*  Encoding                                                         */
/* ---------------------------------------------------------------- */

function toBase64(bytes: Uint8Array): string {
  let binary = ''
  const chunk = 0x8000
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk))
  }
  return btoa(binary)
}

function fromBase64(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value)
  const bytes = new Uint8Array(new ArrayBuffer(binary.length))
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index)
  return bytes
}

function randomBytes(length: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(new ArrayBuffer(length))
  crypto.getRandomValues(bytes)
  return bytes
}

export function newSalt(): string {
  return toBase64(randomBytes(16))
}

/* ---------------------------------------------------------------- */
/*  Keys and envelopes                                               */
/* ---------------------------------------------------------------- */

export async function deriveKey(
  pin: string,
  salt: string,
  iterations = PBKDF2_ITERATIONS,
): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(pin),
    'PBKDF2',
    false,
    ['deriveKey'],
  )

  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt: fromBase64(salt), iterations },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  )
}

export async function encryptString(
  key: CryptoKey,
  plaintext: string,
  salt: string,
  iterations = PBKDF2_ITERATIONS,
): Promise<VaultEnvelope> {
  const iv = randomBytes(12)
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    new TextEncoder().encode(plaintext),
  )

  return {
    v: ENVELOPE_VERSION,
    kdf: 'PBKDF2-SHA256',
    iterations,
    salt,
    iv: toBase64(iv),
    ct: toBase64(new Uint8Array(ciphertext)),
  }
}

export async function decryptString(key: CryptoKey, envelope: VaultEnvelope): Promise<string> {
  const plaintext = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: fromBase64(envelope.iv) },
    key,
    fromBase64(envelope.ct),
  )
  return new TextDecoder().decode(plaintext)
}

export function parseEnvelope(raw: string | null | undefined): VaultEnvelope | null {
  if (!raw) return null
  try {
    const value = JSON.parse(raw) as Partial<VaultEnvelope>
    if (
      value?.v === ENVELOPE_VERSION &&
      value.kdf === 'PBKDF2-SHA256' &&
      typeof value.salt === 'string' &&
      typeof value.iv === 'string' &&
      typeof value.ct === 'string'
    ) {
      return value as VaultEnvelope
    }
  } catch {
    // Plain JSON from an older build: not an envelope.
  }
  return null
}

/* ---------------------------------------------------------------- */
/*  Device state                                                      */
/* ---------------------------------------------------------------- */

let key: CryptoKey | null = null
let activeName: string | null = null
let activeSalt: string | null = null
let activeIterations = PBKDF2_ITERATIONS

const metaKeyFor = (name: string) => `${name}--vault`
const readMeta = async (name: string): Promise<VaultMeta | null> => {
  const raw = await get(metaKeyFor(name))
  if (!raw) return null
  try {
    const parsed = JSON.parse(String(raw)) as Partial<VaultMeta>
    if (typeof parsed.salt === 'string' && typeof parsed.iterations === 'number') {
      return {
        salt: parsed.salt,
        iterations: parsed.iterations,
        createdAt: typeof parsed.createdAt === 'string' ? parsed.createdAt : '',
      }
    }
  } catch {
    return null
  }
  return null
}

/** Is there already a record on this device (encrypted or from an older build)? */
export async function vaultExists(name: string): Promise<boolean> {
  const raw = await get(name)
  return Boolean(raw)
}

export interface UnlockResult {
  /** Something is stored on the device. */
  hasData: boolean
  /** Stored in the clear by an older build; it is encrypted on the next save. */
  legacy: boolean
  /** The passcode opened the record (always true when there is no record). */
  verified: boolean
}

/**
 * Derives the device's key from the passcode and checks it against the stored
 * record. A wrong passcode cannot decrypt the record, so this is also the
 * passcode check.
 */
export async function unlockVault(name: string, pin: string): Promise<UnlockResult> {
  const existing = await readMeta(name)
  const meta: VaultMeta = existing ?? {
    salt: newSalt(),
    iterations: PBKDF2_ITERATIONS,
    createdAt: new Date().toISOString(),
  }
  if (!existing) await set(metaKeyFor(name), JSON.stringify(meta))

  key = await deriveKey(pin, meta.salt, meta.iterations)
  activeName = name
  activeSalt = meta.salt
  activeIterations = meta.iterations

  const raw = await get(name)
  if (!raw) return { hasData: false, legacy: false, verified: true }

  const envelope = parseEnvelope(String(raw))
  if (!envelope) return { hasData: true, legacy: true, verified: true }

  try {
    await decryptString(key, envelope)
    return { hasData: true, legacy: false, verified: true }
  } catch {
    return { hasData: true, legacy: false, verified: false }
  }
}

export interface RekeyResult {
  ok: boolean
  reason?: 'bad-pin' | 'unreadable'
}

/**
 * Re-encrypts the device's record under a new passcode. The current passcode is
 * required because it is the only thing that can open the existing ciphertext;
 * nothing is changed if it does not decrypt.
 */
export async function rekeyVault(
  name: string,
  currentPin: string,
  nextPin: string,
): Promise<RekeyResult> {
  const opened = await unlockVault(name, currentPin)
  if (!opened.verified) {
    lockVault()
    return { ok: false, reason: 'bad-pin' }
  }

  const raw = await get(name)
  let plaintext = ''
  if (raw) {
    const envelope = parseEnvelope(String(raw))
    if (!envelope) {
      plaintext = String(raw)
    } else {
      try {
        plaintext = await decryptString(key as CryptoKey, envelope)
      } catch {
        return { ok: false, reason: 'unreadable' }
      }
    }
  }

  const meta: VaultMeta = {
    salt: newSalt(),
    iterations: PBKDF2_ITERATIONS,
    createdAt: new Date().toISOString(),
  }
  const nextKey = await deriveKey(nextPin, meta.salt, meta.iterations)
  if (raw) {
    const envelope = await encryptString(nextKey, plaintext, meta.salt, meta.iterations)
    await set(name, JSON.stringify(envelope))
  }
  await set(metaKeyFor(name), JSON.stringify(meta))

  key = nextKey
  activeName = name
  activeSalt = meta.salt
  activeIterations = meta.iterations
  return { ok: true }
}

/** Drops the derived key from memory. The record stays encrypted on disk. */
export function lockVault(): void {
  key = null
  activeName = null
  activeSalt = null
}

export function isVaultUnlocked(): boolean {
  return Boolean(key)
}

/** Removes the encrypted record and its salt. Nothing can be recovered after this. */
export async function wipeVault(name: string): Promise<void> {
  lockVault()
  await del(name)
  await del(metaKeyFor(name))
}

/* ---------------------------------------------------------------- */
/*  zustand persist adapter                                          */
/* ---------------------------------------------------------------- */

/**
 * Storage for the state snapshot. Reads and writes go through the vault, so the
 * only plaintext copy of the day's records is in memory while the app is open.
 */
export function createVaultStorage() {
  return {
    getItem: async (name: string): Promise<string | null> => {
      if (!key) return null
      const raw = await get(name)
      if (!raw) return null

      const envelope = parseEnvelope(String(raw))
      // No envelope means an older build stored this in the clear. Hand it back
      // so the app can migrate it; the next save encrypts it.
      if (!envelope) return String(raw)

      return decryptString(key, envelope)
    },

    setItem: async (name: string, value: string): Promise<void> => {
      // Locked means nothing may be written: without the key the record would
      // have to go to disk in the clear.
      if (!key || !activeSalt) return
      const envelope = await encryptString(key, value, activeSalt, activeIterations)
      await set(name, JSON.stringify(envelope))
    },

    removeItem: async (name: string): Promise<void> => {
      await del(name)
    },
  }
}
