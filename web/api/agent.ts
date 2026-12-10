import { hkdfSync } from 'node:crypto'
import {
  aevum, AEVUM_TUSD8, brakeAccountAbi, findPaymentTransaction, paymentOf, paymentRef,
  readPaymentReceipt, sendCall, toAgentAccount, type Submission, type Submitter,
} from '@quantum-brake/brake-sdk'
import {
  TransactionReceiptNotFoundError, WaitForTransactionReceiptTimeoutError, createWalletClient,
  encodeFunctionData, hexToBytes, isAddressEqual, keccak256, parseEventLogs, stringToHex, toHex,
  type Address, type Hash, type LocalAccount,
} from 'viem'
import {
  UserOperationReceiptNotFoundError, WaitForUserOperationReceiptTimeoutError, createBundlerClient, entryPoint07Abi,
} from 'viem/account-abstraction'
import { privateKeyToAccount } from 'viem/accounts'
import { demoConfig, prices, publicClient, tiers, transport } from '../server/demo.ts'
import { pollFor } from '../server/confirmation.ts'
import { address, isHash, json, objectBody, rateLimit } from '../server/http.ts'

const secp256k1Order = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n
const stranger = '0x000000000000000000000000000000000000dEaD'

export function agentKey(master: string, account: Address) {
  const derived = hkdfSync('sha256', master, hexToBytes(account), 'quantum-brake/demo-agent/v1', 32)
  const scalar = BigInt(toHex(new Uint8Array(derived))) % (secp256k1Order - 1n) + 1n
  new Uint8Array(derived).fill(0)
  return privateKeyToAccount(toHex(scalar, { size: 32 }))
}

function isStep(value: unknown): value is 'basic' | 'stranger' | 'full' {
  return value === 'basic' || value === 'stranger' || value === 'full'
}

type Order = { payee: Address; amount: bigint; ref: Hash }
type Outcome = { outcome: 'Paid' | 'Blocked' | 'Queued'; tx?: Hash; reason?: string; pendingId?: string }
const requestTimeout = 49_000
const receiptTimeout = 35_000

type Agent = {
  allowance: (account: Address, expected: Address) => Promise<Address>
  receipt: (account: Address, ref: Hash, hasSubmission: boolean) => Promise<Outcome | undefined>
  send: (account: Address, signer: LocalAccount, order: Order) => Promise<Submission>
  confirm: (account: Address, ref: Hash, submission: Submission, timeout?: number) => Promise<Outcome | undefined>
}

function orderFor(account: Address, merchant: Address, step: 'basic' | 'stranger' | 'full'): Order {
  if (step === 'stranger') {
    const payee = isAddressEqual(merchant, stranger) ? '0x0000000000000000000000000000000000000001' : stranger
    const ref = keccak256(stringToHex(`quantum-brake/demo-stranger/v1/${account.toLowerCase()}`))
    return { payee, amount: tiers['demo-basic'].amount, ref }
  }
  const { amount, item } = tiers[step === 'basic' ? 'demo-basic' : 'demo-full']
  return {
    payee: merchant, amount,
    ref: paymentRef({ chainId: aevum.id, account, token: AEVUM_TUSD8, payee: merchant, amount, item }),
  }
}

