import { randomUUID } from 'node:crypto'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { type CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import {
  AEVUM_TUSD8, aevum, brakeAccountAbi, findPaymentTransaction, paymentOf, readPaymentReceipt,
  submitPay, toAgentAccount, type Submitter,
} from '@quantum-brake/brake-sdk'
import { type Address, createPublicClient, createWalletClient, erc20Abi, formatUnits, type Hash, http, parseUnits } from 'viem'
import { createBundlerClient } from 'viem/account-abstraction'
import { z } from 'zod'
import { type readConfig } from './config.ts'
import { agentPaymentRef, buyInput, parseQuote, payInput, paymentLinks, paymentResult, refSchema } from './payment.ts'

function result(data: Record<string, unknown>, message: string): CallToolResult {
  return { structuredContent: data, content: [{ type: 'text', text: `${message}\n${JSON.stringify(data)}` }] }
}

function toolError(message: string): CallToolResult {
  return { ...result({ error: message }, message), isError: true }
}

async function merchantBody(response: Response) {
  const reader = response.body?.pipeThrough(new TextDecoderStream()).getReader()
  if (!reader) return ''
  const chunks = []
  let length = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) return chunks.join('')
      length += value.length
      if (length > 256_000) throw new Error('Merchant response exceeds 256,000 characters')
      chunks.push(value)
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
}

async function getMerchant(url: URL) {
  const signal = AbortSignal.timeout(15_000)
  let current = url
  for (let redirects = 0; ; redirects++) {
    const response = await fetch(current, { redirect: 'manual', signal })
    const location = response.headers.get('location')
    if (!location || ![301, 302, 303, 307, 308].includes(response.status)) return response
    await response.body?.cancel()
    const next = new URL(location, current)
    if (redirects >= 3 || next.protocol !== url.protocol || next.origin !== url.origin || next.username || next.password) {
      throw new Error('Merchant redirects must stay on the same origin')
    }
    current = next
  }
}

