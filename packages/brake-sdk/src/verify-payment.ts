import {
  type Address, encodeAbiParameters, erc20Abi, type Hash, isAddressEqual, keccak256, parseAbiParameters,
  parseEventLogs, type PublicClient,
} from 'viem'
import { brakeAccountAbi } from './abi.ts'

export type PaymentQuote = {
  chainId: number
  account: Address
  token: Address
  payee: Address
  amount: bigint
  item: string
}

/** Stable reference for a quote. Amounts are in token base units. */
export function paymentRef({ chainId, account, token, payee, amount, item }: PaymentQuote): Hash {
  return keccak256(encodeAbiParameters(
    parseAbiParameters('uint256, address, address, address, uint256, string'),
    [BigInt(chainId), account, token, payee, amount, item],
  ))
}

export type PaymentVerification =
  | { ok: true; byOwner: boolean; blockNumber: bigint }
  | { ok: false; reason: 'InvalidTransactionHash' | 'ReceiptUnavailable' | 'TransactionReverted'
    | 'SettlementMismatch' | 'TransferMismatch' }

export async function verifyPayment(
  client: Pick<PublicClient, 'getTransactionReceipt'>,
  { txHash, account, token, payee, amount, ref }: Omit<PaymentQuote, 'chainId' | 'item'> & {
    txHash?: string
    ref: Hash
  },
): Promise<PaymentVerification> {
  if (typeof txHash !== 'string' || !/^0x[0-9a-f]{64}$/i.test(txHash)) {
    return { ok: false, reason: 'InvalidTransactionHash' }
  }
  let receipt
  try {
    receipt = await client.getTransactionReceipt({ hash: txHash.toLowerCase() as Hash })
  } catch {
    return { ok: false, reason: 'ReceiptUnavailable' }
  }
  if (!receipt) return { ok: false, reason: 'ReceiptUnavailable' }
  if (receipt.status !== 'success') return { ok: false, reason: 'TransactionReverted' }

  const [payment, ...duplicates] = parseEventLogs({
    abi: brakeAccountAbi, eventName: 'PaymentPaid',
    logs: receipt.logs.filter((log) => isAddressEqual(log.address, account)),
  }).filter(({ args }) => args.ref === ref.toLowerCase())
  if (!payment || duplicates.length || !isAddressEqual(payment.args.payee, payee) || payment.args.amount !== amount) {
    return { ok: false, reason: 'SettlementMismatch' }
  }

  const transfers = parseEventLogs({
    abi: erc20Abi, eventName: 'Transfer',
    logs: receipt.logs.filter((log) => isAddressEqual(log.address, token)),
  }).filter(({ args }) => isAddressEqual(args.from, account) && isAddressEqual(args.to, payee) && args.value === amount)
  if (transfers.length !== 1) return { ok: false, reason: 'TransferMismatch' }

  return { ok: true, byOwner: payment.args.byOwner, blockNumber: receipt.blockNumber }
}
