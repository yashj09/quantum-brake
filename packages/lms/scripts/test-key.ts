// The owner key that the end-to-end tests and the Spike B rehearsal sign with. Its seed is public, so it is not a secret
// and must never guard real funds.
import { generateKey } from '../src/index.ts'

export const TEST_SEED = new TextEncoder().encode('quantum-brake owner test key 001')
export const TEST_I = new TextEncoder().encode('qb-owner-test-01')

export const testKey = () => generateKey({ seed: TEST_SEED, I: TEST_I })
