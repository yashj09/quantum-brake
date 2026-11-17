import { describe, expect, it } from 'vitest'
import { generateKey, sign, verify } from '../src/index.ts'
import { fromHex, loadJson } from './vectors.ts'

const text = (s: string) => new TextEncoder().encode(s)
const seed = new Uint8Array(32).map((_, i) => i)
const I = new Uint8Array(16).fill(0x42)
const key = generateKey({ seed, I })

describe('generateKey', () => {
  it('reproduces the RFC 8554 Test Case 2 top-level public key from its published SEED and I', () => {
    const tc2 = loadJson('rfc8554-tc2-key.json') as { seed: string; I: string; publicKey: string }
    const { publicKey } = generateKey({ seed: fromHex(tc2.seed), I: fromHex(tc2.I) })
    expect(publicKey).toEqual(fromHex(tc2.publicKey))
  })

  it('is deterministic for a given seed and I', () => {
    expect(generateKey({ seed, I }).publicKey).toEqual(key.publicKey)
  })

  it('reports progress per leaf and starts the state at leaf 0', () => {
    const seen: number[] = []
    const { state } = generateKey({ onProgress: (done) => seen.push(done) })
    expect(seen).toEqual(Array.from({ length: 1024 }, (_, i) => i + 1))
    expect(state.nextLeaf).toBe(0)
    expect(state.tree.length).toBe(2047 * 32)
  })

  it('draws a fresh random key when no seed and I are given', () => {
    const a = generateKey()
    expect(a.publicKey).not.toEqual(key.publicKey)
    expect(verify(a.publicKey, text('hi'), sign(a.state, 7, text('hi')))).toEqual({ valid: true, q: 7 })
  })
})

describe('sign and verify', () => {
  it.each([0, 1, 2, 511, 512, 1022, 1023])('round-trips at leaf %i', (q) => {
    const message = text(`approve payment at leaf ${q}`)
    expect(verify(key.publicKey, message, sign(key.state, q, message))).toEqual({ valid: true, q })
  })

  it('produces a 2508-byte signature and does not change the state', () => {
    const before = { ...key.state, tree: key.state.tree.slice() }
    expect(sign(key.state, 5, text('a')).length).toBe(2508)
    expect(key.state).toEqual(before)
  })

  it('does not verify a signature against a different message', () => {
    expect(verify(key.publicKey, text('B'), sign(key.state, 9, text('A')))).toEqual({ valid: false, q: null })
  })

  it('does not verify a signature under another key', () => {
    const other = generateKey({ seed, I: new Uint8Array(16).fill(0x43) })
    expect(verify(other.publicKey, text('A'), sign(key.state, 9, text('A')))).toEqual({ valid: false, q: null })
  })

  it('refuses leaves outside the tree', () => {
    for (const q of [-1, 1024, 1.5, Number.NaN]) {
      expect(() => sign(key.state, q, text('A'))).toThrow(RangeError)
    }
  })
})
