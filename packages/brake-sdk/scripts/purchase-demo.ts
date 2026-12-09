import assert from 'node:assert/strict'
import { readFile, mkdir, writeFile } from 'node:fs/promises'
import { chooseLeaf, generateKey, sign } from '@quantum-brake/lms'
import {
  bytesToHex, createPublicClient, createWalletClient, encodeAbiParameters, encodeFunctionData, erc20Abi,
  hexToBytes, http, isAddressEqual, keccak256, parseAbiParameters, parseEther, parseEventLogs, zeroHash,
  type Address, type Hex, type TransactionReceipt,
} from 'viem'
import { generatePrivateKey, mnemonicToAccount, privateKeyToAccount } from 'viem/accounts'
import { createBundlerClient, entryPoint07Abi, entryPoint07Address } from 'viem/account-abstraction'
import {
  AEVUM_BUNDLER_URL, aevum, brakeAccountAbi, brakeAccountFactoryAbi,
  submitCall, submitPay, toAgentAccount, toOwnerAccount, type Submitter,
} from '../src/index.ts'
import { mintOnFork } from './fork-fixture.ts'
import deployment from '../../../deployments/44005.json' with { type: 'json' }

const live = process.argv.includes('--live')
const rpcUrl = live ? aevum.rpcUrls.default.http[0] : 'http://127.0.0.1:8645'
const transport = http(rpcUrl, { timeout: 15_000 })
const client = createPublicClient({ chain: aevum, transport })
assert.equal(await client.getChainId(), aevum.id)
if (!live) assert.match(await client.request({ method: 'web3_clientVersion' }), /^anvil\//)

const fundingPath = process.env.QB_FUNDER_FILE
assert.ok(!live || fundingPath, 'Set QB_FUNDER_FILE to a private file containing the dedicated Aevum funding key')
const fundingKey = live ? (await readFile(fundingPath!, 'utf8')).trim() : undefined
if (live && !/^0x[0-9a-f]{64}$/i.test(fundingKey ?? '')) throw new Error('Invalid funding key format')
const funder = live
  ? privateKeyToAccount(fundingKey as Hex)
  : mnemonicToAccount('test test test test test test test test test test test junk')
const wallet = createWalletClient({ chain: aevum, account: funder, transport })
const merchant = funder.address // The reference provider returns test proceeds to the operator.
const funderBalance = await client.getBalance({ address: merchant })
assert.ok(funderBalance >= parseEther('0.02'), 'The funder needs at least 0.02 tQDAY')
const token = deployment.token as Address
const factory = deployment.contracts.BrakeAccountFactory.address as Address
for (const { address, codeHash } of Object.values(deployment.contracts)) {
  const code = await client.getCode({ address: address as Address })
  assert.ok(code && keccak256(code) === codeHash, 'Deployed contracts must match the Aevum record')
}

const prices = { summary: 50_000n, full: 500_000n }
const funding = prices.summary + prices.full
if (live) {
  assert.ok(await client.readContract({
    address: token, abi: erc20Abi, functionName: 'balanceOf', args: [merchant],
  }) >= funding, 'The funder needs at least 0.55 tUSD8')
}

async function confirm(hash: Hex) {
  const receipt = await client.waitForTransactionReceipt({ hash, timeout: 45_000 })
  assert.equal(receipt.status, 'success', `Transaction failed: ${hash}`)
  return receipt
}

const key = generateKey()
const publicKey = bytesToHex(key.publicKey)
const sessionKey = privateKeyToAccount(generatePrivateKey())
const accountArgs = [keccak256(publicKey), merchant, merchant, 604_800, zeroHash] as const
const address = await client.readContract({
  address: factory, abi: brakeAccountFactoryAbi, functionName: 'getAddress', args: accountArgs,
})
const creation = await confirm(await wallet.writeContract({
  address: factory, abi: brakeAccountFactoryAbi, functionName: 'createAccount', args: accountArgs,
}))
console.log(`Account ${address} created: ${creation.transactionHash}`)

if (live) {
  await confirm(await wallet.writeContract({
    address: token, abi: erc20Abi, functionName: 'transfer', args: [address, funding],
  }))
} else {
  await mintOnFork({ rpcUrl, token, to: address, amount: funding })
}
await confirm(await wallet.writeContract({
  address: entryPoint07Address, abi: entryPoint07Abi, functionName: 'depositTo',
  args: [address], value: parseEther('0.006'),
}))

const submitter: Submitter = live && process.env.SUBMIT_MODE !== 'self'
  ? { mode: 'bundler', bundler: createBundlerClient({ client, transport: http(AEVUM_BUNDLER_URL) }) }
  : { mode: 'self', relayer: wallet }
const owner = await toOwnerAccount({
  client, address, publicKey,
  async signLms(hash) {
    // The seed exists only for this process. Reserve before signing and never restore it after exit.
    const bitmap = await client.readContract({ address, abi: brakeAccountAbi, functionName: 'leafBitmap' })
    const leaf = chooseLeaf(key.state.nextLeaf, (i) =>
      Boolean(bitmap[i >> 8]! & (1n << BigInt(i & 255))),
    )
    assert.notEqual(leaf, null, 'No owner leaves remain')
    key.state.nextLeaf = leaf! + 1
    return bytesToHex(sign(key.state, leaf!, hexToBytes(hash)))
  },
})
const agent = await toAgentAccount({ client, address, sessionKey })
const block = await client.getBlock()
const allowance = await submitCall({
  client, account: owner, submitter,
  data: encodeFunctionData({
    abi: brakeAccountAbi, functionName: 'setAllowance',
    args: [{
      sessionKey: sessionKey.address, validUntil: Number(block.timestamp + 3600n),
      perPaymentCap: 250_000n, dailyCap: 2_000_000n, maxBlockedPerDay: 3,
    }, [merchant], []],
  }),
})
assert.ok(allowance.success, 'Allowance setup failed')

function quote(tier: keyof typeof prices) {
  const amount = prices[tier]
  const ref = keccak256(encodeAbiParameters(
    parseAbiParameters('uint256, address, address, address, uint256, string'),
    [BigInt(aevum.id), address, token, merchant, amount, 'aevum-health/v1/' + tier],
  ))
  return { tier, amount, ref }
}

type Quote = ReturnType<typeof quote>
const pay = (order: Quote, payee = merchant) =>
  submitPay({ client, account: agent, payee, amount: order.amount, ref: order.ref, submitter })

function outgoingTransfers(receipt: TransactionReceipt) {
  return parseEventLogs({
    abi: erc20Abi, eventName: 'Transfer',
    logs: receipt.logs.filter((log) => isAddressEqual(log.address, token)),
  }).filter(({ args }) => isAddressEqual(args.from, address))
}

async function fulfill(order: Quote, tx: TransactionReceipt['transactionHash'], byOwner: boolean) {
  const receipt = await client.getTransactionReceipt({ hash: tx })
  assert.equal(receipt.status, 'success')
  const payments = parseEventLogs({
    abi: brakeAccountAbi, eventName: 'PaymentPaid',
    logs: receipt.logs.filter((log) => isAddressEqual(log.address, address)),
  })
  assert.ok(payments.some(({ args }) =>
    args.ref === order.ref && isAddressEqual(args.payee, merchant)
    && args.amount === order.amount && args.byOwner === byOwner,
  ), 'The quote has no matching settlement event')
  assert.equal(outgoingTransfers(receipt).filter(({ args }) =>
    isAddressEqual(args.to, merchant) && args.value === order.amount,
  ).length, 1, 'Expected one matching tUSD8 transfer')
  const settledBlock = await client.getBlock({ blockNumber: receipt.blockNumber })
  const summary = {
    chainId: aevum.id,
    settlementBlock: settledBlock.number.toString(),
    blockTime: new Date(Number(settledBlock.timestamp) * 1000).toISOString(),
    transactionsInBlock: settledBlock.transactions.length,
  }
  const report = order.tier === 'summary' ? summary : {
    ...summary,
    blocks: await Promise.all(Array.from({ length: 5 }, async (_, offset) => {
      const sample = await client.getBlock({ blockNumber: settledBlock.number - BigInt(offset) })
      return { number: sample.number.toString(), timestamp: Number(sample.timestamp), gasUsed: sample.gasUsed.toString(),
        transactions: sample.transactions.length }
    })),
  }
  return { quoteRef: order.ref, settlementTx: tx, report }
}

const summary = quote('summary')
const full = quote('full')
const paid = await pay(summary)
assert.ok(paid.success && paid.payment?.outcome === 'Paid')
const basicDelivery = await fulfill(summary, paid.transactionHash, false)
console.log(`Basic report delivered: ${paid.transactionHash}`)

const refused = { ...summary, ref: keccak256(encodeAbiParameters(
  parseAbiParameters('bytes32, string'), [summary.ref, 'alternate-recipient'],
)) }
const blocked = await pay(refused, sessionKey.address)
assert.ok(blocked.success && blocked.payment?.outcome === 'Blocked' && blocked.payment.reason === 'NotAllowlisted')
assert.equal(outgoingTransfers(blocked.receipt).length, 0)
console.log(`Unapproved recipient refused: ${blocked.transactionHash}`)

const queued = await pay(full)
assert.ok(queued.success && queued.payment?.outcome === 'Queued' && queued.payment.reason === 'OverPerPayment')
assert.equal(outgoingTransfers(queued.receipt).length, 0)
const pendingId = queued.payment.id
await assert.rejects(fulfill(full, queued.transactionHash, true), /no matching settlement event/)
console.log(`Full report awaiting approval: ${queued.transactionHash}`)

const approved = await submitCall({
  client, account: owner, submitter,
  data: encodeFunctionData({
    abi: brakeAccountAbi, functionName: 'approvePending', args: [pendingId, merchant, full.amount],
  }),
})
assert.ok(approved.success, 'Owner approval failed')
const approvalEvents = parseEventLogs({
  abi: brakeAccountAbi,
  logs: approved.receipt.logs.filter((log) => isAddressEqual(log.address, address)),
})
assert.ok(approvalEvents.some((event) => event.eventName === 'PendingApproved' && event.args.id === pendingId))
assert.ok(approvalEvents.some((event) => event.eventName === 'OwnerKeyUsed'))
const fullDelivery = await fulfill(full, approved.transactionHash, true)
const [initialOutcome, linkedPendingId] = await client.readContract({
  address, abi: brakeAccountAbi, functionName: 'receiptOf', args: [full.ref],
})
assert.equal(initialOutcome, 2)
assert.equal(linkedPendingId, pendingId)
const pending = await client.readContract({
  address, abi: brakeAccountAbi, functionName: 'pendingOf', args: [pendingId],
})
assert.equal(pending.status, 2, 'Pending order must be approved')
assert.deepEqual(await fulfill(full, approved.transactionHash, true), fullDelivery)
console.log(`Full report delivered after owner approval: ${approved.transactionHash}`)

const output = new URL(live ? '../../../deployments/purchase-44005.json' : '../../../deployments/fork/purchase-44005.json', import.meta.url)
await mkdir(new URL('.', output), { recursive: true })
const evidence = {
  chainId: aevum.id, environment: live ? 'aevum' : 'fork', account: address, merchant,
  submission: submitter.mode, created: creation.transactionHash, allowance: allowance.transactionHash,
  paid: { amount: summary.amount.toString(), ...basicDelivery },
  blocked: { tx: blocked.transactionHash, ref: refused.ref, reason: blocked.payment.reason },
  queued: { tx: queued.transactionHash, ref: full.ref, pendingId: pendingId.toString() },
  approved: { amount: full.amount.toString(), ...fullDelivery },
}
await writeFile(output, JSON.stringify(evidence, null, 2) + '\n')
console.log(`Evidence: ${output.pathname}`)
