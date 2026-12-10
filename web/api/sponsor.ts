import { aevum, AEVUM_TUSD8, brakeAccountFactoryAbi, estimateUserOperationFees } from '@quantum-brake/brake-sdk'
import {
  BaseError, NonceTooLowError, WaitForTransactionReceiptTimeoutError, createWalletClient,
  erc20Abi, isAddressEqual, keccak256, parseEther, stringToHex, zeroHash,
  type Address, type Hash, type Hex, type LocalAccount,
} from 'viem'
import { entryPoint07Abi, entryPoint07Address } from 'viem/account-abstraction'
import { demoConfig, factoryAddress, publicClient, transport } from '../server/demo.ts'
import { pollFor } from '../server/confirmation.ts'
import { address, json, objectBody, rateLimit } from '../server/http.ts'

const salt = keccak256(stringToHex('quantum-brake/try-it/v1'))
const factory = { address: factoryAddress, abi: brakeAccountFactoryAbi }
const token = { address: AEVUM_TUSD8, abi: erc20Abi }
const entryPoint = { address: entryPoint07Address, abi: entryPoint07Abi }
// docs/gas.md totals ~1.82M charged gas for allowance, three payments, approval and freeze.
// 0.003 tQDAY covers the 1 gwei tip, margin for tUSD8 and the next UserOp's prefund.
export const gasDeposit = parseEther('0.003')
export const demoFunds = 60_000n
const nativeFloor = parseEther('0.02')
const tokenFloor = demoFunds
const receiptTimeout = 35_000
const proofTimeout = 7_000
const requestTimeout = 49_000
const steps = ['created', 'deposited', 'funded'] as const
class SponsorError extends Error {}

type Step = typeof steps[number]
type Proofs = Partial<Record<Step, Hash>>
type Flight = { step: Step; hash: Hash; block?: bigint }
type Snapshot = Proofs & { exists: boolean; block: bigint; creationPending?: true }
type Sponsor = {
  chainId: () => Promise<number>
  predict: (owner: Hex, guardian: Address) => Promise<Address>
  inspect: (account: Address, minBlock?: bigint) => Promise<Snapshot>
  balances: (block: bigint) => Promise<{ native: bigint; tokens: bigint }>
  write: (step: Step, snapshot: Snapshot, account: Address, owner: Hex, guardian: Address) => Promise<Hash | undefined>
  confirm: (hash: Hash, timeout: number) => Promise<bigint | undefined>
}

