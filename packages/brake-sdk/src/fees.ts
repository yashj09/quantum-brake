import { type Client, type Hex, parseGwei } from 'viem'
import { getBlock } from 'viem/actions'

export type UserOperationFees = { maxFeePerGas: bigint; maxPriorityFeePerGas: bigint }

/** The Aevum bundler rejects UserOps that tip less than about 1 gwei, although the base fee is a few wei. */
export const MIN_PRIORITY_FEE_PER_GAS = parseGwei('1')

/** priority = max(1.1 × the bundler's quote rounded up, 1 gwei); maxFee = 2 × baseFee + priority. */
export function userOperationFees(baseFeePerGas: bigint, bundlerPriorityFeePerGas?: bigint): UserOperationFees {
  const quoted = bundlerPriorityFeePerGas === undefined ? 0n : (bundlerPriorityFeePerGas * 11n + 9n) / 10n
  const maxPriorityFeePerGas = quoted > MIN_PRIORITY_FEE_PER_GAS ? quoted : MIN_PRIORITY_FEE_PER_GAS
  return { maxFeePerGas: 2n * baseFeePerGas + maxPriorityFeePerGas, maxPriorityFeePerGas }
}

/** Reads the base fee from the chain and the priority quote from a rundler bundler, if one is given and answers. */
export async function estimateUserOperationFees(chain: Client, bundler?: Client): Promise<UserOperationFees> {
  const { baseFeePerGas } = await getBlock(chain, { blockTag: 'latest' })
  if (baseFeePerGas === null) throw new Error('the latest block has no base fee')
  return userOperationFees(baseFeePerGas, bundler ? await rundlerPriorityFee(bundler) : undefined)
}

async function rundlerPriorityFee(bundler: Client): Promise<bigint | undefined> {
  try {
    const fee: Hex = await bundler.request({ method: 'rundler_maxPriorityFeePerGas' } as never)
    return BigInt(fee)
  } catch {
    return undefined
  }
}
