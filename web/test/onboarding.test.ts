import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomBytes } from 'node:crypto'
import { parseEther, zeroAddress, zeroHash, type Address, type Hash } from 'viem'
import { agentKey, createAgentHandler } from '../api/agent.ts'
import { createSponsorHandler } from '../api/sponsor.ts'
import { aevum } from '@quantum-brake/brake-sdk'

const account = '0x0000000000000000000000000000000000000001' as Address
const guardian = '0x0000000000000000000000000000000000000002' as Address
const merchant = '0x0000000000000000000000000000000000000003' as Address
const hash = (digit: string) => `0x${digit.repeat(64)}` as Hash
const ownerKeyHash = hash('a')
const post = (path: string, body: object) =>
  new Request(`http://localhost/api/${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

type Sponsor = Parameters<typeof createSponsorHandler>[0]
function sponsorMock(balance = { native: parseEther('1'), tokens: 60_000n }) {
  const writes: string[] = []
  const state: Awaited<ReturnType<Sponsor['inspect']>> = { exists: false, block: 1n }
  const client: Sponsor = {
    chainId: async () => aevum.id,
    predict: async () => account,
    inspect: async () => ({ ...state }),
    balances: async () => balance,
    write: async (step) => {
      const tx = hash(String(writes.push(step)))
      state.exists = true
      state[step] = tx
      return tx
    },
  }
  return { state, client, writes }
}

test('sponsor validates input before chain access and sends no-store responses', async () => {
  const { client } = sponsorMock()
  const handle = createSponsorHandler({ ...client, chainId: () => assert.fail('Invalid body reached chain') })
  for (const body of [
    { ownerKeyHash: 'garbage', guardian }, { ownerKeyHash, guardian: zeroAddress }, { ownerKeyHash: zeroHash, guardian },
    { ownerKeyHash, guardian, safe: account }, { ownerKeyHash, guardian: 'a'.repeat(1_025) },
  ]) {
    const response = await handle(post('sponsor', body))
    assert.equal(response.status, 400)
    assert.equal(response.headers.get('cache-control'), 'no-store')
  }
  assert.equal((await handle(new Request('http://localhost/api/sponsor'))).status, 405)
})

test('sponsor resumes partial funding across instances and repeated setup never funds twice', async () => {
  const { client, state, writes } = sponsorMock()
  const originalWrite = client.write
  client.write = async (step, ...args) => {
    if (step === 'funded') throw new Error('Temporary RPC failure')
    return originalWrite(step, ...args)
  }
  const request = () => post('sponsor', { ownerKeyHash, guardian })
  assert.equal((await createSponsorHandler(client)(request())).status, 503)
  assert.deepEqual(writes, ['created', 'deposited'])
  client.write = originalWrite
  const completed = await createSponsorHandler(client)(request())
  assert.deepEqual(await completed.json(), {
    account, status: 'ready', transactions: { created: hash('1'), deposited: hash('2'), funded: hash('3') },
  })
  assert.equal((await createSponsorHandler(client)(request())).status, 200)
  delete state.created
  delete state.deposited
  delete state.funded
  const older = await createSponsorHandler(client)(request())
  assert.deepEqual(await older.json(), { account, status: 'existing', transactions: {} })
  assert.deepEqual(writes, ['created', 'deposited', 'funded'])
})

test('sponsor refuses an empty native or token pot before creating an account', async () => {
  for (const balance of [{ native: 0n, tokens: 60_000n }, { native: parseEther('1'), tokens: 59_999n }]) {
    const { client, writes } = sponsorMock(balance)
    const response = await createSponsorHandler(client)(post('sponsor', { ownerKeyHash, guardian }))
    assert.equal(response.status, 503)
    assert.match((await response.json()).reason, /demo pot is empty/)
    assert.deepEqual(writes, [])
  }
})

test('HKDF keys are deterministic, canonical and unique to an account and secret', async () => {
  const master = randomBytes(32).toString('hex')
  const signer = agentKey(master, account)
  assert.equal(agentKey(master, account).address, signer.address)
  const lower = '0x000000000000000000000000000000000000dead' as Address
  const checksum = '0x000000000000000000000000000000000000dEaD' as Address
  assert.equal(agentKey(master, lower).address, agentKey(master, checksum).address)
  assert.notEqual(agentKey(master, guardian).address, signer.address)
  assert.notEqual(agentKey(master + 'different', account).address, signer.address)
  assert.match(await signer.signMessage({ message: 'determinism' }), /^0x[0-9a-f]{130}$/)
})

test('agent validates requests and opt-in before paying, then replays a deterministic receipt', async () => {
  const master = randomBytes(32).toString('hex')
  const signer = agentKey(master, account)
  let allowed = false
  let calls = 0
  const stored = new Map<Hash, { outcome: 'Paid'; tx: Hash }>()
  const handle = createAgentHandler({
    allowance: async () => allowed ? signer.address : guardian,
    receipt: async (_, ref) => stored.get(ref),
    pay: async (_, session, { ref, payee, amount }) => {
      assert.equal(session.address, signer.address)
      assert.equal(payee, merchant)
      assert.equal(amount, 10_000n)
      calls++
      const result = { outcome: 'Paid', tx: hash('4') } as const
      stored.set(ref, result)
      return result
    },
  }, master, merchant)
  const get = (query: string) => handle(new Request(`http://localhost/api/agent?${query}`))
  assert.equal((await get(`account=${account}&account=${account}`)).status, 400)
  const discovery = await get(`account=${account}`)
  assert.equal(discovery.headers.get('cache-control'), 'no-store')
  assert.deepEqual(await discovery.json(), {
    sessionKey: signer.address, merchant, prices: { basic: '10000', full: '50000' },
  })
  const pay = (step: unknown) => handle(post('agent', { account, step }))
  assert.equal((await pay('arbitrary')).status, 400)
  assert.equal((await pay('basic')).status, 403)
  assert.equal(calls, 0)
  allowed = true
  assert.equal((await pay('basic')).status, 200)
  const replay = await pay('basic')
  assert.deepEqual(await replay.json(), { outcome: 'Paid', tx: hash('4'), ref: [...stored.keys()][0] })
  assert.equal(calls, 1)
})
