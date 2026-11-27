import {
  type Address,
  type Chain,
  concat,
  type Hex,
  type LocalAccount,
  type PublicClient,
  size,
  type Transport,
} from 'viem'
import { AGENT_LANE, GUARDIAN_LANE, toLaneAccount } from './lane-account.ts'

type EcdsaLane = typeof AGENT_LANE | typeof GUARDIAN_LANE

/** Signs the EIP-191 hash of the userOpHash. Any viem local account does, and so can a key held elsewhere. */
export type EcdsaSigner = Pick<LocalAccount, 'signMessage'>

/**
 * docs/gas.md: validation costs 8,000 to 10,000 gas inside the account, and the EntryPoint's own share (the first
 * nonce write in the lane, the deposit update and the cold call) about 35,000 more. The stub signature recovers no
 * known signer, so an estimate from it skips the agent's read of the freeze time.
 */
export const ECDSA_VERIFICATION_GAS_LIMIT = 100_000n

const ECDSA_BYTES = 65

/** 65 nonzero bytes that pass ECDSA's malleability check and recover no known signer, so validation fails cleanly. */
const STUB_ECDSA_SIGNATURE = `0x${'7a'.repeat(64)}1c` as const

export function ecdsaSignature(lane: EcdsaLane, signature: Hex): Hex {
  return concat([`0x0${lane}`, signature])
}

function toEcdsaAccount<lane extends EcdsaLane>(
  lane: lane,
  { client, address, signer }: { client: PublicClient<Transport, Chain>; address: Address; signer: EcdsaSigner },
) {
  return toLaneAccount({
    client,
    address,
    lane,
    stubSignature: ecdsaSignature(lane, STUB_ECDSA_SIGNATURE),
    async sign(userOpHash) {
      const signature = await signer.signMessage({ message: { raw: userOpHash } })
      if (size(signature) !== ECDSA_BYTES) {
        throw new Error(`the signer returned ${size(signature)} bytes, not ${ECDSA_BYTES}`)
      }
      return ecdsaSignature(lane, signature)
    },
    verificationGasLimit: ECDSA_VERIFICATION_GAS_LIMIT,
  })
}

/** A viem smart account for the agent lane: `pay`, signed by the allowance's session key. */
export function toAgentAccount({
  sessionKey,
  ...account
}: {
  client: PublicClient<Transport, Chain>
  address: Address
  sessionKey: EcdsaSigner
}) {
  return toEcdsaAccount(AGENT_LANE, { ...account, signer: sessionKey })
}

/** A viem smart account for the guardian lane: `freeze` and `sweep`, signed by the guardian's key. */
export function toGuardianAccount({
  guardian,
  ...account
}: {
  client: PublicClient<Transport, Chain>
  address: Address
  guardian: EcdsaSigner
}) {
  return toEcdsaAccount(GUARDIAN_LANE, { ...account, signer: guardian })
}

export type AgentAccount = Awaited<ReturnType<typeof toAgentAccount>>
export type GuardianAccount = Awaited<ReturnType<typeof toGuardianAccount>>
