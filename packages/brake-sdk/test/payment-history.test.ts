import { afterEach, expect, it, vi } from 'vitest'
import { encodeAbiParameters, encodeEventTopics, type Hash, parseAbiParameters, zeroHash } from 'viem'
import { brakeAccountAbi, findPaymentTransaction, readPaymentReceipt } from '../src/index.ts'

const account = '0x0000000000000000000000000000000000000001'
const payee = '0x0000000000000000000000000000000000000002'
const tx = `0x${'1'.repeat(64)}` as Hash

afterEach(() => vi.unstubAllGlobals())

it('resolves the approval state of an originally queued reference', async () => {
  const readContract = vi.fn().mockResolvedValueOnce([2, 9n]).mockResolvedValueOnce({ status: 2 })
  expect(await readPaymentReceipt({ readContract }, account, zeroHash)).toEqual({
    outcome: 'paid', initialOutcome: 'queued', pendingId: '9', pendingStatus: 'approved',
  })
})

it('looks up historical settlement via indexed Blockscout logs after a bounded RPC query', async () => {
  const getBlockNumber = vi.fn().mockResolvedValue(2000n)
  const getLogs = vi.fn().mockResolvedValue([])
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json({ items: [], next_page_params: { index: 4, block_number: 999 } }))
    .mockResolvedValueOnce(Response.json({
      items: [{
        topics: [...encodeEventTopics({ abi: brakeAccountAbi, eventName: 'PaymentPaid', args: { ref: zeroHash, payee } }), null],
        data: encodeAbiParameters(parseAbiParameters('uint256, bool'), [50_000n, true]),
        transaction_hash: tx,
      }],
      next_page_params: null,
    }))
  vi.stubGlobal('fetch', fetch)
  expect(await findPaymentTransaction({ getBlockNumber, getLogs }, {
    account, ref: zeroHash, useExplorer: true,
  })).toBe(tx)
  expect(getLogs).toHaveBeenCalledWith(expect.objectContaining({
    address: account, args: { ref: zeroHash }, fromBlock: 1001n, toBlock: 2000n,
  }))
  expect(new URL(fetch.mock.calls[1]?.[0]).searchParams.get('block_number')).toBe('999')
})
