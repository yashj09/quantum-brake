import { I_BYTES, LEAVES, M, SEED_BYTES, TREE_NODES, type LmsState } from '@quantum-brake/lms'

import { assertPasskey, createPasskey } from './passkey.ts'

type Sealed = { iv: string; ciphertext: string }
type PasskeyWrap = {
  kdf: 'HKDF-SHA-256'; rpId: string; credentialId: string; salt: string; wrappedKey: Sealed
}
export type VaultEnvelope = {
  version: 1
  payload: Sealed
  unlock: {
    password: { kdf: 'PBKDF2-SHA-256'; iterations: 600000; salt: string; wrappedKey: Sealed }
    passkey?: PasskeyWrap
  }
}

const iterations = 600000
const treeBytes = TREE_NODES * M
const payloadBytes = 4 + SEED_BYTES + I_BYTES + treeBytes
const encoder = new TextEncoder()
const payloadContext = encoder.encode('quantum-brake/vault/v1')
const passwordContext = encoder.encode('quantum-brake/password-wrap/v1')
const passkeyContext = encoder.encode('quantum-brake/passkey-wrap/v1')
const random = (size: number) => crypto.getRandomValues(new Uint8Array(size))
function base64(data: Uint8Array) {
  let binary = ''
  for (let offset = 0; offset < data.length; offset += 8192) {
    binary += String.fromCharCode(...data.subarray(offset, offset + 8192))
  }
  return btoa(binary)
}
const bytes = (data: string) => Uint8Array.from(atob(data), (character) => character.charCodeAt(0))

async function passwordKey(password: string, salt: Uint8Array<ArrayBuffer>) {
  const input = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveKey'])
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' }, input, { name: 'AES-GCM', length: 256 },
    false, ['encrypt', 'decrypt'],
  )
}

async function seal(key: CryptoKey, data: Uint8Array<ArrayBuffer>, context: Uint8Array<ArrayBuffer>): Promise<Sealed> {
  const iv = random(12)
  const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: context }, key, data)
  return { iv: base64(iv), ciphertext: base64(new Uint8Array(encrypted)) }
}

function unseal(key: CryptoKey, sealed: Sealed, context: Uint8Array<ArrayBuffer>) {
  return crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: bytes(sealed.iv), additionalData: context }, key, bytes(sealed.ciphertext),
  )
}

export function clearState(state: LmsState) {
  state.seed.fill(0)
}

export async function encryptState(state: LmsState, key: CryptoKey) {
  const data = new Uint8Array(payloadBytes)
  new DataView(data.buffer).setUint32(0, state.nextLeaf)
  data.set(state.seed, 4)
  data.set(state.I, 4 + SEED_BYTES)
  data.set(state.tree, 4 + SEED_BYTES + I_BYTES)
  try {
    return await seal(key, data, payloadContext)
  } finally {
    data.fill(0)
  }
}

export async function decryptState(payload: Sealed, key: CryptoKey): Promise<LmsState> {
  const raw = await unseal(key, payload, payloadContext)
  const data = new Uint8Array(raw)
  try {
    if (raw.byteLength !== payloadBytes) throw new Error('Invalid vault contents')
    const nextLeaf = new DataView(raw).getUint32(0)
    if (nextLeaf > LEAVES) throw new Error('Invalid approval counter')
    return {
      nextLeaf, seed: data.slice(4, 4 + SEED_BYTES), I: data.slice(4 + SEED_BYTES, 4 + SEED_BYTES + I_BYTES),
      tree: data.slice(4 + SEED_BYTES + I_BYTES),
    }
  } finally {
    data.fill(0)
  }
}

const importDataKey = (raw: ArrayBuffer | Uint8Array<ArrayBuffer>) =>
  crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt'])

export async function encryptVault(state: LmsState, password: string) {
  const raw = random(32)
  try {
    const salt = random(16)
    const kek = await passwordKey(password, salt)
    const dataKey = await importDataKey(raw)
    const envelope: VaultEnvelope = {
      version: 1,
      payload: await encryptState(state, dataKey),
      unlock: { password: {
        kdf: 'PBKDF2-SHA-256', iterations, salt: base64(salt), wrappedKey: await seal(kek, raw, passwordContext),
      } },
    }
    return { envelope, dataKey }
  } finally {
    raw.fill(0)
  }
}