export function createSponsorHandler(source: Sponsor | ((signal: AbortSignal) => Sponsor)) {
  const allowed = rateLimit(60 * 60_000, 12, 80)
  const admitted = new Set<Address>()
  const flights = new Map<Address, Flight>()
  let active = false
  return async (request: Request) => {
    if (request.method !== 'POST') return json({ reason: 'Use POST.' }, 405)
    const body = await objectBody(request, ['ownerKeyHash', 'guardian'])
    const owner = body?.ownerKeyHash
    const guardian = address(body?.guardian)
    if (typeof owner !== 'string' || !/^0x[0-9a-f]{64}$/i.test(owner) || owner.toLowerCase() === zeroHash || !guardian) {
      return json({ reason: 'Supply a valid vault key hash and guardian address.' }, 400)
    }
    const ip = request.headers.get('x-vercel-forwarded-for')?.split(',')[0]?.trim() || 'unknown'
    const key = owner.toLowerCase() as Hex
    const end = performance.now() + requestTimeout
    const remaining = () => Math.max(0, end - performance.now())
    const deadline = new AbortController()
    const timer = setTimeout(() => deadline.abort(), requestTimeout)
    let locked = false
    let step: Step | undefined
    try {
      const sponsor = typeof source === 'function' ? source(deadline.signal) : source
      if (await sponsor.chainId() !== aevum.id) throw new SponsorError('Unexpected chain')
      const account = await sponsor.predict(key, guardian)
      let snapshot = await sponsor.inspect(account)
      const proofs: Proofs = { created: snapshot.created, deposited: snapshot.deposited, funded: snapshot.funded }
      const pending = (next: Step) => json({ account, status: 'pending', step: next, transactions: proofs, retryAfterMs: 2_000 }, 202)
      let flight = flights.get(account)
      if (flight && proofs[flight.step] === flight.hash && snapshot.block >= (flight.block ?? 0n)) {
        flights.delete(account)
        flight = undefined
      }
      if (!flight && snapshot.creationPending) return pending('created')
      if (!flight && snapshot.exists && !snapshot.created) {
        // Keep reopening accounts outside the RPC history window without topping up their balances.
        return json({ account, status: 'existing', transactions: proofs })
      }
      step = flight?.step ?? steps.find((next) => !proofs[next])
      if (!step) return json({ account, status: 'ready', transactions: proofs })
      if (active) return pending(step)
      active = locked = true
      if (!flight) {
        const balance = await sponsor.balances(snapshot.block)
        if (balance.native < nativeFloor || !snapshot.funded && balance.tokens < tokenFloor) {
          return json({ reason: 'The demo pot is empty. You can still explore the read-only account.' }, 503)
        }
        if (!admitted.has(account)) {
          if (admitted.size >= 24 || !snapshot.exists && !allowed(ip)) {
            return json({ reason: 'Too many demo account requests. Try again later.' }, 429)
          }
          admitted.add(account)
        }
        const hash = await sponsor.write(step, snapshot, account, key, guardian)
        if (!hash) return pending(step)
        flight = { step, hash }
        flights.set(account, flight)
      }
      if (flight.block === undefined && remaining() > 0) {
        try {
          flight.block = await sponsor.confirm(flight.hash, Math.min(receiptTimeout, remaining()))
        } catch (error) {
          if (error instanceof SponsorError) flights.delete(account)
          throw error
        }
      }
      if (flight.block === undefined) return pending(step)
      const { hash, block, step: confirming } = flight
      try {
        snapshot = await pollFor(async () => {
          const observed = await sponsor.inspect(account, block)
          if (observed.block >= block && observed[confirming] === hash) return observed
        }, 'Sponsor proof is not yet visible', { budget: Math.min(proofTimeout, remaining()) })
      } catch {
        proofs[step] = hash
        return pending(step)
      }
      flights.delete(account)
      Object.assign(proofs, { created: snapshot.created, deposited: snapshot.deposited, funded: snapshot.funded })
      const next = steps.find((key) => !proofs[key])
      return next ? pending(next) : json({ account, status: 'ready', transactions: proofs })
    } catch (error) {
      // Viem errors can contain RPC URLs and serialized requests. Only log safe messages.
      const message = deadline.signal.aborted ? 'Sponsor request timed out'
        : error instanceof SponsorError ? error.message
          : error instanceof BaseError ? `RPC failed (${error.name})` : 'Sponsor operation failed'
      console.error('Sponsor confirmation failed', step ?? 'setup', message)
      return json({ reason: 'Account setup could not confirm. Try again to resume setup.' }, 503)
    } finally {
      clearTimeout(timer)
      deadline.abort()
      if (locked) active = false
    }
  }
}

