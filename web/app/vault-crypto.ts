import { I_BYTES, LEAVES, M, SEED_BYTES, TREE_NODES, type LmsState } from '@quantum-brake/lms'

type Sealed = { iv: string; ciphertext: string }
export type VaultEnvelope = {
  version: 1
  payload: Sealed
  unlock: {
    password: { kdf: 'PBKDF2-SHA-256'; iterations: 600000; salt: string; wrappedKey: Sealed }
  }
}

const iterations = 600000
const treeBytes = TREE_NODES * M
const payloadBytes = 4 + SEED_BYTES + I_BYTES + treeBytes
const encoder = new TextEncoder()
const payloadContext = encoder.encode('quantum-brake/vault/v1')
const passwordContext = encoder.encode('quantum-brake/password-wrap/v1')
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
  return vault
}

export async function unlockVault(envelope: VaultEnvelope, password: string) {
  try {
    const wrap = envelope.unlock.password
    const kek = await passwordKey(password, bytes(wrap.salt))
    const raw = await unseal(kek, wrap.wrappedKey, passwordContext)
    try {
      const dataKey = await importDataKey(raw)
      return { dataKey, state: await decryptState(envelope.payload, dataKey) }
    } finally {
      new Uint8Array(raw).fill(0)
    }
  } catch {
    throw new Error('Incorrect password or damaged vault backup')
  }
}
