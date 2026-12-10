import { hkdfSync } from 'node:crypto'
import {
  aevum, AEVUM_TUSD8, brakeAccountAbi, findPaymentTransaction, paymentOf, paymentRef,
  readPaymentReceipt, submitPay, toAgentAccount, type Submitter,
} from '@quantum-brake/brake-sdk'
import {
  createWalletClient, hexToBytes, isAddressEqual, keccak256, stringToHex, toHex,
  type Address, type Hash, type LocalAccount,
} from 'viem'
import { createBundlerClient } from 'viem/account-abstraction'
import { privateKeyToAccount } from 'viem/accounts'
import { demoConfig, prices, publicClient, tiers, transport } from '../server/demo.ts'
import { address, json, objectBody, rateLimit } from '../server/http.ts'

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
type Agent = {
  allowance: (account: Address) => Promise<Address>
  receipt: (account: Address, ref: Hash) => Promise<Outcome | undefined>
  pay: (account: Address, signer: LocalAccount, order: Order) => Promise<Outcome>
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

export function createAgentHandler(agent: Agent, master: string, merchant: Address) {
  const allowed = rateLimit(10 * 60_000, 18, 300)
  const running = new Set<Address>()
  return async (request: Request) => {
    if (request.method === 'GET') {
      const query = new URL(request.url).searchParams
      const account = address(query.get('account'))
      if (query.size !== 1 || !account) return json({ reason: 'Supply a valid account address.' }, 400)
      return json({ sessionKey: agentKey(master, account).address, merchant, prices })
    }
    if (request.method !== 'POST') return json({ reason: 'Use GET or POST.' }, 405)
    const body = await objectBody(request, ['account', 'step'])
    const account = address(body?.account)
    const step = body?.step
    if (!account || !isStep(step)) return json({ reason: 'Supply a valid account and shopping step.' }, 400)
    if (running.has(account) || !allowed(account)) {
      return json({ reason: 'The shopping trip is busy or has reached its limit. Try again shortly.' }, 429)
    }
    running.add(account)
    try {
      const signer = agentKey(master, account)
      const sessionKey = await agent.allowance(account)
      if (!isAddressEqual(sessionKey, signer.address)) {
        return json({ reason: 'Set an allowance for the scripted demo agent first.' }, 403)
      }
      const order = orderFor(account, merchant, step)
      const existing = await agent.receipt(account, order.ref)
      const result = existing ?? await agent.pay(account, signer, order)
      return json({ ...result, ref: order.ref })
    } catch {
      return json({ reason: 'The shopping step could not confirm. Retry to check its outcome.' }, 503)
    } finally {
      running.delete(account)
    }
  }
}

export function agentOnChain(client: ReturnType<typeof publicClient>, submitter: Submitter, useExplorer = false): Agent {
  return {
    allowance: async (address) => {
      if (await client.getChainId() !== aevum.id) throw new Error('Unexpected chain')
      return (await client.readContract({ address, abi: brakeAccountAbi, functionName: 'allowance' })).sessionKey
    },
    receipt: async (account, ref) => {
      const receipt = await readPaymentReceipt(client, account, ref)
      if (receipt.outcome === 'unused') return
      const eventName = receipt.initialOutcome === 'queued' ? 'PaymentQueued'
        : receipt.outcome === 'blocked' ? 'PaymentBlocked' : 'PaymentPaid'
      const tx = await findPaymentTransaction(client, { account, ref, eventName, useExplorer })
      const result = tx && paymentOf(await client.getTransactionReceipt({ hash: tx }), account, ref)
      if (result) return outcome(result, tx)
      return receipt.initialOutcome === 'queued' ? { outcome: 'Queued', pendingId: receipt.pendingId, tx }
        : { outcome: receipt.outcome === 'blocked' ? 'Blocked' : 'Paid', tx }
    },
    pay: async (address, sessionKey, order) => {
      const account = await toAgentAccount({ client, address, sessionKey })
      const result = await submitPay({ client, account, submitter, ...order, receiptTimeout: 15_000 })
      if (!result.success || !result.payment) throw new Error('Payment did not execute')
      return outcome(result.payment, result.transactionHash)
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
    const client = publicClient(rpc)
    const submitter: Submitter = self && relayer
      ? { mode: 'self', relayer: createWalletClient({ chain: aevum, account: relayer, transport: transport(rpc) }) }
      : { mode: 'bundler', bundler: createBundlerClient({ client, transport: transport(bundler), pollingInterval: 1_000 }) }
    handler = createAgentHandler(agentOnChain(client, submitter, rpc === aevum.rpcUrls.default.http[0]), agentSecret, merchant)
  }
  return handler(request)
}
export const GET = handle
export const POST = handle
