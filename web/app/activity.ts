import { brakeAccountAbi } from '@quantum-brake/brake-sdk'
import { decodeEventLog, type Address, type Hash, type Hex } from 'viem'

export type RawLog = {
  block: bigint; index: number; tx: Hash; topics: readonly Hex[]; data: Hex; time?: number
}

type PaymentDetails = { amount?: bigint; payee?: Address }
export type Activity = Omit<RawLog, 'topics' | 'data'> & PaymentDetails & {
  kind: 'Paid' | 'Blocked' | 'Queued' | 'Approved' | 'Declined' | 'Frozen'
  reason?: string
  id?: bigint
  until?: bigint
}

const blocked = ['', 'The agent is frozen', 'Not on your shop list', 'The amount is zero',
  'The amount is too large', 'The approval list is full']
const queued = ['', 'over your per-payment limit', 'over your daily limit']

// The visible pill text. The data-state attribute keeps the contract's outcome name.
export const outcomeLabel = (kind: Activity['kind']) => kind === 'Queued' ? 'Held for you' : kind

export function reasonText(kind: 'Blocked' | 'Queued', reason: number) {
  return (kind === 'Blocked' ? blocked : queued)[reason] || 'Reason unavailable'
}

export function decodeActivity(log: RawLog): Activity | undefined {
  const [topic, ...topics] = log.topics
  if (!topic) return
  try {
    const event = decodeEventLog({ abi: brakeAccountAbi, topics: [topic, ...topics], data: log.data })
    const { block, index, tx, time } = log
    const source = { block, index, tx, time }
    switch (event.eventName) {
      case 'PaymentPaid': {
        const { amount, payee } = event.args
        return { ...source, kind: 'Paid', amount, payee }
      }
      case 'PaymentQueued': {
        const { id, payee, amount, reason } = event.args
        return { ...source, kind: 'Queued', id, payee, amount, reason: reasonText('Queued', reason) }
      }
      case 'PaymentBlocked': {
        const { payee, amount, reason } = event.args
        return { ...source, kind: 'Blocked', payee, amount, reason: reasonText('Blocked', reason) }
      }
      case 'PendingApproved': return { ...source, kind: 'Approved', id: event.args.id }
      case 'PendingDeclined': return { ...source, kind: 'Declined', id: event.args.id }
      case 'Frozen': return { ...source, kind: 'Frozen', until: event.args.until }
    }
  } catch {
    // Malformed and unrelated logs do not belong in the feed.
  }
}

export function mergeActivity(previous: readonly Activity[], incoming: readonly Activity[]) {
  const index = new Map(previous.map((item) => [`${item.block}:${item.index}`, item]))
  for (const item of incoming) {
    const key = `${item.block}:${item.index}`
    const old = index.get(key)
    index.set(key, { ...item, time: item.time ?? (old?.tx === item.tx ? old.time : undefined) })
  }
  return [...index.values()].sort((a, b) => a.block > b.block ? -1 : a.block < b.block ? 1 : b.index - a.index)
}

// One entry per payment: a queued payment, its approval or decline, and the payment the approval made.
export function groupActivity(events: readonly Activity[]) {
  const approvals = new Map(events.flatMap((event) => event.kind === 'Approved' ? [[event.tx, event.id] as const] : []))
  const groups = new Map<string, Activity[]>()
  for (const event of events) {
    const id = event.kind === 'Paid' ? approvals.get(event.tx)
      : event.kind === 'Queued' || event.kind === 'Approved' || event.kind === 'Declined' ? event.id : undefined
    const key = id === undefined ? `${event.block}:${event.index}` : `pending:${id}`
    const group = groups.get(key)
    if (group) group.push(event)
    else groups.set(key, [event])
  }
  return [...groups.values()].map((group) => ({ events: group }))
}
