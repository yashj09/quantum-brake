// Signs for the Foundry end-to-end tests through vm.ffi. The key comes from a fixed public test seed, so it is not a secret.
//   node scripts/test-signer.ts public-key        prints the 56-byte public key as 0x hex
//   node scripts/test-signer.ts sign <q> <0xhex>  prints the 2,508-byte signature of the message from leaf q
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js'
import { generateKey, sign } from '../src/index.ts'

const SEED = new TextEncoder().encode('quantum-brake owner test key 001')
const I = new TextEncoder().encode('qb-owner-test-01')

const [command, qArg, messageArg] = process.argv.slice(2)
const { publicKey, state } = generateKey({ seed: SEED, I })

function output(): Uint8Array {
  if (command === 'public-key') return publicKey
  if (command === 'sign' && /^\d+$/.test(qArg ?? '') && /^0x([0-9a-f]{2})*$/i.test(messageArg ?? '')) {
    return sign(state, Number(qArg), hexToBytes(messageArg!.slice(2)))
  }
  console.error('usage: test-signer.ts public-key | sign <q> <0xhex message>')
  process.exit(2)
}

process.stdout.write(`0x${bytesToHex(output())}`)
