import { describe, expect, it } from 'vitest'
import { messageDigits, verify } from '../src/index.ts'
import { loadJson, loadVectors } from './vectors.ts'

describe.each(['pyhsslms.json', 'ts-signer.json'])('%s', (file) => {
  const vectors = loadVectors(file)

  it('has 20 valid vectors from distinct messages, including leaves 0 and 1023', () => {
    expect(vectors).toHaveLength(20)
    expect(vectors.every((v) => v.valid)).toBe(true)
    expect(new Set(vectors.map((v) => Buffer.from(v.message).toString('hex'))).size).toBe(20)
    expect(vectors.map((v) => v.q)).toEqual(expect.arrayContaining([0, 1023]))
  })

  it.each(vectors.map((v) => [v.name, v] as const))('%s verifies with its leaf', (_, v) => {
    expect(verify(v.publicKey, v.message, v.signature)).toEqual({ valid: true, q: v.q })
  })
})

describe('negative.json', () => {
  const negatives = loadVectors('negative.json')

  it('covers both bases with every mutation and marks all invalid', () => {
    expect(negatives.length).toBeGreaterThanOrEqual(40)
    expect(new Set(negatives.map((v) => v.name)).size).toBe(negatives.length)
    expect(negatives.every((v) => !v.valid)).toBe(true)
  })

  it.each(negatives.map((v) => [v.name, v] as const))('%s is rejected without throwing', (_, v) => {
    expect(verify(v.publicKey, v.message, v.signature)).toEqual({ valid: false, q: null })
  })
})

describe('worst-case.json', () => {
  const [v] = loadVectors('worst-case.json')
  const { chainSteps } = (loadJson('worst-case.json') as [{ chainSteps: number }])[0]

  it('verifies with its leaf', () => {
    expect(verify(v.publicKey, v.message, v.signature)).toEqual({ valid: true, q: v.q })
  })

  it('records the chain steps that verification makes', () => {
    const digits = messageDigits(v.publicKey.subarray(8, 24), v.q, v.signature.subarray(8, 40), v.message)
    expect(digits.reduce((sum, a) => sum + 15 - a, 0)).toBe(chainSteps)
  })
})
