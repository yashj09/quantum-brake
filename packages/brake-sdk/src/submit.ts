import {
  type Account,
  type Address,
  type Chain,
  encodeFunctionData,
  type Hash,
  type Hex,
  isAddressEqual,
  parseEventLogs,
  type PublicClient,
  type TransactionReceipt,
  type Transport,
  type WalletClient,
} from 'viem'
import {
  type BundlerClient,
  entryPoint07Abi,
  entryPoint07Address,
  prepareUserOperation,
  toPackedUserOperation,
  type UserOperation,
} from 'viem/account-abstraction'
import { estimateGas, waitForTransactionReceipt, writeContract } from 'viem/actions'
import { brakeAccountAbi } from './abi.ts'
import type { AgentAccount } from './ecdsa-account.ts'
import { estimateUserOperationFees } from './fees.ts'
import { type LaneAccount, userOpHash } from './lane-account.ts'
import type { OwnerAccount } from './owner-account.ts'

export type SubmitMode = 'bundler' | 'self'

/** `self` sends EntryPoint.handleOps from a relayer EOA, which the account's deposit then pays back. */
export type Submitter =
  | { mode: 'bundler'; bundler: BundlerClient }
  | { mode: 'self'; relayer: WalletClient<Transport, Chain, Account> }

export type SubmittedUserOperation = {
  userOperation: UserOperation<'0.7'>
  userOpHash: Hash
  transactionHash: Hash
  receipt: TransactionReceipt
  success: boolean
  actualGasUsed: bigint
  actualGasCost: bigint
}

type Call = {
  client: PublicClient<Transport, Chain>
  account: LaneAccount
  data: Hex
  submitter: Submitter
}

export type Submission = { userOpHash: Hash; transactionHash?: Hash }

/** Signs and broadcasts one operation. Use the returned hash to check confirmation without signing again. */
export async function sendCall({ client, account, data, submitter }: Call) {
  const userOperation =
    submitter.mode === 'bundler'
      ? await prepareForBundler(client, account, data, submitter.bundler)
      : await prepareForSelf(client, account, data, submitter.relayer.account.address)
  userOperation.signature = await account.signUserOperation(userOperation)
  const hash = userOpHash(client.chain.id, userOperation)
  if (submitter.mode === 'bundler') {
    const sent = await submitter.bundler.sendUserOperation({ ...userOperation, entryPointAddress: entryPoint07Address })
    if (sent !== hash) throw new Error(`the bundler returned userOpHash ${sent}, expected ${hash}`)
    return { userOperation, userOpHash: hash }
  }

  const transactionHash = await writeContract(submitter.relayer, {
    abi: entryPoint07Abi,
    address: entryPoint07Address,
    functionName: 'handleOps',
    args: [[toPackedUserOperation(userOperation)], submitter.relayer.account.address],
    maxFeePerGas: userOperation.maxFeePerGas,
    maxPriorityFeePerGas: userOperation.maxPriorityFeePerGas,
  })
  return { userOperation, userOpHash: hash, transactionHash }
}

/** Builds, signs, submits and confirms a call through the lane that BrakeAccount assigns to its calldata. */
export async function submitCall({
  onSubmitted,
  receiptTimeout,
  ...call
}: Call & {
  onSubmitted?: (hash: Hash) => void
  receiptTimeout?: number
}): Promise<SubmittedUserOperation> {
  const { client, submitter } = call
  const { userOperation, userOpHash: hash, transactionHash: sentTx } = await sendCall(call)
  onSubmitted?.(sentTx ?? hash)
  const receipt = submitter.mode === 'bundler'
    ? (await submitter.bundler.waitForUserOperationReceipt({ hash, timeout: receiptTimeout })).receipt
    : await waitForTransactionReceipt(client, { hash: sentTx!, timeout: receiptTimeout })
  const transactionHash = receipt.transactionHash
  if (receipt.status !== 'success') throw new Error(`handleOps transaction ${transactionHash} reverted`)

  const event = parseEventLogs({ abi: entryPoint07Abi, eventName: 'UserOperationEvent', logs: receipt.logs }).find(
    (log) => log.args.userOpHash === hash,
  )
  if (!event) throw new Error(`transaction ${transactionHash} has no UserOperationEvent for ${hash}`)
  const { success, actualGasUsed, actualGasCost } = event.args
  return { userOperation, userOpHash: hash, transactionHash, receipt, success, actualGasUsed, actualGasCost }
}

/** Submits a call through the owner lane. */
export function submitOwnerCall(submission: Omit<Parameters<typeof submitCall>[0], 'account'> & { account: OwnerAccount }) {
  return submitCall(submission)
}

