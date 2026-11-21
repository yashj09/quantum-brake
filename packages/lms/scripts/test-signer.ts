// Signs for the Foundry end-to-end tests through vm.ffi with the public test key from test-key.ts.
//   node scripts/test-signer.ts public-key        prints the 56-byte public key as 0x hex
//   node scripts/test-signer.ts sign <q> <0xhex>  prints the 2,508-byte signature of the message from leaf q
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js'
import { sign } from '../src/index.ts'
import { testKey } from './test-key.ts'

const [command, qArg, messageArg] = process.argv.slice(2)
const { publicKey, state } = testKey()

function output(): Uint8Array {
  if (command === 'public-key') return publicKey
  if (command === 'sign' && /^\d+$/.test(qArg ?? '') && /^0x([0-9a-f]{2})*$/i.test(messageArg ?? '')) {
    return sign(state, Number(qArg), hexToBytes(messageArg!.slice(2)))
  }
  console.error('usage: test-signer.ts public-key | sign <q> <0xhex message>')
  process.exit(2)
}

process.stdout.write(`0x${bytesToHex(output())}`)