export function createAgentHandler(
  source: Agent | ((signal: AbortSignal) => Agent), master: string, merchant: Address,
) {
  const allowed = rateLimit(10 * 60_000, 18, 300)
  const running = new Set<Address>()
  const flights = new Map<Hash, Submission>()
  return async (request: Request) => {
    if (request.method === 'GET') {
      const query = new URL(request.url).searchParams
      const account = address(query.get('account'))
      if (query.size !== 1 || !account) return json({ reason: 'Supply a valid account address.' }, 400)
      return json({ sessionKey: agentKey(master, account).address, merchant, prices })
    }
    if (request.method !== 'POST') return json({ reason: 'Use GET or POST.' }, 405)
    const body = await objectBody(request, ['account', 'step'], ['userOpHash', 'transactionHash'])
    const account = address(body?.account)
    const step = body?.step
    const { userOpHash, transactionHash } = body ?? {}
    if (!account || !isStep(step) || (userOpHash !== undefined && !isHash(userOpHash))
      || (transactionHash !== undefined && (!isHash(transactionHash) || !userOpHash))) {
      return json({ reason: 'Supply a valid account and shopping step.' }, 400)
    }
    const order = orderFor(account, merchant, step)
    const { ref } = order
    const known = flights.get(ref)
    const resumed = known ?? (isHash(userOpHash)
      ? { userOpHash: userOpHash.toLowerCase() as Hash, transactionHash: transactionHash as Hash | undefined }
      : undefined)
    const pending = (submission?: Submission) =>
      json({ status: 'pending', ref, ...submission, retryAfterMs: 2_000 }, 202)
    const settled = (result: Outcome) => {
      flights.delete(ref)
      return json({ ...result, ref })
    }
    if (running.has(account)) return pending(resumed)
    running.add(account)
    const deadline = AbortSignal.timeout(requestTimeout)
    const end = performance.now() + requestTimeout
    try {
      const agent = typeof source === 'function' ? source(deadline) : source
      const existing = await agent.receipt(account, ref, Boolean(resumed))
      if (resumed) {
        if (existing?.tx) return settled(existing)
        // The bundled receipt can supply the proof while the chain's logs are still indexing.
        const result = await agent.confirm(account, ref, resumed).catch((error) => {
          if (!existing) throw error
        })
        if (result) return settled(result)
        if (existing) return settled(existing)
        return pending(resumed)
      }
      const signer = agentKey(master, account)
      if (!isAddressEqual(await agent.allowance(account, signer.address), signer.address)) {
        return json({ reason: 'Set an allowance for the scripted demo agent first.' }, 403)
      }
      if (existing) return settled(existing)
      if (!allowed(account)) return json({ reason: 'The shopping trip has reached its limit. Try again later.' }, 429)
      const submission = await agent.send(account, signer, order)
      flights.set(ref, submission)
      // A cold instance can check the browser's hash. Bound the warm cache for abandoned trips.
      if (flights.size > 300) flights.delete(flights.keys().next().value!)
      const timeout = Math.min(receiptTimeout, end - performance.now())
      const result = timeout > 0 ? await agent.confirm(account, ref, submission, timeout) : undefined
      return result ? settled(result) : pending(submission)
    } catch (error) {
      if (error instanceof PaymentFailed) {
        flights.delete(ref)
        return json({ reason: 'The network recorded the shopping attempt, but the payment did not execute.' }, 409)
      }
      return json({ reason: 'The shopping step could not confirm. Retry to check its outcome.' }, 503)
    } finally {
      running.delete(account)
    }
  }
}

class PaymentFailed extends Error {}

