import { cpus, platform, release, totalmem } from 'node:os'
import { sha256 } from '@noble/hashes/sha2.js'
import { generateKey, sign, verify } from '../src/index.ts'

const KEYGEN_RUNS = 7
const HASH_CALLS = 1_000_000

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]
const summary = (xs: number[], unit: string, digits = 0) =>
  `median ${median(xs).toFixed(digits)} ${unit}, range ${Math.min(...xs).toFixed(digits)} to ${Math.max(...xs).toFixed(digits)} ${unit}, n=${xs.length}`
const timed = <T>(fn: () => T): [T, number] => {
  const start = performance.now()
  const out = fn()
  return [out, performance.now() - start]
}

console.log(`${cpus()[0].model}, ${cpus().length} cores, ${Math.round(totalmem() / 2 ** 30)} GiB, ${platform()} ${release()}, node ${process.version}`)

const block = new Uint8Array(55)
let sink = 0
const [, hashMs] = timed(() => {
  for (let i = 0; i < HASH_CALLS; i++) {
    block[0] = i
    sink ^= sha256(block)[0]
  }
})
console.log(`sha256 of 55 bytes (one compression): ${((hashMs * 1e6) / HASH_CALLS).toFixed(0)} ns per call (sink ${sink})`)

const keygenMs: number[] = []
let key = generateKey()
for (let run = 0; run < KEYGEN_RUNS; run++) {
  const [k, ms] = timed(() => generateKey())
  keygenMs.push(ms)
  key = k
}
console.log(`keygen: ${summary(keygenMs, 'ms')}`)

const message = new TextEncoder().encode('approve payment 1 to shop 0x01')
const signMs: number[] = []
const verifyMs: number[] = []
let valid = 0
for (let q = 0; q < 1024; q++) {
  const [signature, s] = timed(() => sign(key.state, q, message))
  const [result, v] = timed(() => verify(key.publicKey, message, signature))
  signMs.push(s)
  verifyMs.push(v)
  if (result.valid && result.q === q) valid++
}
console.log(`sign:   ${summary(signMs, 'ms', 3)}`)
console.log(`verify: ${summary(verifyMs, 'ms', 3)}`)
console.log(`${valid}/1024 signatures verified`)
if (valid !== 1024) process.exit(1)
