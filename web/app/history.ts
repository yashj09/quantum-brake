import type { Address, Hex } from 'viem'
import { decodeActivity, mergeActivity, type Activity, type RawLog } from './activity.ts'
import { accountContract, client } from './network.ts'

type Cursor = Record<string, string | number>
type ExplorerLog = {
  block_number: number | string; index: number | string; transaction_hash: Hex
  block_timestamp?: string; topics: (Hex | null)[]; data: Hex
}

function normalize(log: ExplorerLog): RawLog {
  const time = log.block_timestamp ? Date.parse(log.block_timestamp) / 1000 : undefined
  return {
    block: BigInt(log.block_number), index: Number(log.index), tx: log.transaction_hash,
    topics: log.topics.filter((topic): topic is Hex => topic !== null), data: log.data,
    time: Number.isFinite(time) ? time : undefined,
  }
}

export class History {
  events: Activity[] = []
  cursor: Cursor | null | undefined
  #tip?: bigint
  #times = new Map<bigint, number>()
  #payments = new Map<bigint, { amount: bigint; payee: Address }>()
  #address: Address

  constructor(address: Address) { this.#address = address }

  #merge(items: RawLog[], previous = this.events) {
    const decoded = items.map(decodeActivity).filter((event): event is Activity => event !== undefined)
    this.events = mergeActivity(previous, decoded)
  }

  async fillDetails() {
    const blocks = [...new Set(this.events.filter((item) => item.time === undefined).slice(0, 12).map((item) => item.block))]
    const queued = new Set(this.events.filter((event) => event.kind === 'Queued').map((event) => event.id))
    const missingPayments = this.events.flatMap((item) =>
      item.id !== undefined && !queued.has(item.id) && !this.#payments.has(item.id) ? [item.id] : []).slice(0, 12)
    await Promise.allSettled([
      ...blocks.filter((block) => !this.#times.has(block)).map(async (blockNumber) => {
        this.#times.set(blockNumber, Number((await client.getBlock({ blockNumber })).timestamp))
      }),
      ...missingPayments.map(async (id) => {
        const { payee, amount, status } = await client.readContract({
          ...accountContract(this.#address), functionName: 'pendingOf', args: [id],
        })
        if (status) this.#payments.set(id, { payee, amount })
      }),
    ])
    this.events = this.events.map((item) => ({
      ...item,
      ...(item.id === undefined ? undefined : this.#payments.get(item.id)),
      time: item.time ?? this.#times.get(item.block),
    }))
  }

  async older() {
    if (this.cursor === null) return
    const query = new URLSearchParams({ account: this.#address })
    for (const [key, value] of Object.entries(this.cursor ?? {})) query.set(key, String(value))
    const response = await fetch(`/api/history/?${query}`, { cache: 'no-store', signal: AbortSignal.timeout(18_000) })
    if (!response.ok) throw new Error('Could not load older activity')
    const page = await response.json() as { items: ExplorerLog[]; next_page_params: Cursor | null }
    this.#merge(page.items.map(normalize))
    this.cursor = page.next_page_params ?? null
  }

  async poll(tip: bigint, force = false) {
    if (!force && this.#tip === tip) return
    if (this.#tip !== undefined && this.#tip > tip) this.#tip = undefined
    // Overlap recent blocks to catch short reorgs and fill a possible indexing lag.
    let from = this.#tip === undefined ? (tip > 999n ? tip - 999n : 0n) : (this.#tip > 5n ? this.#tip - 5n : 0n)
    while (from <= tip) {
      const to = from + 999n < tip ? from + 999n : tip
      const logs = await client.getLogs({ address: this.#address, fromBlock: from, toBlock: to })
      const present = new Set(logs.map((log) => `${log.blockNumber}:${log.logIndex}:${log.transactionHash}`))
      const previous = this.events.filter((item) => item.block < from || item.block > to
        || present.has(`${item.block}:${item.index}:${item.tx}`))
      this.#merge(logs.map((log) => ({
        block: log.blockNumber, index: log.logIndex, tx: log.transactionHash, topics: log.topics, data: log.data,
      })), previous)
      this.#tip = to
      from = to + 1n
    }
  }
}
