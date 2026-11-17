import { readFileSync, writeFileSync } from 'node:fs'
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js'
import { generateKey, sign, verify } from '../src/index.ts'

type Vector = { name: string; publicKey: string; message: string; signature: string; valid: boolean; q: number }
type Case = { publicKey: Uint8Array; message: Uint8Array; signature: Uint8Array }

const VECTOR_DIR = new URL('../../../contracts/test/vectors/', import.meta.url)
const hex = (b: Uint8Array) => `0x${bytesToHex(b)}`
const unhex = (s: string) => hexToBytes(s.slice(2))
const text = (s: string) => new TextEncoder().encode(s)

const SEED = text('quantum-brake lms vector seed 01')
const I = text('qb-lms-vectors-1')
const LEAVES = [0, 1, 2, 5, 13, 64, 127, 128, 255, 256, 333, 511, 512, 700, 768, 999, 1000, 1021, 1022, 1023]

const messageFor = (q: number) =>
  q === 2 ? new Uint8Array(0) : q === 5 ? new Uint8Array(32).fill(0xab) : text(`approve payment ${q} to shop 0x${q.toString(16)}`)

const { publicKey, state } = generateKey({ seed: SEED, I })
const tsVectors: Vector[] = LEAVES.map((q) => {
  const message = messageFor(q)
  const signature = sign(state, q, message)
  if (!verify(publicKey, message, signature).valid) throw new Error(`self-check failed at q=${q}`)
  return { name: `ts-q${q}`, publicKey: hex(publicKey), message: hex(message), signature: hex(signature), valid: true, q }
})

const at = (bytes: Uint8Array, offset: number) => (offset < 0 ? bytes.length + offset : offset)
const flip = (bytes: Uint8Array, offset: number, mask = 0x01) => {
  const out = bytes.slice()
  out[at(out, offset)] ^= mask
  return out
}
const withU32 = (bytes: Uint8Array, offset: number, value: number) => {
  const out = bytes.slice()
  new DataView(out.buffer).setUint32(offset, value)
  return out
}
const append = (bytes: Uint8Array) => new Uint8Array([...bytes, 0])

const MUTATIONS: Record<string, (c: Case, other: Case) => Case> = {
  'sig-flip-C': (c) => ({ ...c, signature: flip(c.signature, 8) }),
  'sig-flip-y0': (c) => ({ ...c, signature: flip(c.signature, 40, 0x80) }),
  'sig-flip-y66': (c) => ({ ...c, signature: flip(c.signature, 40 + 66 * 32 + 31) }),
  'sig-flip-path0': (c) => ({ ...c, signature: flip(c.signature, 2188) }),
  'sig-flip-path9': (c) => ({ ...c, signature: flip(c.signature, -1, 0x80) }),
  'sig-flip-q': (c) => ({ ...c, signature: flip(c.signature, 3) }),
  'sig-q-1024': (c) => ({ ...c, signature: withU32(c.signature, 0, 1024) }),
  'sig-q-max': (c) => ({ ...c, signature: withU32(c.signature, 0, 0xffffffff) }),
  'sig-flip-ots-type': (c) => ({ ...c, signature: flip(c.signature, 7) }),
  'sig-flip-lms-type': (c) => ({ ...c, signature: flip(c.signature, 2187) }),
  'sig-truncated': (c) => ({ ...c, signature: c.signature.slice(0, -1) }),
  'sig-ots-only': (c) => ({ ...c, signature: c.signature.slice(0, 2184) }),
  'sig-extended': (c) => ({ ...c, signature: append(c.signature) }),
  'sig-empty': (c) => ({ ...c, signature: new Uint8Array(0) }),
  'pk-flip-lms-type': (c) => ({ ...c, publicKey: flip(c.publicKey, 3) }),
  'pk-flip-ots-type': (c) => ({ ...c, publicKey: flip(c.publicKey, 7) }),
  'pk-flip-I': (c) => ({ ...c, publicKey: flip(c.publicKey, 8) }),
  'pk-flip-root': (c) => ({ ...c, publicKey: flip(c.publicKey, -1) }),
  'pk-truncated': (c) => ({ ...c, publicKey: c.publicKey.slice(0, -1) }),
  'pk-extended': (c) => ({ ...c, publicKey: append(c.publicKey) }),
  'pk-empty': (c) => ({ ...c, publicKey: new Uint8Array(0) }),
  'msg-flip': (c) => ({ ...c, message: flip(c.message, 0) }),
  'msg-extended': (c) => ({ ...c, message: append(c.message) }),
  'other-key': (c, other) => ({ ...c, publicKey: other.publicKey }),
}

const load = (file: string): Vector[] => JSON.parse(readFileSync(new URL(file, VECTOR_DIR), 'utf8'))
const toCase = (v: Vector): Case => ({ publicKey: unhex(v.publicKey), message: unhex(v.message), signature: unhex(v.signature) })

const tc2 = load('rfc8554-tc2.json')[0]
const ts1023 = tsVectors[tsVectors.length - 1]
const bases: [Vector, Vector][] = [
  [tc2, ts1023],
  [ts1023, tc2],
]
const negatives: Vector[] = bases.flatMap(([base, other]) =>
  Object.entries(MUTATIONS).map(([mutation, mutate]) => {
    const c = mutate(toCase(base), toCase(other))
    return { name: `${base.name}/${mutation}`, publicKey: hex(c.publicKey), message: hex(c.message), signature: hex(c.signature), valid: false, q: base.q }
  }),
)

const write = (file: string, vectors: Vector[]) => {
  writeFileSync(new URL(file, VECTOR_DIR), `${JSON.stringify(vectors, null, 2)}\n`)
  console.log(`wrote ${vectors.length} vectors to ${file}`)
}
write('ts-signer.json', tsVectors)
write('negative.json', negatives)
