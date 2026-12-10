import { aevum, AEVUM_TUSD8, brakeAccountFactoryAbi } from '@quantum-brake/brake-sdk'
import {
  createWalletClient, erc20Abi, isAddressEqual, keccak256, parseEther, stringToHex, zeroHash,
  type Address, type Hash, type Hex, type LocalAccount,
} from 'viem'
import { entryPoint07Abi, entryPoint07Address } from 'viem/account-abstraction'
import { demoConfig, factoryAddress, publicClient, transport } from '../server/demo.ts'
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
const timeout = 7_000

type Proofs = { created?: Hash; deposited?: Hash; funded?: Hash }
type Snapshot = Proofs & { exists: boolean; block: bigint }
type Sponsor = {
  chainId: () => Promise<number>
  predict: (owner: Hex, guardian: Address) => Promise<Address>
  inspect: (account: Address) => Promise<Snapshot>
  balances: (block: bigint) => Promise<{ native: bigint; tokens: bigint }>
  write: (step: keyof Proofs, snapshot: Snapshot, account: Address, owner: Hex, guardian: Address) => Promise<Hash>
}

export function createSponsorHandler(sponsor: Sponsor) {
  const allowed = rateLimit(60 * 60_000, 12, 80)
  const admitted = new Set<Address>()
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
    if (!allowed(ip)) return json({ reason: 'Too many demo account requests. Try again later.' }, 429)
    if (active) return json({ reason: 'The demo sponsor is busy. Try again in a moment.' }, 429)
    active = true
    const key = owner.toLowerCase() as Hex
    try {
      if (await sponsor.chainId() !== aevum.id) throw new Error('Unexpected chain')
      const account = await sponsor.predict(key, guardian)
      let snapshot = await sponsor.inspect(account)
      const proofs: Proofs = { created: snapshot.created, deposited: snapshot.deposited, funded: snapshot.funded }
      if (snapshot.exists && !snapshot.created) {
        // Older accounts are reopened. If the creation and funding history is outside
        // the RPC window, leave their balances alone even if either balance is now zero.
        return json({ account, status: 'existing', transactions: proofs })
      }
      if (snapshot.exists && snapshot.deposited && snapshot.funded) {
        return json({ account, status: 'ready', transactions: proofs })
      }
      const balance = await sponsor.balances(snapshot.block)
      if (balance.native < nativeFloor || !snapshot.funded && balance.tokens < tokenFloor) {
        return json({ reason: 'The demo pot is empty. You can still explore the read-only account.' }, 503)
      }
      if (!admitted.has(account) && admitted.size >= 24) {
        return json({ reason: 'The demo sponsor has reached its account limit. Try again later.' }, 429)
      }
      admitted.add(account)
      if (!snapshot.exists) {
        proofs.created = await sponsor.write('created', snapshot, account, key, guardian)
        snapshot = await sponsor.inspect(account)
        if (snapshot.created !== proofs.created) throw new Error('Creation is not yet visible')
      }
      if (!snapshot.deposited) {
        proofs.deposited = await sponsor.write('deposited', snapshot, account, key, guardian)
        snapshot = await sponsor.inspect(account)
        if (snapshot.deposited !== proofs.deposited) throw new Error('Deposit is not yet visible')
      }
      if (!snapshot.funded) {
        proofs.funded = await sponsor.write('funded', snapshot, account, key, guardian)
        if ((await sponsor.inspect(account)).funded !== proofs.funded) throw new Error('Transfer is not yet visible')
      }
      return json({ account, status: 'ready', transactions: proofs })
    } catch {
      return json({ reason: 'Account setup could not confirm. Try again to resume setup.' }, 503)
    } finally {
      active = false
    }
  }
}

export function sponsorOnChain(rpc: string, signer: LocalAccount): Sponsor {
  const client = publicClient(rpc)
  const wallet = createWalletClient({ chain: aevum, transport: transport(rpc), account: signer })
  const args = (owner: Hex, guardian: Address) => [owner, signer.address, guardian, 604_800, salt] as const
  return {
    chainId: () => client.getChainId(),
    predict: (owner, guardian) => client.readContract({ ...factory, functionName: 'getAddress', args: args(owner, guardian) }),
    async inspect(account) {
      const block = await client.getBlockNumber()
      if (!await client.getCode({ address: account, blockNumber: block })) return { exists: false, block }
      const fromBlock = block > 999n ? block - 999n : 0n
      const [created] = await client.getContractEvents({
        ...factory, eventName: 'AccountCreated', args: { account }, fromBlock, toBlock: block, strict: true,
      })
      if (!created) return { exists: true, block }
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
      const nonce = await client.getTransactionCount({ address: signer.address, blockNumber: block })
      if (nonce !== await client.getTransactionCount({ address: signer.address, blockTag: 'pending' })) {
        throw new Error('Sponsor transaction in progress')
      }
      const hash = step === 'created' ? await wallet.writeContract({
        ...factory, functionName: 'createAccount', args: args(owner, guardian), nonce,
      }) : step === 'deposited' ? await wallet.writeContract({
        ...entryPoint, functionName: 'depositTo', args: [account], value: gasDeposit, nonce,
      }) : await wallet.writeContract({
        ...token, functionName: 'transfer', args: [account, demoFunds], nonce,
      })
      const receipt = await client.waitForTransactionReceipt({ hash, timeout })
      if (receipt.status !== 'success') throw new Error('Sponsor transaction reverted')
      return hash
    },
  }
}

let handler: ReturnType<typeof createSponsorHandler> | undefined
export function POST(request: Request) {
  const { sponsor, sponsorEnabled, rpc } = demoConfig()
  if (!sponsor || !sponsorEnabled) return json({ reason: 'Demo account setup is unavailable.' }, 503)
  handler ??= createSponsorHandler(sponsorOnChain(rpc, sponsor))
  return handler(request)
}
