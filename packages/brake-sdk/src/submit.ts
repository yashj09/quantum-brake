import {
  type Account,
  type Chain,
  encodeFunctionData,
  type Hash,
  type Hex,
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
import { estimateUserOperationFees } from './fees.ts'
import { type OwnerAccount, userOpHash } from './owner-account.ts'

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

/** Builds, signs and submits one owner UserOp that calls `data` on the account, and waits for it to land. */
export async function submitOwnerCall({
  client,
  account,
  data,
  submitter,
}: {
  client: PublicClient<Transport, Chain>
  account: OwnerAccount
  data: Hex
  submitter: Submitter
}): Promise<SubmittedUserOperation> {
  const userOperation =
    submitter.mode === 'bundler'
      ? await prepareForBundler(client, account, data, submitter.bundler)
      : await prepareForSelf(client, account, data, submitter.relayer.account.address)
  userOperation.signature = await account.signUserOperation(userOperation)
  const hash = userOpHash(client.chain.id, userOperation)

  const transactionHash =
    submitter.mode === 'bundler'
      ? await sendThroughBundler(submitter.bundler, userOperation, hash)
      : await writeContract(submitter.relayer, {
          abi: entryPoint07Abi,
          address: entryPoint07Address,
          functionName: 'handleOps',
          args: [[toPackedUserOperation(userOperation)], submitter.relayer.account.address],
        })
  const receipt = await waitForTransactionReceipt(client, { hash: transactionHash })
  if (receipt.status !== 'success') throw new Error(`handleOps transaction ${transactionHash} reverted`)

  const event = parseEventLogs({ abi: entryPoint07Abi, eventName: 'UserOperationEvent', logs: receipt.logs }).find(
    (log) => log.args.userOpHash === hash,
  )
  if (!event) throw new Error(`transaction ${transactionHash} has no UserOperationEvent for ${hash}`)
  const { success, actualGasUsed, actualGasCost } = event.args
  return { userOperation, userOpHash: hash, transactionHash, receipt, success, actualGasUsed, actualGasCost }
}

async function prepareForBundler(
  client: PublicClient<Transport, Chain>,
  account: OwnerAccount,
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
  account: OwnerAccount,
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

async function sendThroughBundler(bundler: BundlerClient, userOperation: UserOperation<'0.7'>, hash: Hash) {
  const sent = await bundler.sendUserOperation({ ...userOperation, entryPointAddress: entryPoint07Address })
  if (sent !== hash) throw new Error(`the bundler returned userOpHash ${sent}, expected ${hash}`)
  const { receipt } = await bundler.waitForUserOperationReceipt({ hash })
  return receipt.transactionHash
}

/** Calldata gas before EIP-7623, which Aevum's Shanghai EVM does not have: 16 per nonzero byte, 4 per zero byte. */
export function calldataGas(data: Hex): bigint {
  let gas = 0n
  for (let i = 2; i < data.length; i += 2) gas += data.slice(i, i + 2) === '00' ? 4n : 16n
  return gas
}