export function sponsorOnChain(
  rpc: string, signer: LocalAccount, { signal, rpcTimeout }: { signal?: AbortSignal; rpcTimeout?: number } = {},
): Sponsor {
  const client = publicClient(rpc, signal, rpcTimeout)
  const wallet = createWalletClient({ chain: aevum, transport: transport(rpc, signal, rpcTimeout), account: signer })
  const args = (owner: Hex, guardian: Address) => [owner, signer.address, guardian, 604_800, salt] as const
  return {
    chainId: () => client.getChainId(),
    predict: (owner, guardian) => client.readContract({ ...factory, functionName: 'getAddress', args: args(owner, guardian) }),
    async inspect(account, minBlock) {
      const block = await client.getBlockNumber()
      if (minBlock !== undefined && block < minBlock) return { exists: false, block }
      if (!await client.getCode({ address: account, blockNumber: block })) return { exists: false, block }
      const fromBlock = block > 999n ? block - 999n : 0n
      const [created] = await client.getContractEvents({
        ...factory, eventName: 'AccountCreated', args: { account }, fromBlock, toBlock: block, strict: true,
      })
      if (!created) {
        // Recent bytecode can be visible before the corresponding creation log.
        const old = fromBlock > 0n && await client.getCode({ address: account, blockNumber: fromBlock - 1n })
        return { exists: true, block, ...(!old && { creationPending: true }) }
      }
      const range = { fromBlock: created.blockNumber, toBlock: block, strict: true } as const
      const [deposits, transfers] = await Promise.all([
        client.getContractEvents({ ...entryPoint, eventName: 'Deposited', args: { account }, ...range }),
        client.getContractEvents({ ...token, eventName: 'Transfer', args: { from: signer.address, to: account }, ...range }),
      ])
      let deposited: Hash | undefined
      for (const event of deposits) {
        if (event.args.totalDeposit < gasDeposit) continue
        const tx = await client.getTransaction({ hash: event.transactionHash })
        if (tx.value === gasDeposit && isAddressEqual(tx.from, signer.address)) {
          deposited = event.transactionHash
          break
        }
      }
      return {
        exists: true, block, created: created.transactionHash, deposited,
        funded: transfers.find((event) => event.args.value === demoFunds)?.transactionHash,
      }
    },
    async balances(blockNumber) {
      const [native, tokens] = await Promise.all([
        client.getBalance({ address: signer.address, blockNumber }),
        client.readContract({ ...token, functionName: 'balanceOf', args: [signer.address], blockNumber }),
      ])
      return { native, tokens }
    },
    async write(step, { block }, account, owner, guardian) {
      // Bind the write to the sponsor nonce at the block used to check funding.
      // Concurrent instances with the same snapshot cannot both land a transaction.
      const readPendingNonce = () => client.getTransactionCount({ address: signer.address, blockTag: 'pending' })
      const [nonce, pendingNonce] = await Promise.all([
        client.getTransactionCount({ address: signer.address, blockNumber: block }),
        readPendingNonce(),
      ])
      if (nonce !== pendingNonce) return
      const fees = await estimateUserOperationFees(client)
      try {
        return await (step === 'created' ? wallet.writeContract({
          ...factory, functionName: 'createAccount', args: args(owner, guardian), nonce, ...fees,
        }) : step === 'deposited' ? wallet.writeContract({
          ...entryPoint, functionName: 'depositTo', args: [account], value: gasDeposit, nonce, ...fees,
        }) : wallet.writeContract({
          ...token, functionName: 'transfer', args: [account, demoFunds], nonce, ...fees,
        }))
      } catch (error) {
        if (error instanceof BaseError && error.walk((cause) => cause instanceof NonceTooLowError) instanceof NonceTooLowError) return
        // A competing request can win the nonce after the preflight reads.
        if (await readPendingNonce().catch(() => nonce) !== nonce) return
        throw error
      }
    },
    async confirm(hash, timeout) {
      try {
        const receipt = await client.waitForTransactionReceipt({ hash, timeout, checkReplacement: false })
        if (receipt.status !== 'success') throw new SponsorError('Sponsor transaction reverted')
        return receipt.blockNumber
      } catch (error) {
        if (signal?.aborted || error instanceof WaitForTransactionReceiptTimeoutError) return
        throw error
      }
    },
  }
}

let handler: ReturnType<typeof createSponsorHandler> | undefined
export function POST(request: Request) {
  const { sponsor, sponsorEnabled, rpc } = demoConfig()
  if (!sponsor || !sponsorEnabled) return json({ reason: 'Demo account setup is unavailable.' }, 503)
  handler ??= createSponsorHandler((signal) => sponsorOnChain(rpc, sponsor, { signal }))
  return handler(request)
}
