import { readFileSync } from 'node:fs'
import { hexToBytes } from '@noble/hashes/utils.js'

export type Vector = {
  name: string
  publicKey: Uint8Array
  message: Uint8Array
  signature: Uint8Array
  valid: boolean
  q: number
}

const VECTOR_DIR = new URL('../../../contracts/test/vectors/', import.meta.url)

export const fromHex = (hex: string) => hexToBytes(hex.replace(/^0x/, ''))

export function loadJson(file: string): unknown {
  return JSON.parse(readFileSync(new URL(file, VECTOR_DIR), 'utf8'))
}

export function loadVectors(file: string): Vector[] {
  const raw = loadJson(file) as Array<Record<keyof Vector, string | number | boolean>>
  return raw.map((v) => ({
    name: String(v.name),
    publicKey: fromHex(String(v.publicKey)),
    message: fromHex(String(v.message)),
    signature: fromHex(String(v.signature)),
    valid: v.valid === true,
    q: Number(v.q),
  }))
}
