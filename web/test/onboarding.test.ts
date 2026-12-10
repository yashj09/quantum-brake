import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomBytes } from 'node:crypto'
import { parseEther, zeroAddress, zeroHash, type Address, type Hash } from 'viem'
import { agentKey, createAgentHandler } from '../api/agent.ts'
import { createSponsorHandler, sponsorOnChain } from '../api/sponsor.ts'
import { aevum } from '@quantum-brake/brake-sdk'

const account = '0x0000000000000000000000000000000000000001' as Address
const guardian = '0x0000000000000000000000000000000000000002' as Address
const merchant = '0x0000000000000000000000000000000000000003' as Address
const hash = (digit: string) => `0x${digit.repeat(64)}` as Hash
const ownerKeyHash = hash('a')
const post = (path: string, body: object) =>
  new Request(`http://localhost/api/${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

type Sponsor = ReturnType<typeof sponsorOnChain>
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
      state.block++
      return tx
    },
    confirm: async () => state.block,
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
  assert.equal((await createSponsorHandler(client)(request())).status, 202)
  assert.equal((await createSponsorHandler(client)(request())).status, 202)
  assert.equal((await createSponsorHandler(client)(request())).status, 503)
  assert.deepEqual(writes, ['created', 'deposited'])
  client.write = originalWrite
  const completed = await createSponsorHandler(client)(request())
  assert.deepEqual(await completed.json(), {
    account, status: 'ready', transactions: { created: hash('1'), deposited: hash('2'), funded: hash('3') },
  })
  const replay = await createSponsorHandler(client)(request())
  assert.deepEqual(await replay.json(), {
    account, status: 'ready', transactions: { created: hash('1'), deposited: hash('2'), funded: hash('3') },
  })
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
    send: async (_, session, { payee, amount }) => {
      assert.equal(session.address, signer.address)
      assert.equal(payee, merchant)
      assert.equal(amount, 10_000n)
      calls++
      return { userOpHash: hash('5') }
    },
    confirm: async (_, ref) => {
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

test('sponsor waits for each receipt block and proof before writing the next step', async () => {
  const { client, writes } = sponsorMock()
  const { inspect } = client
  let reads = 0
  client.inspect = async (address, minBlock) => {
    const snapshot = await inspect(address)
    if (minBlock === undefined) return snapshot
    assert.equal(minBlock, snapshot.block)
    reads++
    // Even a matching proof is insufficient if the response is behind the receipt block.
    if (reads % 3 === 1) return { ...snapshot, block: snapshot.block - 1n }
    if (reads % 3 === 2) return { exists: true, block: snapshot.block }
    return snapshot
  }
  const handle = createSponsorHandler(client)
  const request = () => post('sponsor', { ownerKeyHash, guardian })
  assert.equal((await handle(request())).status, 202)
  assert.equal((await handle(request())).status, 202)
  const response = await handle(request())
  assert.deepEqual(await response.json(), {
    account, status: 'ready', transactions: { created: hash('1'), deposited: hash('2'), funded: hash('3') },
  })
  assert.equal(reads, 9)
  assert.deepEqual(writes, ['created', 'deposited', 'funded'])
})

test('sponsor returns pending for an in-flight write and a receipt timeout, then resumes without charging polls', async () => {
  const { client, state, writes } = sponsorMock()
  const { write, confirm } = client
  let firstWait = true
  let mined = false
  let waiting!: () => void
  let release!: () => void
  const started = new Promise<void>((resolve) => { waiting = resolve })
  const held = new Promise<void>((resolve) => { release = resolve })
  client.write = async (step, ...args) => {
    if (step !== 'created') return write(step, ...args)
    writes.push(step)
    return hash('1')
  }
  client.confirm = async (tx, timeout) => {
    assert.ok(timeout > 0 && timeout <= 35_000)
    if (tx !== hash('1')) return confirm(tx, timeout)
    if (firstWait) {
      firstWait = false
      waiting()
      await held
    }
    return mined ? state.block : undefined
  }
  const handle = createSponsorHandler(client)
  const request = () => post('sponsor', { ownerKeyHash, guardian })
  const initial = handle(request())
  await started
  const pending = { account, status: 'pending', step: 'created', transactions: {}, retryAfterMs: 2_000 }
  const concurrent = await handle(request())
  assert.equal(concurrent.status, 202)
  assert.deepEqual(await concurrent.json(), pending)
  release()
  const timedOut = await initial
  assert.equal(timedOut.status, 202)
  assert.deepEqual(await timedOut.json(), pending)
  for (let i = 0; i < 15; i++) assert.equal((await handle(request())).status, 202)
  assert.deepEqual(writes, ['created'])
  mined = true
  Object.assign(state, { exists: true, created: hash('1'), block: 2n })
  assert.equal((await handle(request())).status, 202)
  assert.equal((await handle(request())).status, 200)
  assert.deepEqual(writes, ['created', 'deposited', 'funded'])
})

test('sponsor returns pending when the chain reports another sponsor nonce in flight', async () => {
  const { client } = sponsorMock()
  client.write = async () => undefined
  client.confirm = async () => assert.fail('Cannot confirm without a hash')
  const response = await createSponsorHandler(client)(post('sponsor', { ownerKeyHash, guardian }))
  assert.equal(response.status, 202)
  assert.equal((await response.json()).step, 'created')
})

test('agent resumes a pending UserOp on a fresh instance and checks the ledger before the bundler', async () => {
  const master = randomBytes(32).toString('hex')
  const signer = agentKey(master, account)
  let sends = 0
  let checks = 0
  let paid = false
  const result = { outcome: 'Paid', tx: hash('7') } as const
  const agent = {
    allowance: async () => signer.address,
    receipt: async () => {
      checks++
      if (paid) return result
    },
    send: async () => {
      sends++
      return { userOpHash: hash('6') }
    },
    confirm: async (_: Address, __: Hash, submission: { userOpHash: Hash }, timeout?: number) => {
      assert.equal(submission.userOpHash, hash('6'))
      assert.ok(checks > 0)
      if (checks === 1) assert.ok(timeout && timeout <= 35_000)
      else assert.equal(timeout, undefined)
      if (checks === 3) return result
    },
  }
  const body = { account, step: 'basic' }
  const initial = await createAgentHandler(agent, master, merchant)(post('agent', body))
  assert.equal(initial.status, 202)
  const { userOpHash, ref } = await initial.json()
  assert.equal(userOpHash, hash('6'))
  const handle = createAgentHandler(agent, master, merchant)
  const request = () => post('agent', { ...body, userOpHash })
  assert.equal((await handle(request())).status, 202)
  assert.deepEqual(await (await handle(request())).json(), { ...result, ref })
  paid = true
  assert.deepEqual(await (await handle(request())).json(), { ...result, ref })
  assert.equal(sends, 1)
})
