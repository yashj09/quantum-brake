import assert from 'node:assert/strict'
import { test } from 'node:test'
import { brakeAccountAbi } from '@quantum-brake/brake-sdk'
import { encodeEventTopics, encodeAbiParameters, parseAbiParameters, type Hex } from 'viem'
import { decodeActivity, groupActivity, mergeActivity, reasonText, type Activity, type RawLog } from '../app/activity.ts'

const payee = '0x0000000000000000000000000000000000000002' as const
const ref = `0x${'ab'.repeat(32)}` as const
const concreteTopics = (topics: ReturnType<typeof encodeEventTopics>) =>
  topics.filter((topic): topic is Hex => typeof topic === 'string')
const source = { block: 12n, index: 7, tx: `0x${'22'.repeat(32)}` as const, time: 100 }
const raw: RawLog = {
  ...source,
  topics: concreteTopics(encodeEventTopics({ abi: brakeAccountAbi, eventName: 'PaymentQueued', args: { ref, payee, id: 2n } })),
  data: encodeAbiParameters(parseAbiParameters('uint256, uint8'), [500000n, 1]),
}

test('decodes queued payments, declines and freezes with the SDK ABI', () => {
  assert.deepEqual(decodeActivity(raw), {
    ...source, kind: 'Queued', id: 2n, amount: 500000n, payee, reason: 'over your per-payment limit',
  })
  assert.deepEqual(decodeActivity({
    ...source,
    topics: concreteTopics(encodeEventTopics({ abi: brakeAccountAbi, eventName: 'PendingDeclined', args: { id: 2n } })),
    data: '0x',
  }), { ...source, kind: 'Declined', id: 2n })
  assert.deepEqual(decodeActivity({
    ...source,
    topics: concreteTopics(encodeEventTopics({ abi: brakeAccountAbi, eventName: 'Frozen', args: { by: payee } })),
    data: encodeAbiParameters(parseAbiParameters('uint64'), [200n]),
  }), { ...source, kind: 'Frozen', until: 200n })
  assert.equal(decodeActivity({ ...raw, data: '0x' }), undefined)
})

test('merges overlapping explorer and RPC logs by block and log index', () => {
  const queued = decodeActivity(raw)!
  const newer = { ...queued, block: 13n, index: 0 }
  const prior = { ...queued, index: 6 }
  const merged = mergeActivity([queued, prior], [{ ...queued, time: undefined }, newer])
  assert.deepEqual(merged, [newer, queued, prior])
  assert.deepEqual(mergeActivity(merged, merged), merged)
})

test('maps contract reasons to plain words', () => {
  assert.equal(reasonText('Blocked', 2), 'Not on your shop list')
  assert.equal(reasonText('Blocked', 5), 'The approval list is full')
  assert.equal(reasonText('Queued', 1), 'over your per-payment limit')
  assert.equal(reasonText('Queued', 2), 'over your daily limit')
  assert.equal(reasonText('Queued', 99), 'Reason unavailable')
})

test('groups a queued payment with its approval and the payment it made, newest first', () => {
  const at = (block: bigint, index: number, tx: `0x${string}`) => ({ block, index, tx, time: undefined })
  const approvalTx = `0x${'33'.repeat(32)}` as const
  const events: Activity[] = [
    { ...at(20n, 1, `0x${'44'.repeat(32)}`), kind: 'Frozen' as const, until: 300n },
    { ...at(15n, 2, approvalTx), kind: 'Paid' as const, amount: 50000n, payee },
    { ...at(15n, 1, approvalTx), kind: 'Approved' as const, id: 2n },
    { ...at(14n, 0, `0x${'55'.repeat(32)}`), kind: 'Blocked' as const, amount: 10000n, payee, reason: 'Not on your shop list' },
    { ...at(12n, 7, source.tx), kind: 'Queued' as const, id: 2n, amount: 50000n, payee, reason: 'over your per-payment limit' },
  ]
  assert.deepEqual(groupActivity(events).map(({ events }) => events.map((event) => event.kind)),
    [['Frozen'], ['Paid', 'Approved', 'Queued'], ['Blocked']])
})
