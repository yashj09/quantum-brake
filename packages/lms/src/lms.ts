import { sha256 } from '@noble/hashes/sha2.js'
import { H, I_BYTES, LEAVES, LS, M, N, P, SEED_BYTES, TREE_NODES, W } from './params.ts'
import { decodePublicKey, decodeSignature, encodePublicKey, encodeSignature } from './wire.ts'

const D_PBLC = 0x8080
const D_MESG = 0x8181
const D_LEAF = 0x8282
const D_INTR = 0x8383
const D_PRG = 0xff
// C is derived, not drawn at random, so re-signing the same message at the same q after a crash
// yields the identical signature. The index sits outside 0..P-1, so it never collides with an x_q[i].
const C_INDEX = 0xfffd
const MAX_DIGIT = 2 ** W - 1

/** Merkle node r (1..TREE_NODES) lives at byte offset (r - 1) * M of `tree`. */
export type LmsState = { seed: Uint8Array; I: Uint8Array; tree: Uint8Array; nextLeaf: number }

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

const otsPrivate = (seed: Uint8Array, I: Uint8Array, q: number, i: number) =>
  hash(I, u32str(q), u16str(i), new Uint8Array([D_PRG]), seed)

const treeNode = (tree: Uint8Array, r: number) => tree.subarray((r - 1) * M, r * M)

export function generateKey(
  opts: { seed?: Uint8Array; I?: Uint8Array; onProgress?: (doneLeaves: number) => void } = {},
): { publicKey: Uint8Array; state: LmsState } {
  const seed = opts.seed?.slice() ?? crypto.getRandomValues(new Uint8Array(SEED_BYTES))
  const I = opts.I?.slice() ?? crypto.getRandomValues(new Uint8Array(I_BYTES))
  if (seed.length !== SEED_BYTES || I.length !== I_BYTES) {
    throw new RangeError(`seed must be ${SEED_BYTES} bytes and I ${I_BYTES} bytes`)
  }

  const tree = new Uint8Array(TREE_NODES * M)
  for (let q = 0; q < LEAVES; q++) {
    const ends = Array.from({ length: P }, (_, i) => chain(I, q, i, 0, MAX_DIGIT, otsPrivate(seed, I, q, i)))
    tree.set(leafHash(I, q, otsPublicKeyHash(I, q, ends)), (LEAVES + q - 1) * M)
    opts.onProgress?.(q + 1)
  }
  for (let r = LEAVES - 1; r >= 1; r--) {
    tree.set(interiorHash(I, r, treeNode(tree, 2 * r), treeNode(tree, 2 * r + 1)), (r - 1) * M)
  }
  return { publicKey: encodePublicKey({ I, root: treeNode(tree, 1).slice() }), state: { seed, I, tree, nextLeaf: 0 } }
}

/** Signs with leaf q without touching `state`. The caller must persist that q is spent before releasing the signature. */
export function sign(state: LmsState, q: number, message: Uint8Array): Uint8Array {
  if (!Number.isInteger(q) || q < 0 || q >= LEAVES) throw new RangeError(`leaf ${q} is outside 0..${LEAVES - 1}`)
  const { seed, I, tree } = state
  const C = hash(I, u32str(q), u16str(C_INDEX), new Uint8Array([D_PRG]), seed)
  const digits = messageDigits(I, q, C, message)
  return encodeSignature({
    q,
    C,
    y: digits.map((a, i) => chain(I, q, i, 0, a, otsPrivate(seed, I, q, i))),
    path: Array.from({ length: H }, (_, i) => treeNode(tree, ((LEAVES + q) >> i) ^ 1)),
  })
}

/** The lowest leaf at or after `localNext` that the chain has not seen, or null when the key is spent. */
export function chooseLeaf(localNext: number, usedOnChain: (q: number) => boolean): number | null {
  for (let q = Math.max(0, localNext); q < LEAVES; q++) {
    if (!usedOnChain(q)) return q
  }
  return null
}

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
