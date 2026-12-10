import { setTimeout as delay } from 'node:timers/promises'
import {
  AEVUM_TUSD8, aevum, findPaymentTransaction, paymentRef, readPaymentReceipt, verifyPayment, type PaymentQuote,
} from '@quantum-brake/brake-sdk'
import { type Address, createPublicClient, getAddress, http, isAddress, type PublicClient } from 'viem'

import { tiers } from '../server/demo.ts'
import { json } from '../server/http.ts'

function isTier(value: string | null): value is keyof typeof tiers {
  return value !== null && Object.hasOwn(tiers, value)
}

export function createReportHandler(
  client: Pick<PublicClient, 'getBlock' | 'getBlockNumber' | 'getLogs' | 'getTransactionReceipt' | 'readContract'>,
  payee: Address,
  useExplorer = false,
) {
  return async (request: Request) => {
    if (request.method !== 'GET') return json({ reason: 'MethodNotAllowed' }, 405)
    const params = new URL(request.url).searchParams
    const accountParam = params.get('account')
    const tier = params.get('tier')
    if (!accountParam || !isAddress(accountParam) || !isTier(tier)) {
      return json({ reason: 'Provide a BrakeAccount address and a valid tier' }, 400)
    }
    const { amount, item, blocks } = tiers[tier]
    const order: PaymentQuote = { chainId: aevum.id, account: getAddress(accountParam), token: AEVUM_TUSD8, payee, amount, item }
    const ref = paymentRef(order)
    const quote = { ...order, amount: amount.toString(), ref }
    const requestedRef = params.get('ref')
    const requestedTx = params.get('tx')
    if (requestedRef === null && requestedTx === null) return json(quote, 402)
    if (requestedRef !== null && requestedRef.toLowerCase() !== ref) {
      return json({ ...quote, reason: 'QuoteReferenceMismatch' }, 409)
    }

    try {
      let txHash: string
      if (requestedTx === null) {
        const receipt = await readPaymentReceipt(client, order.account, ref)
        if (receipt.outcome !== 'paid') return json({ ...quote, reason: 'PaymentUnsettled' }, 402)
        const discovered = await findPaymentTransaction(client, { account: order.account, ref, useExplorer })
        if (!discovered) return json({ ...quote, reason: 'SettlementTransactionUnavailable' }, 402)
        txHash = discovered
      } else {
        txHash = requestedTx.toLowerCase()
      }
      const proof = { ...order, ref, txHash }
      let payment = await verifyPayment(client, proof)
      if (!payment.ok && payment.reason === 'ReceiptUnavailable') {
        await delay(700)
        payment = await verifyPayment(client, proof)
      }
      if (!payment.ok) return json({ ...quote, reason: payment.reason }, 409)

      // Use the settlement block so retrying the same paid order returns the same report.
      const samples = await Promise.all(Array.from({ length: blocks }, (_, offset) => {
        const blockNumber = payment.blockNumber - BigInt(offset)
        return blockNumber >= 0n ? client.getBlock({ blockNumber }) : undefined
      }))
      const settledBlock = samples[0]!
      const report = {
        chainId: order.chainId,
        settlementBlock: payment.blockNumber.toString(),
        blockTime: new Date(Number(settledBlock.timestamp) * 1000).toISOString(),
        transactionsInBlock: settledBlock.transactions.length,
        ...(blocks > 1 && { blocks: samples.filter((block) => block !== undefined).map((block) => ({
          number: block.number?.toString(), timestamp: Number(block.timestamp), gasUsed: block.gasUsed.toString(),
          transactions: block.transactions.length,
        })) }),
      }
      return json({ quoteRef: ref, settlementTx: txHash, byOwner: payment.byOwner, report })
    } catch {
      return json({ ...quote, reason: 'AevumUnavailable' }, 503)
    }
  }
}

export async function GET(request: Request) {
  const address = process.env.MERCHANT_ADDRESS
  if (!address || !isAddress(address)) return json({ reason: 'MERCHANT_ADDRESS must be a valid address' }, 503)
  const rpcUrl = process.env.RPC_URL ?? aevum.rpcUrls.default.http[0]
  const client = createPublicClient({ chain: aevum, transport: http(rpcUrl, { timeout: 10_000 }) })
  return createReportHandler(client, getAddress(address), new URL(rpcUrl).href === new URL(aevum.rpcUrls.default.http[0]).href)(request)
}
