import assert from 'node:assert/strict'
import { test } from 'node:test'
import { brakeAccountAbi } from '@quantum-brake/brake-sdk'
import { encodeEventTopics, encodeAbiParameters, parseAbiParameters, type Hex } from 'viem'
import { decodeActivity, mergeActivity, reasonText, type RawLog } from '../app/activity.ts'

const payee = '0x0000000000000000000000000000000000000002'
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
