import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer as createTcpServer } from 'node:net'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js'
import {
  AEVUM_TUSD8, aevum, brakeAccountAbi, brakeAccountFactoryAbi, submitOwnerCall, toOwnerAccount,
} from '@quantum-brake/brake-sdk'
import { chooseLeaf, generateKey, sign } from '@quantum-brake/lms'
import {
  type Address, bytesToHex, createPublicClient, createWalletClient, encodeFunctionData, hexToBytes, http, keccak256,
  parseEther, zeroHash,
} from 'viem'
import { generatePrivateKey, mnemonicToAccount, privateKeyToAccount } from 'viem/accounts'
import { entryPoint07Abi, entryPoint07Address } from 'viem/account-abstraction'
import deployment from '../../../deployments/44005.json' with { type: 'json' }
import { mintOnFork } from '../../brake-sdk/scripts/fork-fixture.ts'
import { createReportHandler } from '../../../web/api/report.ts'
import { serveApi } from '../../../web/scripts/serve-api.ts'

const reserved = createTcpServer().listen(0, '127.0.0.1')
await once(reserved, 'listening')
const bound = reserved.address()
assert.ok(bound && typeof bound !== 'string')
const { port } = bound
reserved.close()
await once(reserved, 'close')

const rpcUrl = `http://127.0.0.1:${port}`
const anvil = spawn('anvil', [
  '--host', '127.0.0.1', '--port', String(port), '--chain-id', String(aevum.id), '--hardfork', 'shanghai',
  '--fork-url', aevum.rpcUrls.default.http[0], '--silent',
], { stdio: ['ignore', 'ignore', 'inherit'] })
const stopAnvil = () => { anvil.kill() }
process.on('exit', stopAnvil)
let spawnError: Error | undefined
anvil.on('error', (error) => { spawnError = error })

const mcp = new Client({ name: 'quantum-brake-fork-test', version: '0.0.0' })
let api: ReturnType<typeof serveApi> | undefined

