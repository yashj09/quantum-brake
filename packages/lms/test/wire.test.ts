import { describe, expect, it } from 'vitest'
import { decodePublicKey, decodeSignature, encodePublicKey, encodeSignature } from '../src/index.ts'

const filled = (length: number, value: number) => new Uint8Array(length).fill(value)

const sampleSignature = (q: number) => ({
  q,
  C: filled(32, 0xc0),
  y: Array.from({ length: 67 }, (_, i) => filled(32, i)),
  path: Array.from({ length: 10 }, (_, i) => filled(32, 0x80 + i)),
})

describe('public key wire format', () => {
  it('is 56 bytes: lmsType, otsType, I, root', () => {
    const bytes = encodePublicKey({ I: filled(16, 0xaa), root: filled(32, 0xbb) })
    expect(bytes.length).toBe(56)
    expect(Array.from(bytes.subarray(0, 8))).toEqual([0, 0, 0, 6, 0, 0, 0, 3])
    expect(decodePublicKey(bytes)).toEqual({ I: filled(16, 0xaa), root: filled(32, 0xbb) })
  })

  it('rejects wrong lengths and type codes', () => {
    const bytes = encodePublicKey({ I: filled(16, 1), root: filled(32, 2) })
    expect(decodePublicKey(bytes.subarray(0, 55))).toBeNull()
    expect(decodePublicKey(new Uint8Array([...bytes, 0]))).toBeNull()
    for (const offset of [3, 7]) {
      const bad = bytes.slice()
      bad[offset] ^= 1
      expect(decodePublicKey(bad)).toBeNull()
    }
  })
})

describe('signature wire format', () => {
  it('is 2508 bytes and round-trips', () => {
    const bytes = encodeSignature(sampleSignature(1023))
    expect(bytes.length).toBe(2508)
    expect(Array.from(bytes.subarray(0, 8))).toEqual([0, 0, 3, 255, 0, 0, 0, 3])
    expect(Array.from(bytes.subarray(2184, 2188))).toEqual([0, 0, 0, 6])
    expect(decodeSignature(bytes)).toEqual(sampleSignature(1023))
  })

  it('rejects wrong lengths, type codes, and q outside the tree', () => {
    const bytes = encodeSignature(sampleSignature(0))
    expect(decodeSignature(bytes.subarray(0, 2507))).toBeNull()
    expect(decodeSignature(new Uint8Array([...bytes, 0]))).toBeNull()
    for (const offset of [7, 2187]) {
      const bad = bytes.slice()
      bad[offset] ^= 1
      expect(decodeSignature(bad)).toBeNull()
    }
    expect(decodeSignature(encodeSignature(sampleSignature(1024)))).toBeNull()
    expect(decodeSignature(encodeSignature(sampleSignature(0xffffffff)))).toBeNull()
  })
})