export function agentOnChain(client: ReturnType<typeof publicClient>, submitter: Submitter, useExplorer = false, signal?: AbortSignal): Agent {
  return {
    allowance: async (address, expected) => {
      const read = async () => (await client.readContract({ address, abi: brakeAccountAbi, functionName: 'allowance' })).sessionKey
      const sessionKey = await read()
      if (isAddressEqual(sessionKey, expected)) return sessionKey
      // The browser can start the trip as soon as its allowance operation confirms.
      return pollFor(async () => {
        const observed = await read()
        if (isAddressEqual(observed, expected)) return observed
      }, 'Allowance is not yet visible', { budget: 3_000 }).catch(() => sessionKey)
    },
    receipt: async (account, ref, hasSubmission) => {
      if (await client.getChainId() !== aevum.id) throw new Error('Unexpected chain')
      const ledger = await readPaymentReceipt(client, account, ref)
      if (ledger.outcome === 'unused') return
      const eventName = ledger.initialOutcome === 'queued' ? 'PaymentQueued'
        : ledger.outcome === 'blocked' ? 'PaymentBlocked' : 'PaymentPaid'
      const tx = await findPaymentTransaction(client, { account, ref, eventName, useExplorer: useExplorer && !hasSubmission, signal })
      if (tx) {
        const transaction = await pollFor(() => client.getTransactionReceipt({ hash: tx }),
          'Payment receipt is not yet visible', { budget: 3_000 }).catch(() => undefined)
        const result = transaction && paymentOf(transaction, account, ref)
        if (result) return outcome(result, tx)
      }
      return ledger.initialOutcome === 'queued' ? { outcome: 'Queued', pendingId: ledger.pendingId, tx }
        : { outcome: ledger.outcome === 'blocked' ? 'Blocked' : 'Paid', tx }
    },
    send: async (address, sessionKey, { payee, amount, ref }) => {
      const account = await toAgentAccount({ client, address, sessionKey })
      const data = encodeFunctionData({ abi: brakeAccountAbi, functionName: 'pay', args: [payee, amount, ref] })
      const { userOpHash, transactionHash } = await sendCall({ client, account, data, submitter })
      return { userOpHash, transactionHash }
    },
    confirm: async (account, ref, { userOpHash, transactionHash }, timeout) => {
      try {
        if (submitter.mode === 'bundler') {
          const result = timeout
            ? await submitter.bundler.waitForUserOperationReceipt({ hash: userOpHash, timeout })
            : await submitter.bundler.getUserOperationReceipt({ hash: userOpHash })
          if (!isAddressEqual(result.sender, account) || result.userOpHash !== userOpHash) throw new PaymentFailed()
          const payment = paymentOf(result.receipt, account, ref)
          if (!result.success || !payment) throw new PaymentFailed()
          return outcome(payment, result.receipt.transactionHash)
        }
        if (!transactionHash) throw new PaymentFailed()
        const receipt = timeout
          ? await client.waitForTransactionReceipt({ hash: transactionHash, timeout, checkReplacement: false })
          : await client.getTransactionReceipt({ hash: transactionHash })
        const event = parseEventLogs({ abi: entryPoint07Abi, eventName: 'UserOperationEvent', logs: receipt.logs })
          .find(({ args }) => args.userOpHash === userOpHash && isAddressEqual(args.sender, account))
        const payment = paymentOf(receipt, account, ref)
        if (!event?.args.success || !payment) throw new PaymentFailed()
        return outcome(payment, transactionHash)
      } catch (error) {
        if (signal?.aborted || error instanceof WaitForUserOperationReceiptTimeoutError
          || error instanceof UserOperationReceiptNotFoundError || error instanceof WaitForTransactionReceiptTimeoutError
          || error instanceof TransactionReceiptNotFoundError) return
        throw error
      }
    },
  }
}

function outcome(payment: NonNullable<ReturnType<typeof paymentOf>>, tx: Hash | undefined): Outcome {
  if (payment.outcome === 'Paid') return { outcome: 'Paid', tx }
  return {
    outcome: payment.outcome, reason: payment.reason, tx,
    ...(payment.outcome === 'Queued' && { pendingId: payment.id.toString() }),
  }
}

let handler: ReturnType<typeof createAgentHandler> | undefined
function handle(request: Request) {
  const { agentEnabled, agentSecret, merchant, self, relayer, rpc, bundler } = demoConfig()
  if (!agentEnabled || !agentSecret || !merchant) return json({ reason: 'The scripted demo agent is unavailable.' }, 503)
  if (!handler) {
    handler = createAgentHandler((signal) => {
      const client = publicClient(rpc, signal)
      const submitter: Submitter = self && relayer
        ? { mode: 'self', relayer: createWalletClient({ chain: aevum, account: relayer, transport: transport(rpc, signal) }) }
        : { mode: 'bundler', bundler: createBundlerClient({ client, transport: transport(bundler, signal), pollingInterval: 1_000 }) }
      return agentOnChain(client, submitter, rpc === aevum.rpcUrls.default.http[0], signal)
    }, agentSecret, merchant)
  }
  return handler(request)
}
export const GET = handle
export const POST = handle
