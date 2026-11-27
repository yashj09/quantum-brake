import {
  type Address,
  type Chain,
  type Hash,
  type Hex,
  isAddressEqual,
  type PublicClient,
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

/** BrakeAccount.Lane. A lane's number is the signature's first byte and the EntryPoint nonce key of its UserOps. */
export const AGENT_LANE = 1
export const GUARDIAN_LANE = 2
export const OWNER_LANE = 3
export type Lane = typeof AGENT_LANE | typeof GUARDIAN_LANE | typeof OWNER_LANE

export function userOpHash(chainId: number, userOperation: UserOperation<'0.7'>): Hash {
  return getUserOperationHash({
    chainId,
    entryPointAddress: entryPoint07Address,
    entryPointVersion: '0.7',
    userOperation,
  })
}

const offChainSigning = () => {
  throw new Error('a BrakeAccount signs only UserOperations; use approveHash for ERC-1271')
}

/**
 * A viem smart account for one lane of a BrakeAccount. Each UserOp makes exactly one call into the account itself.
 * `stubSignature` and the result of `sign` are whole UserOp signatures, lane byte included.
 */
export function toLaneAccount<lane extends Lane>({
  client,
  address,
  lane,
  stubSignature,
  sign,
  verificationGasLimit,
}: {
  client: PublicClient<Transport, Chain>
  address: Address
  lane: lane
  stubSignature: Hex
  sign: (userOpHash: Hash) => Promise<Hex>
  /** Pinned instead of estimated, because the stub signature fails validation and so skips part of its cost. */
  verificationGasLimit: bigint
}) {
  return toSmartAccount({
    client,
    entryPoint: { abi: entryPoint07Abi, address: entryPoint07Address, version: '0.7' },
    extend: { lane },
    getAddress: async () => address,
    async encodeCalls(calls) {
      const [call] = calls
      if (calls.length !== 1 || !isAddressEqual(call!.to, address) || (call!.value ?? 0n) !== 0n) {
        throw new Error('a BrakeAccount UserOp makes exactly one call, to the account itself, with no value')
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
        args: [address, BigInt(lane)],
      }),
    getStubSignature: async () => stubSignature,
    signMessage: offChainSigning,
    signTypedData: offChainSigning,
    signUserOperation: ({ chainId = client.chain.id, ...userOperation }) =>
      sign(userOpHash(chainId, { ...userOperation, sender: address })),
    userOperation: { estimateGas: async () => ({ verificationGasLimit }) },
  })
}

export type LaneAccount<lane extends Lane = Lane> = Awaited<ReturnType<typeof toLaneAccount<lane>>>
