import { decodeSignature, LEAVES, sign, verify } from '@quantum-brake/lms'
import { testKey } from '@quantum-brake/lms/test-key'
import {
  bytesToHex,
  createPublicClient,
  custom,
  decodeFunctionData,
  encodeAbiParameters,
  hexToBytes,
  size,
  slice,
} from 'viem'
import { entryPoint07Abi, type SmartAccount } from 'viem/account-abstraction'
import { describe, expect, test } from 'vitest'
import { aevum } from '../src/chain.ts'
import { ownerSignature, toOwnerAccount, userOpHash } from '../src/owner-account.ts'
import { ACCOUNT, setAllowanceOperation } from './user-operation.ts'

const key = testKey()
const publicKey = bytesToHex(key.publicKey)
const nonceCalls: unknown[][] = []
const client = createPublicClient({
  chain: aevum,
  transport: custom({
    async request({ method, params }) {
      if (method !== 'eth_call') throw new Error(`unexpected ${method}`)
      nonceCalls.push([...decodeFunctionData({ abi: entryPoint07Abi, data: params[0].data }).args!])
      return encodeAbiParameters([{ type: 'uint256' }], [(3n << 64n) | 5n])
    },
  }),
})
const signLms = async (hash: `0x${string}`) => bytesToHex(sign(key.state, 0, hexToBytes(hash)))
const account = await toOwnerAccount({ client, address: ACCOUNT, publicKey, signLms })
const data = setAllowanceOperation.callData

describe('encodeCalls', () => {
  test('returns the data of a single call to the account itself', async () => {
    expect(await account.encodeCalls([{ to: ACCOUNT, data }])).toBe(data)
  })

  test('rejects more than one call, a call to another address, and a call with value', async () => {
    await expect(
      account.encodeCalls([
        { to: ACCOUNT, data },
        { to: ACCOUNT, data },
      ]),
    ).rejects.toThrow('exactly one call')
    await expect(account.encodeCalls([])).rejects.toThrow('exactly one call')
    await expect(account.encodeCalls([{ to: '0x000000000000000000000000000000000000dEaD', data }])).rejects.toThrow(
      'to the account itself',
    )
    await expect(account.encodeCalls([{ to: ACCOUNT, data, value: 1n }])).rejects.toThrow('no value')
  })
})

test('reads the nonce from EntryPoint key 3, whatever key the caller asks for', async () => {
  nonceCalls.length = 0
  expect(await account.getNonce()).toBe((3n << 64n) | 5n)
  expect(await account.getNonce({ key: 0n })).toBe((3n << 64n) | 5n)
  expect(nonceCalls).toEqual([
    [ACCOUNT, 3n],
    [ACCOUNT, 3n],
  ])
})

test('the stub signature is lane 3, the real public key and a well-formed 2,508-byte LMS signature that fails', async () => {
  const stub = await account.getStubSignature()
  expect(size(stub)).toBe(1 + 2 + 56 + 2508)
  expect(slice(stub, 0, 1)).toBe('0x03')
  expect(slice(stub, 1, 3)).toBe('0x0038')
  expect(slice(stub, 3, 59)).toBe(publicKey)

  const lmsStub = hexToBytes(slice(stub, 59))
  expect(decodeSignature(lmsStub)?.q).toBe(LEAVES - 1)
  expect(verify(key.publicKey, hexToBytes(userOpHash(aevum.id, setAllowanceOperation)), lmsStub).valid).toBe(false)
})

describe('signUserOperation', () => {
  test('signs the EntryPoint v0.7 userOpHash with the injected LMS signer', async () => {
    const signature = await account.signUserOperation(setAllowanceOperation)
    const hash = hexToBytes(userOpHash(aevum.id, setAllowanceOperation))
    expect(signature).toBe(ownerSignature(publicKey, await signLms(bytesToHex(hash))))
    expect(verify(key.publicKey, hash, hexToBytes(slice(signature, 59)))).toEqual({ valid: true, q: 0 })
  })

  test('rejects an LMS signature of the wrong length', async () => {
    const short = await toOwnerAccount({ client, address: ACCOUNT, publicKey, signLms: async () => '0x1234' })
    await expect(short.signUserOperation(setAllowanceOperation)).rejects.toThrow('returned 2 bytes, not 2508')
  })
})

test('the userOpHash matches EntryPoint.getUserOpHash as returned by live Aevum on 2026-11-22 (test/live)', () => {
  expect(userOpHash(aevum.id, setAllowanceOperation)).toBe(
    '0x93ffe1abc18bc694132f7d724ef247e65a841b8f21ac5594f96c811cb9e54fa2',
  )
})

test('refuses to sign messages and typed data', async () => {
  const smartAccount: SmartAccount = account
  await expect(smartAccount.signMessage({ message: 'hi' })).rejects.toThrow('use approveHash')
  await expect(
    smartAccount.signTypedData({ types: {}, primaryType: 'EIP712Domain', domain: { name: 'x' } }),
  ).rejects.toThrow('use approveHash')
})
