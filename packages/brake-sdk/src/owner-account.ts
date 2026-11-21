import { encodeSignature, LEAVES, P, H, N, SIGNATURE_BYTES } from '@quantum-brake/lms'
import {
  type Address,
  bytesToHex,
  type Chain,
  encodePacked,
  type Hash,
  type Hex,
  isAddressEqual,
  type PublicClient,
  size,
  type Transport,
} from 'viem'
import {
  entryPoint07Abi,
  entryPoint07Address,
  getUserOperationHash,
  toSmartAccount,
  type UserOperation,
} from 'viem/account-abstraction'
import { readContract } from 'viem/actions'

/** BrakeAccount.Lane.Owner. It is the signature's first byte and the EntryPoint nonce key of every owner UserOp. */
export const OWNER_LANE = 3

/**
 * Pinned instead of estimated: the stub signature fails verification, so a stub-based estimate skips the leaf bitmap
 * write and the OwnerKeyUsed event (about 30,000 gas), and its chain-step count differs from the real signature's.
 * The costliest LMS signature found needs about 300,000 in validation (docs/gas.md); the cheapest about 225,000.
 */
export const OWNER_VERIFICATION_GAS_LIMIT = 350_000n

/** Returns the 2,508-byte LMS signature of the 32-byte userOpHash. The caller owns the key and its leaf state. */
export type LmsSigner = (userOpHash: Hash) => Promise<Hex>

export function ownerSignature(publicKey: Hex, lmsSignature: Hex): Hex {
  return encodePacked(['uint8', 'uint16', 'bytes', 'bytes'], [OWNER_LANE, size(publicKey), publicKey, lmsSignature])
}

const filler = (bytes: number) => new Uint8Array(bytes).fill(0xff)

/**
 * A well-formed LMS signature that verifies false. The verifier runs every hash for it, so gas estimates see the real
 * verification cost, and its bytes are nonzero wherever a real signature's are, so calldata-based estimates such as
 * preVerificationGas are not too low.
 */
export const STUB_LMS_SIGNATURE = bytesToHex(
  encodeSignature({
    q: LEAVES - 1,
    C: filler(N),
    y: Array.from({ length: P }, () => filler(N)),
    path: Array.from({ length: H }, () => filler(N)),
  }),
)

export function userOpHash(chainId: number, userOperation: UserOperation<'0.7'>): Hash {
  return getUserOperationHash({
    chainId,
    entryPointAddress: entryPoint07Address,
    entryPointVersion: '0.7',
    userOperation,
  })
}

const offChainSigning = () => {
  throw new Error('a BrakeAccount owner signs only UserOperations; use approveHash for ERC-1271')
}

/** A viem smart account for BrakeAccount's owner lane. Each UserOp makes exactly one call into the account itself. */
export function toOwnerAccount({
  client,
  address,
  publicKey,
  signLms,
}: {
  client: PublicClient<Transport, Chain>
  address: Address
  publicKey: Hex
  signLms: LmsSigner
}) {
  return toSmartAccount({
    client,
    entryPoint: { abi: entryPoint07Abi, address: entryPoint07Address, version: '0.7' },
    getAddress: async () => address,
    async encodeCalls(calls) {
      const [call] = calls
      if (calls.length !== 1 || !isAddressEqual(call!.to, address) || (call!.value ?? 0n) !== 0n) {
        throw new Error('a BrakeAccount owner UserOp makes exactly one call, to the account itself, with no value')
      }
      return call!.data ?? '0x'
    },
    decodeCalls: async (data) => [{ to: address, data }],
    getFactoryArgs: async () => ({ factory: undefined, factoryData: undefined }),
    getNonce: () =>
      readContract(client, {
        abi: entryPoint07Abi,
        address: entryPoint07Address,
        functionName: 'getNonce',
        args: [address, BigInt(OWNER_LANE)],
      }),
    getStubSignature: async () => ownerSignature(publicKey, STUB_LMS_SIGNATURE),
    signMessage: offChainSigning,
    signTypedData: offChainSigning,
    async signUserOperation({ chainId = client.chain.id, ...userOperation }) {
      const lmsSignature = await signLms(userOpHash(chainId, { ...userOperation, sender: address }))
      if (size(lmsSignature) !== SIGNATURE_BYTES) {
        throw new Error(`the LMS signer returned ${size(lmsSignature)} bytes, not ${SIGNATURE_BYTES}`)
      }
      return ownerSignature(publicKey, lmsSignature)
    },
    userOperation: { estimateGas: async () => ({ verificationGasLimit: OWNER_VERIFICATION_GAS_LIMIT }) },
  })
}

export type OwnerAccount = Awaited<ReturnType<typeof toOwnerAccount>>
