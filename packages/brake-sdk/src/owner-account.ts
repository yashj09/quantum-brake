import { encodeSignature, LEAVES, P, H, N, SIGNATURE_BYTES } from '@quantum-brake/lms'
import {
  type Address,
  bytesToHex,
  type Chain,
  encodePacked,
  type Hash,
  type Hex,
  type PublicClient,
  size,
  type Transport,
} from 'viem'
import { OWNER_LANE, toLaneAccount } from './lane-account.ts'

export { OWNER_LANE, userOpHash } from './lane-account.ts'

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
  return toLaneAccount({
    client,
    address,
    lane: OWNER_LANE,
    stubSignature: ownerSignature(publicKey, STUB_LMS_SIGNATURE),
    async sign(userOpHash) {
      const lmsSignature = await signLms(userOpHash)
      if (size(lmsSignature) !== SIGNATURE_BYTES) {
        throw new Error(`the LMS signer returned ${size(lmsSignature)} bytes, not ${SIGNATURE_BYTES}`)
      }
      return ownerSignature(publicKey, lmsSignature)
    },
    verificationGasLimit: OWNER_VERIFICATION_GAS_LIMIT,
  })
}

export type OwnerAccount = Awaited<ReturnType<typeof toOwnerAccount>>
