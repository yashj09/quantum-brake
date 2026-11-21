import { createClient, custom, parseGwei } from 'viem'
import { describe, expect, test } from 'vitest'
import { aevum } from '../src/chain.ts'
import { estimateUserOperationFees, MIN_PRIORITY_FEE_PER_GAS, userOperationFees } from '../src/fees.ts'

describe('userOperationFees', () => {
  test('tips 1.1 times the bundler quote, rounded up, when that is above 1 gwei', () => {
    expect(userOperationFees(7n, 1_199_999_993n)).toEqual({
      maxPriorityFeePerGas: 1_319_999_993n,
      maxFeePerGas: 14n + 1_319_999_993n,
    })
    expect(userOperationFees(0n, 1_000_000_001n).maxPriorityFeePerGas).toBe(1_100_000_002n)
  })

  test('never tips less than 1 gwei', () => {
    expect(userOperationFees(7n, parseGwei('0.5')).maxPriorityFeePerGas).toBe(MIN_PRIORITY_FEE_PER_GAS)
    expect(userOperationFees(7n, 0n).maxPriorityFeePerGas).toBe(MIN_PRIORITY_FEE_PER_GAS)
    expect(userOperationFees(7n).maxPriorityFeePerGas).toBe(MIN_PRIORITY_FEE_PER_GAS)
  })

  test('caps the fee at twice the base fee plus the tip', () => {
    expect(userOperationFees(parseGwei('3'), parseGwei('2')).maxFeePerGas).toBe(parseGwei('8.2'))
  })
})

describe('estimateUserOperationFees', () => {
  const chain = createClient({
    chain: aevum,
    transport: custom({
      async request({ method }) {
        if (method === 'eth_getBlockByNumber')
          return { baseFeePerGas: '0x7', number: '0x1', hash: `0x${'11'.repeat(32)}` }
        throw new Error(`unexpected ${method}`)
      },
    }),
  })
  const bundler = (answer: () => Promise<unknown>) =>
    createClient({ transport: custom({ request: answer }, { retryCount: 0 }) })

  test('uses the base fee from the chain and the rundler quote from the bundler', async () => {
    const fees = await estimateUserOperationFees(
      chain,
      bundler(async () => '0x47868bf9'),
    )
    expect(fees).toEqual({ maxPriorityFeePerGas: 1_319_999_993n, maxFeePerGas: 14n + 1_319_999_993n })
  })

  test('falls back to a 1 gwei tip when the bundler does not support rundler_maxPriorityFeePerGas', async () => {
    const unsupported = bundler(async () => {
      throw Object.assign(new Error('Method not found'), { code: -32601 })
    })
    expect(await estimateUserOperationFees(chain, unsupported)).toEqual({
      maxPriorityFeePerGas: MIN_PRIORITY_FEE_PER_GAS,
      maxFeePerGas: 14n + MIN_PRIORITY_FEE_PER_GAS,
    })
  })
})
