import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AEVUM_TUSD8, aevum, paymentRef } from '@quantum-brake/brake-sdk'
import { type Hash } from 'viem'
import { generatePrivateKey } from 'viem/accounts'
import { readConfig } from '../src/config.ts'
import { agentPaymentRef, buyInput, parseQuote, payInput, paymentResult, refSchema } from '../src/payment.ts'

const account = '0x0000000000000000000000000000000000000001'
const payee = '0x0000000000000000000000000000000000000002'
const tx = `0x${'1'.repeat(64)}` as Hash
const args = { to: payee, amount: '0.05', reason: 'Aevum report' } as const
const app = new URL('https://example.test/app/?source=mcp')

test('validates encodable pay, buy and receipt inputs', () => {
  for (const amount of ['0', '0.000001', '2.000000', (1n << 128n).toString()]) {
    assert.ok(payInput.safeParse({ ...args, amount }).success)
  }
  for (const amount of ['-1', '0.0000001', '1e3', ' 1', 1, (1n << 256n).toString()]) {
    assert.equal(payInput.safeParse({ ...args, amount }).success, false)
  }
  assert.equal(payInput.safeParse({ ...args, to: 'shop' }).success, false)
  assert.equal(payInput.safeParse({ ...args, extra: 'ignored?' }).success, false)
  assert.ok(buyInput.safeParse({ url: 'https://example.test/report' }).success)
  for (const url of ['ftp://example.test/report', 'https://user:password@example.test', 'invalid']) {
    assert.equal(buyInput.safeParse({ url }).success, false)
  }
  assert.ok(refSchema.safeParse(tx).success)
  assert.equal(refSchema.safeParse('0x1').success, false)
})

test('validates startup settings without exposing keys', () => {
  const sessionKey = generatePrivateKey()
  const env = { BRAKE_ACCOUNT: account, BRAKE_SESSION_KEY: sessionKey }
  assert.equal(readConfig(env).submission.mode, 'bundler')
  assert.equal(readConfig({ ...env, SUBMIT_MODE: 'self', RELAYER_PRIVATE_KEY: generatePrivateKey() }).submission.mode, 'self')
  assert.throws(() => readConfig({ ...env, SUBMIT_MODE: 'self' }), /RELAYER_PRIVATE_KEY/)
  assert.throws(() => readConfig({ ...env, RPC_URL: 'file:///tmp/rpc' }), /RPC_URL/)
  assert.throws(() => readConfig({ ...env, BRAKE_SESSION_KEY: 'invalid-credential' }),
    (error: Error) => error.message.includes('BRAKE_SESSION_KEY') && !error.message.includes('invalid-credential'))
})

test('keys make refs stable, while nonces and changed payment details derive new refs', () => {
  const input = { ...args, idempotencyKey: 'retry-a' }
  const ref = agentPaymentRef(account, input, 'nonce-a')
  assert.equal(ref, agentPaymentRef(account, { ...input, amount: '0.050000' }, 'nonce-b'))
  assert.notEqual(ref, agentPaymentRef(account, { ...input, reason: 'Different report' }, 'nonce-a'))
  assert.notEqual(ref, agentPaymentRef(payee, input, 'nonce-a'))
  assert.notEqual(agentPaymentRef(account, args, 'nonce-a'), agentPaymentRef(account, args, 'nonce-b'))
  assert.notEqual(agentPaymentRef(account, args, 'retry-a'), ref)
})

test('parses only a tUSD8 quote that binds this account and exact terms', () => {
  const base = { chainId: aevum.id, account, payee, token: AEVUM_TUSD8, amount: 50000n, item: 'report' } as const
  const ref = paymentRef(base)
  const quote = { ...base, amount: '50000', ref }
  assert.deepEqual(parseQuote(quote, account), { payee, amount: 50000n, ref })
  for (const bad of [{ chainId: 1 }, { token: payee }, { amount: '0.05' }, { amount: '50001' },
    { account: payee }, { ref: tx }, { item: 'other' }]) {
    assert.throws(() => parseQuote({ ...quote, ...bad }, account))
  }
})

test('maps paid, queued and blocked contract outcomes', () => {
  const fields = { payee, amount: 50000n } as const
  const ref = agentPaymentRef(account, args, 'nonce-a')
  const explorerUrl = `https://explorer-test.qday.info/tx/${tx}`
  assert.deepEqual(paymentResult({ ...fields, outcome: 'Paid' }, ref, tx, account, app), {
    outcome: 'paid', ref, txHash: tx, explorerUrl,
  })
  assert.deepEqual(paymentResult({ ...fields, outcome: 'Blocked', reason: 'NotAllowlisted' }, ref, tx, account, app), {
    outcome: 'blocked', reason: 'NotAllowlisted', ref, txHash: tx, explorerUrl,
  })
  assert.deepEqual(paymentResult({ ...fields, outcome: 'Queued', id: 9n, reason: 'OverPerPayment' }, ref, tx, account, app), {
    outcome: 'queued', reason: 'OverPerPayment', pendingId: '9', pendingStatus: 'open', ref, txHash: tx, explorerUrl,
    approveUrl: `https://example.test/app/?source=mcp&account=${account}&pending=9`,
  })
})
