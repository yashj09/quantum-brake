import { sha256 } from '@noble/hashes/sha2.js'
import { I_BYTES, LEAVES, LS, N, P, W } from './params.ts'
import { decodePublicKey, decodeSignature } from './wire.ts'

const D_PBLC = 0x8080
const D_MESG = 0x8181
const D_LEAF = 0x8282
const D_INTR = 0x8383
const MAX_DIGIT = 2 ** W - 1

export type Verification = { valid: true; q: number } | { valid: false; q: null }

const INVALID: Verification = { valid: false, q: null }

const u32str = (x: number) => new Uint8Array([x >>> 24, (x >>> 16) & 0xff, (x >>> 8) & 0xff, x & 0xff])
const u16str = (x: number) => new Uint8Array([(x >>> 8) & 0xff, x & 0xff])

function hash(...parts: Uint8Array[]): Uint8Array {
  const h = sha256.create()
  for (const part of parts) h.update(part)
  return h.digest()
}

function chain(I: Uint8Array, q: number, i: number, from: number, to: number, start: Uint8Array): Uint8Array {
  const buf = new Uint8Array(I_BYTES + 4 + 2 + 1 + N)
  buf.set(I, 0)
  buf.set(u32str(q), I_BYTES)
  buf.set(u16str(i), I_BYTES + 4)
  let tmp = start
  for (let j = from; j < to; j++) {
    buf[I_BYTES + 6] = j
    buf.set(tmp, I_BYTES + 7)
    tmp = sha256(buf)
  }
  return tmp
}

function coef(S: Uint8Array, i: number): number {
  return (S[(i * W) >> 3] >> (8 - (W * (i % (8 / W)) + W))) & MAX_DIGIT
}

function messageDigits(I: Uint8Array, q: number, C: Uint8Array, message: Uint8Array): number[] {
  const Q = hash(I, u32str(q), u16str(D_MESG), C, message)
  let sum = 0
  for (let i = 0; i < (N * 8) / W; i++) sum += MAX_DIGIT - coef(Q, i)
  const V = new Uint8Array(N + 2)
  V.set(Q)
  V.set(u16str(sum << LS), N)
  return Array.from({ length: P }, (_, i) => coef(V, i))
}

function otsPublicKeyHash(I: Uint8Array, q: number, chainEnds: Uint8Array[]): Uint8Array {
  return hash(I, u32str(q), u16str(D_PBLC), ...chainEnds)
}

const leafHash = (I: Uint8Array, q: number, K: Uint8Array) => hash(I, u32str(LEAVES + q), u16str(D_LEAF), K)
const interiorHash = (I: Uint8Array, r: number, left: Uint8Array, right: Uint8Array) =>
  hash(I, u32str(r), u16str(D_INTR), left, right)

export function verify(publicKey: Uint8Array, message: Uint8Array, signature: Uint8Array): Verification {
  const pk = decodePublicKey(publicKey)
  const sig = decodeSignature(signature)
  if (!pk || !sig) return INVALID

  const { I } = pk
  const { q } = sig
  const digits = messageDigits(I, q, sig.C, message)
  const K = otsPublicKeyHash(I, q, sig.y.map((y, i) => chain(I, q, i, digits[i], MAX_DIGIT, y)))

  let r = LEAVES + q
  let node = leafHash(I, q, K)
  for (const sibling of sig.path) {
    node = r & 1 ? interiorHash(I, r >> 1, sibling, node) : interiorHash(I, r >> 1, node, sibling)
    r >>= 1
  }
  return bytesEqual(node, pk.root) ? { valid: true, q } : INVALID
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  let diff = a.length ^ b.length
  for (let i = 0; i < Math.min(a.length, b.length); i++) diff |= a[i] ^ b[i]
  return diff === 0
}