// The orders of BrakeAccount.QueueReason and BrakeAccount.BlockReason, which the events carry as numbers.
const QUEUE_REASONS = ['None', 'OverPerPayment', 'OverDailyLimit'] as const
const BLOCK_REASONS = ['None', 'Frozen', 'NotAllowlisted', 'ZeroAmount', 'AmountTooLarge', 'QueueFull'] as const

/** What `pay` did with a ref. A Queued payment waits under `id` for the owner's approvePending or declinePending. */
export type Payment = { payee: Address; amount: bigint } & (
  | { outcome: 'Paid' }
  | { outcome: 'Queued'; id: bigint; reason: (typeof QUEUE_REASONS)[number] }
  | { outcome: 'Blocked'; reason: (typeof BLOCK_REASONS)[number] }
)

/** The outcome the account recorded for `ref` in this receipt, or undefined if `pay` reverted or never ran. */
export function paymentOf(receipt: TransactionReceipt, account: Address, ref: Hash): Payment | undefined {
  const logs = receipt.logs.filter((log) => isAddressEqual(log.address, account))
  const normalizedRef = ref.toLowerCase()
  for (const event of parseEventLogs({ abi: brakeAccountAbi, logs })) {
    if (event.eventName === 'PaymentPaid' && event.args.ref === normalizedRef && !event.args.byOwner) {
      return { outcome: 'Paid', payee: event.args.payee, amount: event.args.amount }
    }
    if (event.eventName === 'PaymentQueued' && event.args.ref === normalizedRef) {
      const { payee, amount, id, reason } = event.args
      return { outcome: 'Queued', payee, amount, id, reason: QUEUE_REASONS[reason]! }
    }
    if (event.eventName === 'PaymentBlocked' && event.args.ref === normalizedRef) {
      const { payee, amount, reason } = event.args
      return { outcome: 'Blocked', payee, amount, reason: BLOCK_REASONS[reason]! }
    }
  }
  return undefined
}

/**
 * Submits one agent-lane `pay`. Blocked and Queued are outcomes, not failures: the UserOp still succeeds, so read
 * `payment`. A reverted call emits no payment outcome for this operation.
 */
export async function submitPay({
  payee,
  amount,
  ref,
  ...submission
}: {
  client: PublicClient<Transport, Chain>
  account: AgentAccount
  payee: Address
  amount: bigint
  ref: Hash
  submitter: Submitter
  onSubmitted?: (hash: Hash) => void
  receiptTimeout?: number
}): Promise<SubmittedUserOperation & { payment: Payment | undefined }> {
  const data = encodeFunctionData({ abi: brakeAccountAbi, functionName: 'pay', args: [payee, amount, ref] })
  const submitted = await submitCall({ ...submission, data })
  return { ...submitted, payment: paymentOf(submitted.receipt, submission.account.address, ref) }
}

async function prepareForBundler(
  client: PublicClient<Transport, Chain>,
  account: LaneAccount,
  data: Hex,
  bundler: BundlerClient,
) {
  const fees = await estimateUserOperationFees(client, bundler)
  return (await prepareUserOperation(bundler, {
    account,
    calls: [{ to: account.address, data }],
    ...fees,
  })) as UserOperation<'0.7'>
}

/**
 * With no bundler to estimate, callGasLimit is eth_estimateGas of the call from the EntryPoint, which already
 * includes a transaction's 21,000 base and calldata as margin. preVerificationGas is what the relayer pays outside
 * the EntryPoint's metering: the 21,000 base and the handleOps calldata.
 */
async function prepareForSelf(
  client: PublicClient<Transport, Chain>,
  account: LaneAccount,
  data: Hex,
  beneficiary: Hex,
) {
  const [fees, callGasLimit] = await Promise.all([
    estimateUserOperationFees(client),
    estimateGas(client, { account: entryPoint07Address, to: account.address, data }),
  ])
  const draft = (await prepareUserOperation(client, {
    account,
    callData: data,
    callGasLimit,
    preVerificationGas: 0n,
    ...fees,
  })) as UserOperation<'0.7'>
  const handleOps = encodeFunctionData({
    abi: entryPoint07Abi,
    functionName: 'handleOps',
    args: [[toPackedUserOperation(draft)], beneficiary],
  })
  return { ...draft, preVerificationGas: 21_000n + calldataGas(handleOps) }
}

/** Calldata gas before EIP-7623, which Aevum's Shanghai EVM does not have: 16 per nonzero byte, 4 per zero byte. */
export function calldataGas(data: Hex): bigint {
  let gas = 0n
  for (let i = 2; i < data.length; i += 2) gas += data.slice(i, i + 2) === '00' ? 4n : 16n
  return gas
}
