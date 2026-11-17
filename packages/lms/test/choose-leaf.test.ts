import { describe, expect, it } from 'vitest'
import { chooseLeaf } from '../src/index.ts'

describe('chooseLeaf', () => {
  it('returns localNext when the chain has not used it', () => {
    expect(chooseLeaf(0, () => false)).toBe(0)
    expect(chooseLeaf(17, () => false)).toBe(17)
  })

  it('skips leaves already used on-chain', () => {
    const used = new Set([3, 4, 6])
    expect(chooseLeaf(3, (q) => used.has(q))).toBe(5)
  })

  it('never goes below localNext even when lower leaves are free', () => {
    expect(chooseLeaf(900, (q) => q !== 12)).toBeNull()
    expect(chooseLeaf(900, (q) => q < 950)).toBe(950)
  })

  it('returns null when every remaining leaf is used or localNext is past the end', () => {
    expect(chooseLeaf(1000, () => true)).toBeNull()
    expect(chooseLeaf(1024, () => false)).toBeNull()
    expect(chooseLeaf(1023, () => false)).toBe(1023)
  })
})
