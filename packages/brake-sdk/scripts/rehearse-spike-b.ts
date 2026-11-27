// Spike B: deploy, create an account for the public LMS test key, submit one owner-lane setAllowance UserOp signed
// with packages/lms, check its events and leaf, and check that replaying its signature is refused. On the fork it
// then mints tUSD8 to the account, pays a shop through the agent lane and freezes through the guardian lane.
//   node scripts/rehearse-spike-b.ts                         on a fresh anvil fork of Aevum, SUBMIT_MODE=self
//   node scripts/rehearse-spike-b.ts --live --account <name> on the chain at RPC_URL; see docs/runbook.md
import { spawn, spawnSync } from 'node:child_process'
import { chooseLeaf, sign } from '@quantum-brake/lms'
import { testKey } from '@quantum-brake/lms/test-key'
import {
  type Address,
  BaseError,
  bytesToHex,
  ContractFunctionRevertedError,
  createPublicClient,
  createWalletClient,
  decodeErrorResult,
  encodeFunctionData,
  encodePacked,
  formatEther,
  type Hash,
  type Hex,
  hexToBytes,
  http,
  isAddressEqual,
  keccak256,
  parseAbi,
  parseEther,
  parseEventLogs,
  slice,
  stringToHex,
  zeroHash,
} from 'viem'
import { mnemonicToAccount, privateKeyToAccount } from 'viem/accounts'
import {
  createBundlerClient,
  entryPoint07Abi,
  entryPoint07Address,
  toPackedUserOperation,
} from 'viem/account-abstraction'
import { estimateGas, readContract, simulateContract } from 'viem/actions'
import { brakeAccountAbi, brakeAccountFactoryAbi } from '../src/abi.ts'
import { AEVUM_BUNDLER_URL, aevum } from '../src/chain.ts'
import { toAgentAccount, toGuardianAccount } from '../src/ecdsa-account.ts'
import { toOwnerAccount } from '../src/owner-account.ts'
import { type Submitter, type SubmitMode, submitCall, submitPay } from '../src/submit.ts'
import { deployContracts } from './deploy.ts'
import { mintOnFork } from './fork-fixture.ts'

const live = process.argv.includes('--live')
const accountName = process.argv[process.argv.indexOf('--account') + 1]
const mode = (process.env.SUBMIT_MODE ?? (live ? 'bundler' : 'self')) as SubmitMode
if (mode !== 'bundler' && mode !== 'self') throw new Error(`SUBMIT_MODE must be bundler or self, not ${mode}`)
if (!live && mode === 'bundler') throw new Error('SUBMIT_MODE=bundler needs --live: the fork has no bundler')
if (live && (!process.argv.includes('--account') || !accountName)) throw new Error('--live needs --account <keystore>')

const DEPOSIT = parseEther('0.005')
const GUARDIAN_MAX_FREEZE = 7 * 24 * 60 * 60
const anvilAccount = (addressIndex: number) =>
  mnemonicToAccount('test test test test test test test test test test test junk', { addressIndex })
const anvilKey = (addressIndex: number) => bytesToHex(anvilAccount(addressIndex).getHdKey().privateKey!)

function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(`FAILED: ${message}`)
  console.log(`ok   ${message}`)
}

