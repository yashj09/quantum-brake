import { AEVUM_TUSD8, aevum, paymentRef, type Payment } from '@quantum-brake/brake-sdk'
import { type Address, getAddress, type Hash, isAddress, isAddressEqual, parseUnits } from 'viem'
import { z } from 'zod'
import { httpUrl } from './config.ts'

const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/)
  .refine((value) => isAddress(value), 'Invalid address checksum').transform((value) => getAddress(value))
export const refSchema = z.string().regex(/^0x[0-9a-fA-F]{64}$/, 'Expected a 32-byte hex ref')
  .transform((value) => value.toLowerCase() as Hash)
const uint256 = (value: bigint) => value < (1n << 256n)

export const payInput = z.strictObject({
  to: address,
  amount: z.string().refine((value) => /^\d{1,78}(\.\d{1,6})?$/.test(value) && uint256(parseUnits(value, 6)),
    'Use a uint256-encodable decimal tUSD8 amount with up to six decimal places')
    .describe('Decimal tUSD8 amount, up to six decimal places'),
  reason: z.string().min(1).max(1000),
  idempotencyKey: z.string().min(1).max(256).optional(),
})

export const buyInput = z.strictObject({
  url: z.string().max(4096).refine((value) => {
    try {
      const url = httpUrl(value, 'url')
      return !url.username && !url.password
    } catch {
      return false
    }
  }, 'Use an HTTP(S) URL without credentials'),
})

const quoteInput = z.object({
  payee: address,
  amount: z.string().regex(/^\d{1,78}$/).refine((value) => /^\d{1,78}$/.test(value) && uint256(BigInt(value))),
  token: address,
  ref: refSchema,
  item: z.string().min(1).max(1000),
  chainId: z.literal(aevum.id),
  account: address.optional(),
})

export function parseQuote(body: unknown, account: Address) {
  const quote = quoteInput.safeParse(body)
  if (!quote.success) throw new Error('Invalid HTTP 402 quote for Aevum')
  const { payee, token, ref, item, chainId, amount, account: payer } = quote.data
  if (!isAddressEqual(token, AEVUM_TUSD8)) throw new Error('Quote must use Aevum tUSD8')
  if (payer && !isAddressEqual(payer, account)) throw new Error('Quote is for another BrakeAccount')
  const expected = paymentRef({ chainId, account, token, payee, amount: BigInt(amount), item })
  if (expected !== ref.toLowerCase()) throw new Error('Quote ref does not match its payment details')
  return { payee, amount: BigInt(amount), ref: expected }
}

export function agentPaymentRef(
  account: Address, { to, amount, reason, idempotencyKey }: z.infer<typeof payInput>, nonce: string,
) {
  return paymentRef({
    chainId: aevum.id, account, token: AEVUM_TUSD8, payee: to, amount: parseUnits(amount, 6),
    item: JSON.stringify(['agent-pay/v1', reason, idempotencyKey === undefined ? 'nonce' : 'key', idempotencyKey ?? nonce]),
  })
}

export function paymentLinks(appUrl: URL, address: Address, txHash?: Hash, pendingId?: string) {
  const links: { txHash?: Hash; explorerUrl?: string; approveUrl?: string } = {}
  if (txHash) {
    links.txHash = txHash
    links.explorerUrl = `${aevum.blockExplorers.default.url}/tx/${txHash}`
  }
  if (pendingId) {
    const url = new URL(appUrl)
    url.searchParams.set('account', address)
    url.searchParams.set('pending', pendingId)
    links.approveUrl = url.href
  }
  return links
}

export function paymentResult(payment: Payment, ref: Hash, txHash: Hash, address: Address, appUrl: URL) {
  if (payment.outcome === 'Paid') return { outcome: 'paid', ref, ...paymentLinks(appUrl, address, txHash) } as const
  if (payment.outcome === 'Blocked') {
    return { outcome: 'blocked', ref, reason: payment.reason, ...paymentLinks(appUrl, address, txHash) } as const
  }
  const pendingId = payment.id.toString()
  return {
    outcome: 'queued', ref, reason: payment.reason, pendingId, pendingStatus: 'open',
    ...paymentLinks(appUrl, address, txHash, pendingId),
  } as const
}
