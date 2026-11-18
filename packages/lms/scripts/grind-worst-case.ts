import { writeFileSync } from 'node:fs'
import { bytesToHex } from '@noble/hashes/utils.js'
import { generateKey, LS, messageDigits, P, sign, verify, W } from '../src/index.ts'

// Verification hashes each chain from digit a_i up to 15, so the message whose digits sum lowest costs the most gas.
// Grinds 32-byte messages (the size of a userOpHash) at one leaf of the ts-signer key and keeps the costliest.

const CANDIDATES = Number(process.argv[2] ?? 2 ** 24)
const LEAF = 42
const MAX_DIGIT = 2 ** W - 1
const OUT = new URL('../../../contracts/test/vectors/worst-case.json', import.meta.url)

const text = (s: string) => new TextEncoder().encode(s)
const hex = (b: Uint8Array) => `0x${bytesToHex(b)}`
const chainSteps = (digits: number[]) => digits.reduce((sum, a) => sum + MAX_DIGIT - a, 0)

const { publicKey, state } = generateKey({ seed: text('quantum-brake lms vector seed 01'), I: text('qb-lms-vectors-1') })
const C = sign(state, LEAF, new Uint8Array(0)).subarray(8, 40)

const candidate = new Uint8Array(32)
candidate.set(text('lms worst-case grind #'))
const view = new DataView(candidate.buffer)

let best = { steps: -1, counter: 0 }
let total = 0
const start = performance.now()
for (let counter = 0; counter < CANDIDATES; counter++) {
  view.setUint32(28, counter)
  const steps = chainSteps(messageDigits(state.I, LEAF, C, candidate))
  total += steps
  if (steps > best.steps) best = { steps, counter }
}
const seconds = (performance.now() - start) / 1000

view.setUint32(28, best.counter)
const signature = sign(state, LEAF, candidate)
if (verify(publicKey, candidate, signature).valid !== true) throw new Error('worst-case signature does not verify')

// Steps = checksum + the steps of the three checksum digits, which are the top nibbles of u16(checksum << ls).
// Maximizing over every possible checksum gives the ceiling, which is below the naive 67 × 15.
const messageDigitCount = P - 3
const checksumDigits = (s: number) => [12, 8, 4].map((shift) => ((s << LS) >> shift) & MAX_DIGIT)
const ceiling = Math.max(
  ...Array.from({ length: messageDigitCount * MAX_DIGIT + 1 }, (_, s) => s + chainSteps(checksumDigits(s))),
)
console.log(`leaf ${LEAF}, ${CANDIDATES} candidates in ${seconds.toFixed(1)} s`)
console.log(`mean ${(total / CANDIDATES).toFixed(1)} chain steps, best ${best.steps} (counter ${best.counter})`)
console.log(`ceiling ${ceiling} steps (naive bound ${P * MAX_DIGIT})`)

const vector = {
  name: `worst-case-q${LEAF}`,
  publicKey: hex(publicKey),
  message: hex(candidate),
  signature: hex(signature),
  valid: true,
  q: LEAF,
  chainSteps: best.steps,
}
writeFileSync(OUT, `${JSON.stringify([vector], null, 2)}\n`)
console.log(`wrote ${OUT.pathname}`)
