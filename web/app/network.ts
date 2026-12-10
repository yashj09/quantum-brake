import { aevum, AEVUM_TUSD8, brakeAccountAbi } from '@quantum-brake/brake-sdk'
import {
  type Address, createPublicClient, custom, erc20Abi, isAddressEqual, RpcRequestError, zeroAddress,
} from 'viem'
import { createBundlerClient } from 'viem/account-abstraction'

let requestId = 0
export function relay(target: 'rpc' | 'bundler') {
  return custom({
    async request({ method, params }) {
      const body = { jsonrpc: '2.0', id: ++requestId, method, params }
      const response = await fetch('/api/relay/', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ target, ...body }), signal: AbortSignal.timeout(12_000), cache: 'no-store',
      })
      const payload = await response.json()
      if (payload.error) throw new RpcRequestError({ body, error: payload.error, url: response.url })
      if (!response.ok || !('result' in payload)) throw new Error('The network relay is unavailable')
      return payload.result
    },
  }, { retryCount: 0 })
}

export const client = createPublicClient({ chain: aevum, transport: relay('rpc'), cacheTime: 0 })
export const bundler = createBundlerClient({ client, transport: relay('bundler'), pollingInterval: 2_000 })
export const explorer = aevum.blockExplorers.default.url
export const accountContract = (address: Address) => ({ address, abi: brakeAccountAbi } as const)

export async function readAccount(address: Address) {
  const block = await client.getBlock({ blockTag: 'latest' })
  const { number: blockNumber, timestamp: now } = block
  const at = { ...accountContract(address), blockNumber }
  const [token, allowance, spent, guardian, pendingCount, balance, owner, bitmap] = await Promise.all([
    client.readContract({ ...at, functionName: 'TOKEN' }),
    client.readContract({ ...at, functionName: 'allowance' }),
    client.readContract({ ...at, functionName: 'spentToday' }),
    client.readContract({ ...at, functionName: 'guardian' }),
    client.readContract({ ...at, functionName: 'openPendingCount' }),
    client.readContract({ blockNumber, address: AEVUM_TUSD8, abi: erc20Abi, functionName: 'balanceOf', args: [address] }),
    client.readContract({ ...at, functionName: 'ownerKey' }),
    client.readContract({ ...at, functionName: 'leafBitmap' }),
  ])
  if (!isAddressEqual(token, AEVUM_TUSD8)) throw new Error('Unexpected payment token')
  const status = guardian.frozenUntil > now ? 'Frozen' : allowance.sessionKey === zeroAddress ? 'No allowance'
    : BigInt(allowance.validUntil) <= now ? 'Expired' : 'Active'
  return { blockNumber, now, allowance, spent, guardian, pendingCount, balance, owner, bitmap, status }
}