try {
  const probe = createPublicClient({ transport: http(rpcUrl, { timeout: 500, retryCount: 0 }) })
  for (let attempt = 0; ; attempt++) {
    if (spawnError) throw spawnError
    assert.equal(anvil.exitCode, null, 'Anvil exited before the fork was ready')
    const version = await probe.request({ method: 'web3_clientVersion' }).catch(() => '')
    if (version.startsWith('anvil/')) break
    assert.ok(attempt < 80, 'Local anvil fork did not start')
    await sleep(250)
  }

  const transport = http(rpcUrl, { timeout: 15_000 })
  const publicClient = createPublicClient({ chain: aevum, transport })
  assert.equal(await publicClient.getChainId(), aevum.id)
  const relayer = mnemonicToAccount('test test test test test test test test test test test junk')
  const relayerKey = relayer.getHdKey().privateKey
  assert.ok(relayerKey)
  const wallet = createWalletClient({ chain: aevum, transport, account: relayer })
  const shop = relayer.address
  const stranger = privateKeyToAccount(generatePrivateKey()).address
  const sessionPrivateKey = generatePrivateKey()
  const sessionKey = privateKeyToAccount(sessionPrivateKey)
  const ownerKey = generateKey()
  const publicKey = bytesToHex(ownerKey.publicKey)
  const args = [keccak256(publicKey), shop, shop, 604_800, zeroHash] as const
  const factory = { address: deployment.contracts.BrakeAccountFactory.address as Address, abi: brakeAccountFactoryAbi }
  const address = await publicClient.readContract({ ...factory, functionName: 'getAddress', args })
  const creation = await wallet.writeContract({ ...factory, functionName: 'createAccount', args })
  assert.equal((await publicClient.waitForTransactionReceipt({ hash: creation })).status, 'success')
  await mintOnFork({ rpcUrl, token: AEVUM_TUSD8, to: address, amount: 2_000_000n })
  const deposit = await wallet.writeContract({
    address: entryPoint07Address, abi: entryPoint07Abi, functionName: 'depositTo',
    args: [address], value: parseEther('0.02'),
  })
  assert.equal((await publicClient.waitForTransactionReceipt({ hash: deposit })).status, 'success')

  const owner = await toOwnerAccount({
    client: publicClient, address, publicKey,
    async signLms(hash) {
      const bitmap = await publicClient.readContract({ address, abi: brakeAccountAbi, functionName: 'leafBitmap' })
      const leaf = chooseLeaf(ownerKey.state.nextLeaf, (i) => Boolean(bitmap[i >> 8]! & (1n << BigInt(i & 255))))
      assert.notEqual(leaf, null)
      ownerKey.state.nextLeaf = leaf! + 1
      return bytesToHex(sign(ownerKey.state, leaf!, hexToBytes(hash)))
    },
  })
  const setup = await submitOwnerCall({
    client: publicClient, account: owner, submitter: { mode: 'self', relayer: wallet },
    data: encodeFunctionData({
      abi: brakeAccountAbi, functionName: 'setAllowance',
      args: [{
        sessionKey: sessionKey.address, validUntil: Number((await publicClient.getBlock()).timestamp + 3600n),
        perPaymentCap: 250_000n, dailyCap: 2_000_000n, maxBlockedPerDay: 3,
      }, [shop], []],
    }),
  })
  assert.ok(setup.success)

  api = serveApi({ report: createReportHandler(publicClient, shop) }).listen(0, '127.0.0.1')
  await once(api, 'listening')
  const apiAddress = api.address()
  assert.ok(apiAddress && typeof apiAddress !== 'string')
  const reportUrl = `http://127.0.0.1:${apiAddress.port}/api/report?account=${address}&tier=`

  await mcp.connect(new StdioClientTransport({
    command: process.execPath,
    args: [fileURLToPath(new URL('../src/index.ts', import.meta.url))],
    env: {
      BRAKE_ACCOUNT: address, BRAKE_SESSION_KEY: sessionPrivateKey, RPC_URL: rpcUrl,
      SUBMIT_MODE: 'self', RELAYER_PRIVATE_KEY: bytesToHex(relayerKey),
    },
  }))
  const tools = await mcp.listTools()
  assert.deepEqual(tools.tools.map(({ name }) => name).sort(), ['buy', 'get_allowance', 'get_receipt', 'pay'])
  async function call(name: string, args: Record<string, unknown> = {}) {
    const response = CallToolResultSchema.parse(
      await mcp.callTool({ name, arguments: args }, CallToolResultSchema, { timeout: 45_000 }),
    )
    assert.ok(!response.isError && response.structuredContent, JSON.stringify(response.content))
    assert.ok(response.content.some((entry) => entry.type === 'text'))
    return response.structuredContent
  }

  const order = { to: shop, amount: '0.05', reason: 'shop purchase', idempotencyKey: 'fork-shop' }
  const paid = await call('pay', order)
  assert.equal(paid.outcome, 'paid')
  assert.match(String(paid.txHash), /^0x[0-9a-f]{64}$/)
  assert.deepEqual(await call('pay', order), paid)
  console.log(`pay shop: paid ${paid.txHash} (same receipt on retry)`)

  const blocked = await call('pay', { to: stranger, amount: '0.05', reason: 'unapproved recipient' })
  assert.equal(blocked.outcome, 'blocked')
  assert.equal(blocked.reason, 'NotAllowlisted')
  assert.match(String(blocked.txHash), /^0x[0-9a-f]{64}$/)
  console.log(`pay stranger: blocked ${blocked.reason} ${blocked.txHash}`)

  const queued = await call('pay', { to: shop, amount: '0.50', reason: 'larger purchase' })
  assert.equal(queued.outcome, 'queued')
  assert.equal(queued.reason, 'OverPerPayment')
  assert.match(String(queued.txHash), /^0x[0-9a-f]{64}$/)
  assert.ok(queued.pendingId)
  const approveUrl = new URL(String(queued.approveUrl))
  assert.equal(approveUrl.searchParams.get('account'), address)
  assert.equal(approveUrl.searchParams.get('pending'), queued.pendingId)
  console.log(`pay over cap: queued #${queued.pendingId} ${queued.txHash}`)

  const allowance = await call('get_allowance')
  assert.equal(allowance.spentToday, '0.05')
  assert.equal(allowance.availableToday, '1.95')
  assert.equal(allowance.tokenBalance, '1.95')
  assert.equal(allowance.openPendingCount, 1)
  console.log(`get_allowance: ${allowance.spentToday} spent, ${allowance.availableToday} available, ${allowance.openPendingCount} open`)

  const basic = await call('buy', { url: reportUrl + 'basic' })
  assert.equal(basic.outcome, 'paid')
  assert.equal(basic.delivered, true)
  assert.equal(JSON.parse(String(basic.body)).settlementTx, basic.txHash)
  assert.deepEqual(await call('buy', { url: reportUrl + 'basic' }), basic)
  console.log(`buy basic: delivered ${basic.txHash} (same delivery on retry)`)

  const fullUrl = reportUrl + 'full'
  const full = await call('buy', { url: fullUrl })
  assert.equal(full.outcome, 'queued')
  assert.equal(new URL(String(full.approveUrl)).searchParams.get('pending'), full.pendingId)
  assert.equal((await fetch(`${fullUrl}&tx=${full.txHash}`)).status, 409)
  assert.equal((await fetch(`${fullUrl}&ref=${full.ref}`)).status, 402)
  console.log(`buy full: queued #${full.pendingId} ${full.txHash}`)

  const approved = await submitOwnerCall({
    client: publicClient, account: owner, submitter: { mode: 'self', relayer: wallet },
    data: encodeFunctionData({
      abi: brakeAccountAbi, functionName: 'approvePending', args: [BigInt(String(full.pendingId)), shop, 500_000n],
    }),
  })
  assert.ok(approved.success)
  const receipt = await call('get_receipt', { ref: full.ref })
  assert.equal(receipt.outcome, 'paid')
  assert.equal(receipt.initialOutcome, 'queued')
  assert.equal(receipt.pendingStatus, 'approved')
  assert.equal(receipt.txHash, approved.transactionHash)
  const delivery = await call('buy', { url: fullUrl })
  assert.equal(delivery.delivered, true)
  assert.equal(delivery.txHash, approved.transactionHash)
  const report = JSON.parse(String(delivery.body))
  assert.equal(report.byOwner, true)
  assert.equal(report.report.blocks.length, 5)
  const byRef = await fetch(`${fullUrl}&ref=${full.ref}`)
  assert.equal(byRef.status, 200)
  assert.deepEqual(await byRef.json(), report)
  console.log(`buy full after owner approval: delivered by tx and ref ${approved.transactionHash}`)
} finally {
  try {
    await mcp.close()
  } finally {
    api?.closeAllConnections()
    api?.close()
    if (anvil.exitCode === null && anvil.signalCode === null && !spawnError) {
      const closed = once(anvil, 'close')
      stopAnvil()
      await closed
    }
    process.off('exit', stopAnvil)
  }
}
