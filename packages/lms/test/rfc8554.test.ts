import { describe, expect, it } from 'vitest'
import { verify } from '../src/index.ts'
import { loadVectors } from './vectors.ts'

describe('RFC 8554 Appendix F, Test Case 2 (top level)', () => {
  const [tc2] = loadVectors('rfc8554-tc2.json')

  it('verifies the published top-level signature over the level-2 public key', () => {
    expect(verify(tc2.publicKey, tc2.message, tc2.signature)).toEqual({ valid: true, q: 3 })
  })

  it('rejects the published signature over a different message', () => {
    const other = tc2.message.slice()
    other[other.length - 1] ^= 1
    expect(verify(tc2.publicKey, other, tc2.signature)).toEqual({ valid: false, q: null })
  })
})