export function parseBackup(json: string): VaultEnvelope {
  if (json.length > 100_000) throw new Error('Invalid backup size')
  const vault = JSON.parse(json) as VaultEnvelope
  const wrap = vault?.unlock?.password
  const validSeal = (value: Sealed | undefined, length: number) =>
    value && typeof value.iv === 'string' && bytes(value.iv).length === 12
    && typeof value.ciphertext === 'string' && bytes(value.ciphertext).length === length + 16
  if (vault?.version !== 1 || wrap?.kdf !== 'PBKDF2-SHA-256' || wrap.iterations !== iterations
    || typeof wrap.salt !== 'string' || bytes(wrap.salt).length !== 16
    || !validSeal(wrap.wrappedKey, 32) || !validSeal(vault.payload, payloadBytes)) {
    throw new Error('This is not a supported vault backup')
  }
  const passkey = vault.unlock.passkey
  if (passkey !== undefined && (passkey?.kdf !== 'HKDF-SHA-256'
    || typeof passkey.rpId !== 'string' || !/^[a-z\d][a-z\d.-]{0,252}$/i.test(passkey.rpId)
    || typeof passkey.credentialId !== 'string' || !bytes(passkey.credentialId).length || bytes(passkey.credentialId).length > 1023
    || typeof passkey.salt !== 'string' || bytes(passkey.salt).length !== 32 || !validSeal(passkey.wrappedKey, 32))) {
    throw new Error('This backup has an invalid passkey wrap')
  }
  return vault
}

async function passwordDataKey(envelope: VaultEnvelope, password: string) {
  const wrap = envelope.unlock.password
  const kek = await passwordKey(password, bytes(wrap.salt))
  return unseal(kek, wrap.wrappedKey, passwordContext)
}

async function openDataKey(envelope: VaultEnvelope, raw: ArrayBuffer) {
  try {
    const dataKey = await importDataKey(raw)
    return { dataKey, state: await decryptState(envelope.payload, dataKey) }
  } finally {
    new Uint8Array(raw).fill(0)
  }
}

export async function unlockVault(envelope: VaultEnvelope, password: string) {
  try {
    return await openDataKey(envelope, await passwordDataKey(envelope, password))
  } catch {
    throw new Error('Incorrect password or damaged vault backup')
  }
}

async function passkeyKey(id: Uint8Array<ArrayBuffer>, salt: Uint8Array<ArrayBuffer>, rpId: string) {
  const output = await assertPasskey(id, salt, rpId)
  try {
    const baseKey = await crypto.subtle.importKey('raw', output, 'HKDF', false, ['deriveKey'])
    return await crypto.subtle.deriveKey({
      name: 'HKDF', hash: 'SHA-256', salt, info: passkeyContext,
    }, baseKey, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
  } finally {
    new Uint8Array(output).fill(0)
  }
}

export async function wrapWithPasskey(envelope: VaultEnvelope, password: string, checkUnlocked: () => void): Promise<VaultEnvelope> {
  const raw = new Uint8Array(await passwordDataKey(envelope, password).catch(() => {
    throw new Error('Incorrect vault password.')
  }))
  try {
    checkUnlocked()
    const rpId = location.hostname
    const salt = random(32)
    const id = await createPasskey(salt, rpId)
    checkUnlocked()
    // Get the PRF output on assertion. Some authenticators only evaluate it here.
    const key = await passkeyKey(id, salt, rpId)
    const passkey: PasskeyWrap = {
      kdf: 'HKDF-SHA-256', rpId, credentialId: base64(id), salt: base64(salt),
      wrappedKey: await seal(key, raw, passkeyContext),
    }
    return { ...envelope, unlock: { ...envelope.unlock, passkey } }
  } finally {
    raw.fill(0)
  }
}

export async function unlockWithPasskey(envelope: VaultEnvelope) {
  const wrap = envelope.unlock.passkey
  if (!wrap) throw new Error('This vault has no passkey. Use your password.')
  const key = await passkeyKey(bytes(wrap.credentialId), bytes(wrap.salt), wrap.rpId)
  try {
    return await openDataKey(envelope, await unseal(key, wrap.wrappedKey, passkeyContext))
  } catch {
    throw new Error('Could not open the vault with this passkey. Use your password.')
  }
}
