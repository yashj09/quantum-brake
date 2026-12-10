import { describe, expect, it, vi } from 'vitest'
import {
  type Address, encodeAbiParameters, encodeEventTopics, erc20Abi, type Hash, parseAbiParameters,
  type TransactionReceipt,
} from 'viem'
import { AEVUM_TUSD8, aevum, brakeAccountAbi, paymentRef, verifyPayment } from '../src/index.ts'
import demo from '../../../deployments/purchase-44005.json' with { type: 'json' }

const account = demo.account as Address
const payee = demo.merchant as Address
const token = AEVUM_TUSD8
const amount = 50_000n
const item = 'aevum-health/v1/summary'
const ref = paymentRef({ account, token, payee, amount, chainId: aevum.id, item })
const txHash = demo.paid.settlementTx as Hash
const fields = { account, token, payee, amount, ref, txHash }

function settlement(byOwner: boolean) {
  return {
    address: account,
    topics: encodeEventTopics({ abi: brakeAccountAbi, eventName: 'PaymentPaid', args: { ref, payee } }),
    data: encodeAbiParameters(parseAbiParameters('uint256, bool'), [amount, byOwner]),
  }
}
const transfer = {
  address: token,
  topics: encodeEventTopics({ abi: erc20Abi, eventName: 'Transfer', args: { from: account, to: payee } }),
  data: encodeAbiParameters(parseAbiParameters('uint256'), [amount]),
}

function fixture(logs: object[], status = 'success') {
  return { getTransactionReceipt: vi.fn().mockResolvedValue({ status, logs, blockNumber: 42n } as TransactionReceipt) }
}

describe('paymentRef', () => {
  it('preserves both live demo quote references', () => {
    expect(ref).toBe(demo.paid.quoteRef)
    expect(paymentRef({ ...fields, chainId: aevum.id, amount: 500_000n, item: 'aevum-health/v1/full' }))
      .toBe(demo.approved.quoteRef)
  })
})

describe('verifyPayment', () => {
  it.each([false, true])('verifies both payment lanes (owner=%s)', async (byOwner) => {
    expect(await verifyPayment(fixture([settlement(byOwner), transfer]), fields))
      .toEqual({ ok: true, byOwner, blockNumber: 42n })
  })

  it('rejects malformed and missing hashes without calling RPC', async () => {
    const client = fixture([])
    for (const txHash of [undefined, '', '0x1234', '0x' + 'z'.repeat(64)]) {
      expect(await verifyPayment(client, { ...fields, txHash })).toEqual({ ok: false, reason: 'InvalidTransactionHash' })
    }
    expect(client.getTransactionReceipt).not.toHaveBeenCalled()
  })

  it('returns a result for unknown and reverted transactions', async () => {
    expect(await verifyPayment({ getTransactionReceipt: vi.fn().mockRejectedValue(new Error('missing')) }, fields))
      .toEqual({ ok: false, reason: 'ReceiptUnavailable' })
    expect(await verifyPayment(fixture([settlement(false), transfer], 'reverted'), fields))
      .toEqual({ ok: false, reason: 'TransactionReverted' })
  })

  it('rejects absent, duplicate, forged and mismatched settlements', async () => {
    const paid = settlement(false)
    for (const logs of [[transfer], [paid, paid, transfer], [{ ...paid, address: payee }, transfer]]) {
      expect(await verifyPayment(fixture(logs), fields)).toEqual({ ok: false, reason: 'SettlementMismatch' })
    }
    expect(await verifyPayment(fixture([paid, transfer]), { ...fields, amount: amount + 1n }))
      .toEqual({ ok: false, reason: 'SettlementMismatch' })
  })

  it('requires exactly one transfer from the right token and account', async () => {
    const paid = settlement(false)
    const reversed = encodeEventTopics({ abi: erc20Abi, eventName: 'Transfer', args: { from: payee, to: account } })
    for (const logs of [[paid], [paid, transfer, transfer], [paid, { ...transfer, address: payee }],
      [paid, { ...transfer, topics: reversed }]]) {
      expect(await verifyPayment(fixture(logs), fields)).toEqual({ ok: false, reason: 'TransferMismatch' })
    }
  })
})
