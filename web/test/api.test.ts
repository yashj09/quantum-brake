import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AEVUM_TUSD8, aevum, brakeAccountAbi, paymentRef } from '@quantum-brake/brake-sdk'
import { type Address, encodeAbiParameters, encodeEventTopics, erc20Abi, parseAbiParameters, type PublicClient } from 'viem'
import { createRelayHandler } from '../api/relay.ts'
import { createReportHandler } from '../api/report.ts'

const account = '0x0000000000000000000000000000000000000001'
const payee = '0x0000000000000000000000000000000000000002'
const otherAccount = '0x0000000000000000000000000000000000000003'
const tx = '0x' + '1'.repeat(64)
const order = { chainId: aevum.id, account, token: AEVUM_TUSD8, payee, amount: 50000n, item: 'aevum-health/v1/summary' } as const
const ref = paymentRef(order)
const paid = {
  address: account, topics: encodeEventTopics({ abi: brakeAccountAbi, eventName: 'PaymentPaid', args: { ref, payee } }),
  data: encodeAbiParameters(parseAbiParameters('uint256, bool'), [order.amount, true]),
}
const transfer = {
  address: AEVUM_TUSD8,
  topics: encodeEventTopics({ abi: erc20Abi, eventName: 'Transfer', args: { from: account, to: payee } }),
  data: encodeAbiParameters(parseAbiParameters('uint256'), [order.amount]),
}
const requestReport = (extra = '', address: Address = account) =>
  new Request(`http://local.test/api/report?account=${address}&tier=basic${extra}`)

function provider({ logs = [paid, transfer], pendingStatus = 2, staleReceipt = false } = {}) {
  let reads = 0
  const client = {
    getTransactionReceipt: async () => {
      if (++reads === 1 && staleReceipt) throw new Error('Receipt unavailable on this node')
      return { status: 'success', logs, blockNumber: 456n }
    },
    getBlock: async () => ({ number: 456n, timestamp: 12345678n, transactions: [tx], gasUsed: 50000n }),
    readContract: async ({ functionName }: { functionName: string }) => functionName === 'receiptOf'
      ? [2, 7n] : { status: pendingStatus },
    getBlockNumber: async () => 456n,
    getLogs: async () => [{ transactionHash: tx }],
  } as unknown as PublicClient
  return createReportHandler(client, payee)
}

test('report returns a 402 quote with base-unit amount and bound ref', async () => {
  const response = await provider()(requestReport())
  assert.equal(response.status, 402)
  assert.deepEqual(await response.json(), { ...order, amount: '50000', ref })
  assert.equal((await provider()(new Request('http://local.test/api/report?tier=basic'))).status, 400)
})

test('report refuses wrong account, wrong ref, malformed hash and a settlement without transfer', async () => {
  for (const request of [
    requestReport(`&tx=${tx}`, otherAccount),
    requestReport(`&ref=${tx}`),
    requestReport('&tx=xyz'),
  ]) assert.equal((await provider()(request)).status, 409)
  const unsettled = await provider({ logs: [paid] })(requestReport(`&tx=${tx}`))
  assert.equal(unsettled.status, 409)
  assert.equal((await unsettled.json()).reason, 'TransferMismatch')
  assert.equal((await provider({ pendingStatus: 1 })(requestReport(`&ref=${ref}`))).status, 402)
})

test('paid transaction replay and ref-only lookup return the same settlement snapshot', async () => {
  const handler = provider()
  const first = await handler(requestReport(`&tx=${tx}`))
  assert.equal(first.status, 200)
  const delivery = await first.json()
  assert.equal(delivery.byOwner, true)
  assert.equal(delivery.report.settlementBlock, '456')
  assert.deepEqual(await (await handler(requestReport(`&tx=${tx}`))).json(), delivery)
  assert.deepEqual(await (await handler(requestReport(`&ref=${ref}`))).json(), delivery)
})

test('report retries a transaction receipt that is still propagating', async () => {
  const response = await provider({ staleReceipt: true })(requestReport(`&tx=${tx}`))
  assert.equal(response.status, 200)
  assert.equal((await response.json()).settlementTx, tx)
})

test('relay forwards only allowed single requests to a configured upstream and caps bodies', async () => {
  const sent: unknown[] = []
  const relay = createRelayHandler({ rpc: 'https://rpc.test', bundler: 'https://bundler.test' }, async (url, init) => {
    sent.push([url, JSON.parse(init?.body as string)])
    return Response.json({ jsonrpc: '2.0', id: 1, result: '0x1' })
  })
  const send = (body: unknown) => relay(new Request('http://local.test/api/relay', { method: 'POST', body: JSON.stringify(body) }))
  const valid = { target: 'rpc', jsonrpc: '2.0', id: 1, method: 'eth_chainId', params: [] }
  assert.equal((await send(valid)).status, 200)
  assert.equal((await send({ ...valid, target: 'bundler', method: 'eth_sendUserOperation' })).status, 200)
  assert.deepEqual(sent, [
    ['https://rpc.test', { jsonrpc: '2.0', id: 1, method: 'eth_chainId', params: [] }],
    ['https://bundler.test', { jsonrpc: '2.0', id: 1, method: 'eth_sendUserOperation', params: [] }],
  ])
  assert.equal((await send({ ...valid, method: 'eth_sendRawTransaction' })).status, 403)
  assert.equal((await send({ ...valid, target: 'https://arbitrary.test' })).status, 400)
  assert.equal((await send([valid])).status, 400)
  assert.equal((await send({ ...valid, params: ['x'.repeat(65536)] })).status, 413)
  assert.equal(sent.length, 2)
})