async function startFork() {
  const port = process.env.ANVIL_PORT ?? '8645'
  const forkUrl = process.env.FORK_URL ?? aevum.rpcUrls.default.http[0]
  const rpcUrl = `http://127.0.0.1:${port}`
  const probe = createPublicClient({ transport: http(rpcUrl, { retryCount: 0 }) })
  const clientVersion = () => probe.request({ method: 'web3_clientVersion' }).catch(() => undefined)
  if (await clientVersion()) throw new Error(`port ${port} is taken; set ANVIL_PORT`)
  const anvil = spawn('anvil', ['--fork-url', forkUrl, '--port', port, '--silent'], { stdio: 'inherit' })
  process.on('exit', () => anvil.kill())
  for (let attempt = 0; attempt < 120; attempt++) {
    if (anvil.exitCode !== null) throw new Error(`anvil exited with ${anvil.exitCode}`)
    if ((await clientVersion())?.startsWith('anvil/')) return rpcUrl
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  throw new Error(`anvil did not start on ${rpcUrl}`)
}

const rpcUrl = live ? (process.env.RPC_URL ?? aevum.rpcUrls.default.http[0]) : await startFork()
const signerArgs = live ? ['--account', accountName!] : ['--private-key', anvilKey(0)]
const safe = (process.env.SAFE ?? (live ? undefined : anvilAccount(2).address)) as Address | undefined
if (!safe) throw new Error('--live needs SAFE=<the safe address the account sweeps to>')
const guardian = (process.env.GUARDIAN ?? (live ? undefined : anvilAccount(3).address)) as Address | undefined
if (!guardian) throw new Error('--live needs GUARDIAN=<the address that may freeze the agent and sweep to the safe>')
const client = createPublicClient({ chain: aevum, transport: http(rpcUrl) })
console.log(`chain ${rpcUrl} (${live ? 'live' : 'anvil fork'}), SUBMIT_MODE=${mode}`)

function cast(args: string[]): { transactionHash: Hash; gasUsed: bigint } {
  const run = spawnSync('cast', [...args, '--rpc-url', rpcUrl, '--json', ...signerArgs], {
    stdio: ['inherit', 'pipe', 'inherit'],
    encoding: 'utf8',
  })
  if (run.status !== 0) throw new Error(`cast ${args[0]} ${args[1]} exited with ${run.status}`)
  const receipt = JSON.parse(run.stdout)
  if (receipt.status !== '0x1') throw new Error(`transaction ${receipt.transactionHash} reverted`)
  return { transactionHash: receipt.transactionHash, gasUsed: BigInt(receipt.gasUsed) }
}

const deployment = await deployContracts(['--rpc-url', rpcUrl, ...signerArgs])
const factory = deployment.record.contracts.BrakeAccountFactory.address
const verifier = deployment.record.contracts.LmsVerifier.address
console.log(`deploy: ${deployment.gasUsed} gas, record ${deployment.path}`)

const key = testKey()
const publicKey = bytesToHex(key.publicKey)
const keyHash = keccak256(publicKey)
const address = await readContract(client, {
  abi: brakeAccountFactoryAbi,
  address: factory,
  functionName: 'getAddress',
  args: [keyHash, safe, guardian, GUARDIAN_MAX_FREEZE, zeroHash],
})
if (await client.getCode({ address })) {
  console.log(`account ${address} already exists`)
} else {
  const created = cast([
    'send',
    factory,
    'createAccount(bytes32,address,address,uint32,bytes32)',
    keyHash,
    safe,
    guardian,
    `${GUARDIAN_MAX_FREEZE}`,
    zeroHash,
  ])
  console.log(`account ${address} created in ${created.transactionHash}: ${created.gasUsed} gas`)
}
const deposit = await readContract(client, {
  abi: entryPoint07Abi,
  address: entryPoint07Address,
  functionName: 'balanceOf',
  args: [address],
})
if (deposit < DEPOSIT) {
  const funded = cast(['send', entryPoint07Address, 'depositTo(address)', address, '--value', `${DEPOSIT - deposit}`])
  console.log(`deposit topped up to ${formatEther(DEPOSIT)} in ${funded.transactionHash}: ${funded.gasUsed} gas`)
}

// The test key's seed is public, so reusing one of its leaves leaks nothing that is not already known.
let q: number | undefined
async function signLms(userOpHash: Hash): Promise<Hex> {
  const bitmap = await readContract(client, { abi: brakeAccountAbi, address, functionName: 'leafBitmap' })
  const leaf = chooseLeaf(0, (i) => ((bitmap[i >> 8]! >> BigInt(i & 255)) & 1n) === 1n)
  if (leaf === null) throw new Error('every leaf of the test key is used in this epoch')
  q = leaf
  return bytesToHex(sign(key.state, leaf, hexToBytes(userOpHash)))
}
const account = await toOwnerAccount({ client, address, publicKey, signLms })

const relayerKey = (live ? process.env.RELAYER_PRIVATE_KEY : anvilKey(1)) as Hex | undefined
let submitter: Submitter
if (mode === 'self') {
  if (!relayerKey) throw new Error('SUBMIT_MODE=self on --live needs RELAYER_PRIVATE_KEY')
  submitter = {
    mode,
    relayer: createWalletClient({ account: privateKeyToAccount(relayerKey), chain: aevum, transport: http(rpcUrl) }),
  }
} else {
  submitter = {
    mode,
    bundler: createBundlerClient({ client, transport: http(process.env.BUNDLER_URL ?? AEVUM_BUNDLER_URL) }),
  }
}

const shops: Address[] = ['0x000000000000000000000000000000000000c0ff', '0x000000000000000000000000000000000000b00c']
const allowance = {
  // On the fork the session key is a dev key, so the agent lane can sign. A live run only sets the allowance.
  sessionKey: live ? '0x00000000000000000000000000000000000a9e47' : anvilAccount(4).address,
  validUntil: 1_800_000_000,
  perPaymentCap: 5_000_000n,
  dailyCap: 20_000_000n,
  maxBlockedPerDay: 3,
} as const
const data = encodeFunctionData({ abi: brakeAccountAbi, functionName: 'setAllowance', args: [allowance, shops, []] })
const result = await submitCall({ client, account, data, submitter })
const { userOperation } = result

check(result.success, 'the owner UserOp executed (UserOperationEvent.success)')
const accountEvents = parseEventLogs({
  abi: brakeAccountAbi,
  logs: result.receipt.logs.filter((log) => isAddressEqual(log.address, address)),
})
check(
  accountEvents.some((event) => event.eventName === 'AllowanceSet'),
  'AllowanceSet was emitted',
)
const keyUsed = accountEvents.find((event) => event.eventName === 'OwnerKeyUsed')
check(keyUsed && q !== undefined && keyUsed.args.q === BigInt(q), `OwnerKeyUsed was emitted for leaf ${q}`)
check(
  await readContract(client, { abi: brakeAccountAbi, address, functionName: 'isLeafUsed', args: [BigInt(q!)] }),
  `isLeafUsed(${q}) is true`,
)
const entryPointHash = await readContract(client, {
  abi: entryPoint07Abi,
  address: entryPoint07Address,
  functionName: 'getUserOpHash',
  args: [toPackedUserOperation(userOperation)],
})
check(entryPointHash === result.userOpHash, 'the SDK userOpHash equals EntryPoint.getUserOpHash')

const replayError = await simulateContract(client, {
  account: address,
  abi: entryPoint07Abi,
  address: entryPoint07Address,
  functionName: 'handleOps',
  args: [[toPackedUserOperation(userOperation)], address],
}).then(
  () => undefined,
  (error: BaseError) => error.walk((cause) => cause instanceof ContractFunctionRevertedError),
)
check(replayError instanceof ContractFunctionRevertedError, 'replaying the signed UserOp reverts handleOps')
const [, reason, inner] = replayError.data?.args ?? []
const refusal =
  replayError.data?.errorName === 'FailedOpWithRevert'
    ? decodeErrorResult({ abi: brakeAccountAbi, data: inner as Hex })
    : undefined
check(
  reason === 'AA23 reverted' && refusal?.errorName === 'LeafUsed' && refusal.args[0] === BigInt(q!),
  `the replay is refused with FailedOpWithRevert(0, "AA23 reverted", LeafUsed(${q}))`,
)

if (!live) {
  const token = deployment.record.token
  const erc20Abi = parseAbi(['function balanceOf(address) view returns (uint256)'])
  const balanceOf = (holder: Address) =>
    readContract(client, { abi: erc20Abi, address: token, functionName: 'balanceOf', args: [holder] })
  const read = <name extends 'spentToday' | 'guardian'>(functionName: name) =>
    readContract(client, { abi: brakeAccountAbi, address, functionName })
  const funding = allowance.dailyCap
  await mintOnFork({ rpcUrl, token, to: address, amount: funding })
  check((await balanceOf(address)) >= funding, `the fork minted ${funding} units of tUSD8 to the account`)

  const [shop] = shops as [Address]
  const amount = 1_000_000n
  const ref = keccak256(stringToHex('spike-b/pay/1'))
  const [accountBefore, shopBefore] = await Promise.all([balanceOf(address), balanceOf(shop)])
  const agent = await toAgentAccount({ client, address, sessionKey: anvilAccount(4) })
  const paid = await submitPay({ client, account: agent, payee: shop, amount, ref, submitter })
  check(paid.success, 'the agent UserOp executed (UserOperationEvent.success)')
  check(
    paid.payment?.outcome === 'Paid' && isAddressEqual(paid.payment.payee, shop) && paid.payment.amount === amount,
    `PaymentPaid was emitted for ${amount} units to the shop`,
  )
  const [accountAfter, shopAfter] = await Promise.all([balanceOf(address), balanceOf(shop)])
  check(
    shopAfter - shopBefore === amount && accountBefore - accountAfter === amount,
    'tUSD8 moved the amount from the account to the shop',
  )
  const [outcome] = await readContract(client, {
    abi: brakeAccountAbi,
    address,
    functionName: 'receiptOf',
    args: [ref],
  })
  check(outcome === 1 && (await read('spentToday')) === amount, 'receiptOf(ref) is Paid and spentToday is the amount')

  const freezeSeconds = 60 * 60
  const guardianAccount = await toGuardianAccount({ client, address, guardian: anvilAccount(3) })
  const frozen = await submitCall({
    client,
    account: guardianAccount,
    data: encodeFunctionData({ abi: brakeAccountAbi, functionName: 'freeze', args: [freezeSeconds] }),
    submitter,
  })
  check(frozen.success, 'the guardian UserOp executed (UserOperationEvent.success)')
  const { timestamp } = await client.getBlock({ blockNumber: frozen.receipt.blockNumber })
  check(
    (await read('guardian')).frozenUntil === timestamp + BigInt(freezeSeconds),
    'the agent is frozen for an hour from the block of the freeze',
  )
  console.log(`
agent pay             ${paid.receipt.gasUsed} gas in ${paid.transactionHash}, actualGasUsed ${paid.actualGasUsed}
                      limits: verification ${paid.userOperation.verificationGasLimit}, call ${paid.userOperation.callGasLimit}, preVerification ${paid.userOperation.preVerificationGas}
guardian freeze       ${frozen.receipt.gasUsed} gas in ${frozen.transactionHash}, actualGasUsed ${frozen.actualGasUsed}`)
}

const lmsSignature = slice(userOperation.signature, 59)
const verifyGas = (signature: Hex) =>
  estimateGas(client, {
    to: verifier,
    data: encodeFunctionData({
      abi: [
        {
          type: 'function',
          name: 'verify',
          stateMutability: 'view',
          inputs: [{ type: 'bytes' }, { type: 'bytes' }, { type: 'bytes' }],
          outputs: [{ type: 'bool' }, { type: 'uint256' }],
        },
      ],
      functionName: 'verify',
      args: [publicKey, encodePacked(['bytes32'], [result.userOpHash]), signature],
    }),
  })
const stubLms = slice(await account.getStubSignature(), 59)

console.log(`
userOpHash            ${result.userOpHash}
handleOps tx          ${result.transactionHash} (block ${result.receipt.blockNumber})
handleOps gas used    ${result.receipt.gasUsed}
UserOp actualGasUsed  ${result.actualGasUsed}, actualGasCost ${formatEther(result.actualGasCost)} tQDAY
UserOp gas limits     verification ${userOperation.verificationGasLimit}, call ${userOperation.callGasLimit}, preVerification ${userOperation.preVerificationGas}
UserOp fees           maxFee ${userOperation.maxFeePerGas}, maxPriority ${userOperation.maxPriorityFeePerGas} wei
verify() estimateGas   real signature ${await verifyGas(lmsSignature)}, stub ${await verifyGas(stubLms)}`)
process.exit(0)
