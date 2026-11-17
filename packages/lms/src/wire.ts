import {
  H,
  I_BYTES,
  LEAVES,
  LMOTS_SHA256_N32_W4,
  LMS_SHA256_M32_H10,
  M,
  N,
  OTS_SIGNATURE_BYTES,
  P,
  PUBLIC_KEY_BYTES,
  SIGNATURE_BYTES,
} from './params.ts'

export type PublicKey = { I: Uint8Array; root: Uint8Array }
export type Signature = { q: number; C: Uint8Array; y: Uint8Array[]; path: Uint8Array[] }

const C_OFFSET = 8
const Y_OFFSET = C_OFFSET + N
const LMS_TYPE_OFFSET = 4 + OTS_SIGNATURE_BYTES
const PATH_OFFSET = LMS_TYPE_OFFSET + 4

const viewOf = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

export function encodePublicKey({ I, root }: PublicKey): Uint8Array {
  const out = new Uint8Array(PUBLIC_KEY_BYTES)
  const view = viewOf(out)
  view.setUint32(0, LMS_SHA256_M32_H10)
  view.setUint32(4, LMOTS_SHA256_N32_W4)
  out.set(I, 8)
  out.set(root, 8 + I_BYTES)
  return out
}

export function decodePublicKey(bytes: Uint8Array): PublicKey | null {
  if (bytes.length !== PUBLIC_KEY_BYTES) return null
  const view = viewOf(bytes)
  if (view.getUint32(0) !== LMS_SHA256_M32_H10 || view.getUint32(4) !== LMOTS_SHA256_N32_W4) return null
  return { I: bytes.subarray(8, 8 + I_BYTES), root: bytes.subarray(8 + I_BYTES) }
}

export function encodeSignature({ q, C, y, path }: Signature): Uint8Array {
  const out = new Uint8Array(SIGNATURE_BYTES)
  const view = viewOf(out)
  view.setUint32(0, q)
  view.setUint32(4, LMOTS_SHA256_N32_W4)
  out.set(C, C_OFFSET)
  y.forEach((yi, i) => out.set(yi, Y_OFFSET + i * N))
  view.setUint32(LMS_TYPE_OFFSET, LMS_SHA256_M32_H10)
  path.forEach((node, i) => out.set(node, PATH_OFFSET + i * M))
  return out
}

export function decodeSignature(bytes: Uint8Array): Signature | null {
  if (bytes.length !== SIGNATURE_BYTES) return null
  const view = viewOf(bytes)
  const q = view.getUint32(0)
  if (q >= LEAVES) return null
  if (view.getUint32(4) !== LMOTS_SHA256_N32_W4 || view.getUint32(LMS_TYPE_OFFSET) !== LMS_SHA256_M32_H10) return null
  return {
    q,
    C: bytes.subarray(C_OFFSET, Y_OFFSET),
    y: Array.from({ length: P }, (_, i) => bytes.subarray(Y_OFFSET + i * N, Y_OFFSET + (i + 1) * N)),
    path: Array.from({ length: H }, (_, i) => bytes.subarray(PATH_OFFSET + i * M, PATH_OFFSET + (i + 1) * M)),
  }
}