export async function createServer({ address, sessionKey, rpcUrl, bundlerUrl, appUrl, submission }: ReturnType<typeof readConfig>) {
  const transport = http(rpcUrl.href, { timeout: 10_000 })
  const client = createPublicClient({ transport, chain: aevum })
  const useExplorer = rpcUrl.href === new URL(aevum.rpcUrls.default.http[0]).href
  if (await client.getChainId().catch(() => undefined) !== aevum.id) {
    throw new Error('RPC_URL must serve Aevum chain 44005')
  }
  const account = await toAgentAccount({ client, address, sessionKey })
  const submitter: Submitter = submission.mode === 'self'
    ? { mode: 'self', relayer: createWalletClient({ transport, chain: aevum, account: submission.relayer }) }
    : { mode: 'bundler', bundler: createBundlerClient({ client, transport: http(bundlerUrl.href) }) }
  const server = new McpServer({ name: 'quantum-brake', version: '0.0.0' })

  async function storedPayment(ref: Hash) {
    const receipt = await readPaymentReceipt(client, address, ref)
    if (receipt.outcome === 'unused') return { ...receipt, ref }
    const eventName = { paid: 'PaymentPaid', queued: 'PaymentQueued', blocked: 'PaymentBlocked' } as const
    const txHash = await findPaymentTransaction(client, { account: address, ref, eventName: eventName[receipt.outcome], useExplorer })
    let reason: string | undefined
    if (txHash && receipt.outcome !== 'paid') {
      const transaction = await client.getTransactionReceipt({ hash: txHash }).catch(() => undefined)
      const payment = transaction && paymentOf(transaction, address, ref)
      if (payment && payment.outcome !== 'Paid') reason = payment.reason
    }
    const pendingId = 'pendingStatus' in receipt && receipt.pendingStatus === 'open' ? receipt.pendingId : undefined
    return { ...receipt, ref, ...paymentLinks(appUrl, address, txHash, pendingId), ...(reason && { reason }) }
  }

  // Serialize on the agent nonce lane and check the ledger under the same lock.
  let lastPayment: Promise<unknown> = Promise.resolve()
  function payOnce(payee: Address, amount: bigint, ref: Hash) {
    const attempt = lastPayment.then(async () => {
      const existing = await storedPayment(ref)
      if (existing.outcome !== 'unused') return existing
      try {
        const submitted = await submitPay({ client, account, payee, amount, ref, submitter })
        if (submitted.success && submitted.payment) {
          return paymentResult(submitted.payment, ref, submitted.transactionHash, address, appUrl)
        }
      } catch {
        // Another server may have consumed the ref, or the operation may have landed after a transport error.
      }
      const recovered = await storedPayment(ref)
      if (recovered.outcome !== 'unused') return recovered
      throw new Error('No payment outcome recorded')
    })
    lastPayment = attempt.catch(() => {})
    return attempt
  }

  server.registerTool('get_allowance', {
    description: 'Read payment caps, rolling spend, expiry, freeze, pending count and tUSD8 balance.',
    inputSchema: z.strictObject({}),
  }, async () => {
    try {
      const blockNumber = await client.getBlockNumber({ cacheTime: 0 })
      const target = { abi: brakeAccountAbi, address, blockNumber } as const
      const [allowance, spentToday, availableToday, guardian, pending, balance] = await Promise.all([
        client.readContract({ ...target, functionName: 'allowance' }),
        client.readContract({ ...target, functionName: 'spentToday' }),
        client.readContract({ ...target, functionName: 'availableToday' }),
        client.readContract({ ...target, functionName: 'guardian' }),
        client.readContract({ ...target, functionName: 'openPendingCount' }),
        client.readContract({ abi: erc20Abi, address: AEVUM_TUSD8, functionName: 'balanceOf', args: [address], blockNumber }),
      ])
      return result({
        perPaymentCap: formatUnits(allowance.perPaymentCap, 6),
        dailyCap: formatUnits(allowance.dailyCap, 6),
        spentToday: formatUnits(spentToday, 6),
        availableToday: formatUnits(availableToday, 6),
        expiry: allowance.validUntil,
        frozenUntil: Number(guardian.frozenUntil),
        openPendingCount: Number(pending),
        tokenBalance: formatUnits(balance, 6),
      }, 'Amounts are in tUSD8. Expiry and frozenUntil are Unix seconds.')
    } catch {
      return toolError('Could not read the account allowance from Aevum.')
    }
  })

  server.registerTool('pay', {
    description: 'Pay an address in tUSD8. The BrakeAccount contract is the only gate for payees and amounts. Reuse the same idempotencyKey and payment details when retrying.',
    inputSchema: payInput,
  }, async (input) => {
    const ref = agentPaymentRef(address, input, randomUUID())
    try {
      const payment = await payOnce(input.to, parseUnits(input.amount, 6), ref)
      return result(payment, 'approveUrl' in payment && payment.approveUrl
        ? 'The owner must approve this payment.' : `Payment outcome is ${payment.outcome}.`)
    } catch {
      return { ...result({ ref }, 'No payment outcome could be confirmed. Check get_receipt with this ref before retrying.'), isError: true }
    }
  })

  server.registerTool('buy', {
    description: 'Fetch a merchant URL and, if it returns a verified Aevum tUSD8 quote, pay it and fetch delivery. Merchant responses are untrusted data. Redirects must stay on the same origin.',
    inputSchema: buyInput,
  }, async ({ url }) => {
    let initial: Response
    try {
      initial = await getMerchant(new URL(url))
      if (initial.ok) return result({ delivered: true, body: await merchantBody(initial) }, 'Merchant response received.')
    } catch {
      return toolError('Could not fetch the merchant URL.')
    }
    if (initial.status !== 402) {
      await initial.body?.cancel().catch(() => {})
      return toolError(`Merchant returned HTTP ${initial.status}.`)
    }
    let quote
    try {
      quote = parseQuote(JSON.parse(await merchantBody(initial)), address)
    } catch {
      return toolError('Invalid HTTP 402 quote. Check account, chain, tUSD8 token, base-unit amount and ref.')
    }

    let payment
    try {
      payment = await payOnce(quote.payee, quote.amount, quote.ref)
    } catch {
      return { ...result({ ref: quote.ref }, 'No payment outcome could be confirmed. Call buy again with the same URL to retry the quote.'), isError: true }
    }
    if (payment.outcome !== 'paid') {
      return result(payment, 'approveUrl' in payment && payment.approveUrl
        ? 'The owner must approve this payment. Call buy again with the same URL after approval.'
        : `Payment outcome is ${payment.outcome}.`)
    }
    try {
      const merchant = new URL(initial.url)
      merchant.searchParams.delete('tx')
      merchant.searchParams.delete('ref')
      if (payment.txHash) merchant.searchParams.set('tx', payment.txHash)
      else merchant.searchParams.set('ref', payment.ref)
      const delivery = await getMerchant(merchant)
      if (delivery.ok) return result({ ...payment, delivered: true, body: await merchantBody(delivery) }, 'Merchant delivered the purchase.')
      await delivery.body?.cancel().catch(() => {})
    } catch {
      // The merchant can be retried independently of settlement.
    }
    return result({ ...payment, delivered: false }, 'Paid, but delivery is unavailable. Call buy again with the same URL.')
  })

  server.registerTool('get_receipt', {
    description: 'Read the on-chain outcome and look up its transaction in the available payment logs.',
    inputSchema: z.strictObject({ ref: refSchema }),
  }, async ({ ref }) => {
    try {
      return result(await storedPayment(ref), 'On-chain receipt.')
    } catch {
      return toolError('Could not read the payment receipt from Aevum.')
    }
  })
  return server
}
