import { type Address, decodeEventLog, type Hash, type Hex, type PublicClient } from 'viem'
import { brakeAccountAbi } from './abi.ts'
import { aevum } from './chain.ts'

export async function readPaymentReceipt(client: Pick<PublicClient, 'readContract'>, account: Address, ref: Hash) {
  const [outcome, pendingId] = await client.readContract({
    address: account, abi: brakeAccountAbi, functionName: 'receiptOf', args: [ref],
  })
  switch (outcome) {
    case 0: return { outcome: 'unused' } as const
    case 1: return { outcome: 'paid' } as const
    case 2: {
      // receiptOf records the original decision. Owner approval updates the pending entry.
      const pending = await client.readContract({
        address: account, abi: brakeAccountAbi, functionName: 'pendingOf', args: [pendingId],
      })
      const pendingStatus = pending.status === 2 ? 'approved' : pending.status === 3 ? 'declined' : 'open'
      return {
        outcome: pendingStatus === 'approved' ? 'paid' : 'queued',
        initialOutcome: 'queued', pendingId: pendingId.toString(), pendingStatus,
      } as const
    }
    case 3: return { outcome: 'blocked' } as const
    default: throw new Error('Unknown receipt outcome')
  }
}

type PaymentEvent = 'PaymentPaid' | 'PaymentQueued' | 'PaymentBlocked'
type PaymentEventAbi = Extract<(typeof brakeAccountAbi)[number], { type: 'event'; name: PaymentEvent }>

/** Best-effort lookup. The ledger records outcomes and queue IDs, while transaction hashes live in logs. */
export async function findPaymentTransaction(
  client: Pick<PublicClient, 'getBlockNumber' | 'getLogs'>,
  { account, ref, eventName = 'PaymentPaid', useExplorer = false, signal }: {
    account: Address
    ref: Hash
    eventName?: PaymentEvent
    useExplorer?: boolean
    signal?: AbortSignal
  },
): Promise<Hash | undefined> {
  try {
    const tip = await client.getBlockNumber({ cacheTime: 0 })
    const event = brakeAccountAbi.find((entry): entry is PaymentEventAbi => entry.type === 'event' && entry.name === eventName)!
    const logs = await client.getLogs({
      address: account, event,
      args: { ref }, fromBlock: tip > 999n ? tip - 999n : 0n, toBlock: tip, strict: true,
    })
    const hash = logs[0]?.transactionHash
    if (hash) return hash
  } catch {
    // The public explorer can still have the transaction if the RPC log query is unavailable.
  }
  if (!useExplorer) return

  const endpoint = new URL(`/api/v2/addresses/${account}/logs`, aevum.blockExplorers.default.url)
  try {
    for (let page = 0; page < 10; page++) {
      const timeout = AbortSignal.timeout(3_000)
      const response = await fetch(endpoint, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout, redirect: 'error' })
      if (!response.ok) return
      const data = await response.json() as {
        items: { topics: (Hex | null)[]; data: Hex; transaction_hash: Hash }[]
        next_page_params: Record<string, string | number> | null
      }
      for (const log of data.items) {
        if (log.topics[1]?.toLowerCase() !== ref.toLowerCase()) continue
        try {
          const [signature, ...topics] = log.topics.filter((topic): topic is Hex => topic !== null)
          if (!signature) continue
          const decoded = decodeEventLog({ abi: brakeAccountAbi, data: log.data, topics: [signature, ...topics] })
          if (decoded.eventName === eventName && /^0x[0-9a-f]{64}$/i.test(log.transaction_hash)) {
            return log.transaction_hash
          }
        } catch {
          // Other events can carry the same indexed ref.
        }
      }
      if (!data.next_page_params) return
      endpoint.search = new URLSearchParams(Object.entries(data.next_page_params).map(([key, value]) =>
        [key, String(value)],
      )).toString()
    }
  } catch {
    // A missing hash does not change the on-chain outcome.
  }
}
