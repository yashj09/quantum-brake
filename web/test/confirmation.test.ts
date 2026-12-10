import assert from 'node:assert/strict'
import { test } from 'node:test'
import { api, ApiError, confirm } from '../app/demo-api.ts'
import { pollFor } from '../server/confirmation.ts'

test('poll retries transient RPC errors and returns the first visible proof', async () => {
  let reads = 0
  const proof = await pollFor(async () => {
    reads++
    if (reads === 1) throw new Error('Block is unavailable')
    if (reads === 3) return 'proof'
  }, 'Proof unavailable', { interval: 1 })
  assert.equal(reads, 3)
  assert.equal(proof, 'proof')
})

test('poll reports a missing proof after exhausting its budget', async () => {
  await assert.rejects(pollFor(async () => undefined, 'Proof unavailable', { budget: 20, interval: 1 }), {
    message: 'Proof unavailable',
  })
})

test('poll fails within its budget even when a read stalls', async () => {
  let reads = 0
  await assert.rejects(pollFor(async () => {
    if (++reads > 1) await new Promise(() => {})
  }, 'Proof unavailable', { budget: 25, interval: 1 }), { message: 'Proof unavailable' })
  assert.equal(reads, 2)
})

test('onboarding resends only retryable requests and caps retries at three', async (t) => {
  const retryTimes: number[] = []
  let notified = 0
  const retry = { onRetry: () => notified++, delay: async (ms: number) => { retryTimes.push(ms) } }
  const setup = { ownerKeyHash: 'owner', guardian: 'guardian' }
  const failures = [
    ['sponsor/', 503, 'Account setup could not confirm. Try again to resume setup.', setup],
    ['agent/', 503, 'The shopping step could not confirm. Retry to check its outcome.', { account: 'account', step: 'full' }],
    ['report/?tx=hash', 409, 'ReceiptUnavailable', undefined],
  ] as const
  for (const [route, status, reason, body] of failures) {
    let calls = 0
    const fetch = t.mock.method(globalThis, 'fetch', async (url: string, options?: RequestInit) => {
      assert.equal(url, `/api/${route}`)
      assert.equal(options?.body, body && JSON.stringify(body))
      return ++calls === 3 ? Response.json({ ready: true }) : Response.json({ reason }, { status })
    })
    assert.deepEqual(await api(route, body, retry), { ready: true })
    assert.equal(calls, 3)
    fetch.mock.restore()
  }
  const fetch = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ reason: 'ReceiptUnavailable' }, { status: 409 }))
  await assert.rejects(api('report/?tx=hash', undefined, retry), { message: 'ReceiptUnavailable', retryable: true })
  assert.equal(fetch.mock.callCount(), 4)
  assert.deepEqual(retryTimes, [750, 1_500, 750, 1_500, 750, 1_500, 750, 1_500, 2_250])
  assert.equal(notified, 9)
})

test('onboarding surfaces permanent errors and an expected unpaid quote immediately', async (t) => {
  const retry = { onRetry: () => assert.fail('Unexpected retry'), allowUnsettled: true }
  for (const [route, status, reason] of [
    ['sponsor/', 503, 'The demo pot is empty.'],
    ['agent/', 403, 'Set an allowance first.'],
    ['report/?ref=hash', 402, 'PaymentUnsettled'],
    ['report/?tx=hash', 409, 'TransferMismatch'],
  ] as const) {
    const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ reason }, { status }))
    await assert.rejects(api(route, undefined, retry), new ApiError(reason, false))
    assert.equal(fetch.mock.callCount(), 1)
    fetch.mock.restore()
  }
})

test('confirmation polls 202, carries the submission hash, and stops at ready', async (t) => {
  let elapsed = 0
  const seen: (string | undefined)[] = []
  const hash = '0x1234'
  const fetch = t.mock.method(globalThis, 'fetch', async (_: string, options?: RequestInit) => {
    seen.push(JSON.parse(String(options?.body)).hash)
    if (seen.length === 3) return Response.json({ status: 'ready' })
    return Response.json({ hash, retryAfterMs: 3_000 }, { status: 202 })
  })
  const body = { step: 'basic' }
  const result = await confirm('agent/', body, (pending: { hash: string; retryAfterMs: number }) =>
    ({ ...body, hash: pending.hash }), {
    now: () => elapsed, delay: async (ms) => { elapsed += ms },
  })
  assert.deepEqual(result, { status: 'ready' })
  assert.deepEqual(seen, [undefined, hash, hash])
  assert.equal(fetch.mock.callCount(), 3)
  assert.equal(elapsed, 6_000)
})

test('confirmation gives up after the polling budget and offers to resume', async (t) => {
  let elapsed = 0
  const fetch = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ status: 'pending', retryAfterMs: 3_000 }, { status: 202 }))
  await assert.rejects(confirm('sponsor/', {}, () => {}, {
    budget: 5_000, now: () => elapsed, delay: async (ms) => { elapsed += ms },
  }), { message: 'The network is still confirming. Try again to resume.', retryable: true })
  assert.equal(fetch.mock.callCount(), 2)
  assert.equal(elapsed, 5_000)
})
