import { AEVUM_BUNDLER_URL, aevum } from '@quantum-brake/brake-sdk'
import { createPublicClient, http, isAddressEqual, type Address, type Hex } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import deployment from '../../deployments/44005.json' with { type: 'json' }
import { address } from './http.ts'

export const factoryAddress = deployment.contracts.BrakeAccountFactory.address as Address
export const verifierAddress = deployment.contracts.LmsVerifier.address as Address

export function signer(value: string | undefined) {
  if (!value || !/^0x[0-9a-f]{64}$/i.test(value)) return
  try { return privateKeyToAccount(value as Hex) } catch { return }
}

export function demoConfig() {
  const sponsor = signer(process.env.SPONSOR_PRIVATE_KEY)
  const relayer = signer(process.env.RELAYER_PRIVATE_KEY)
  const merchant = address(process.env.MERCHANT_ADDRESS)
  const master = process.env.AGENT_MASTER_SECRET
  const agentSecret = master && Buffer.byteLength(master) >= 32 ? master : undefined
  const self = process.env.SUBMIT_MODE === 'self'
  const rpc = process.env.RPC_URL ?? aevum.rpcUrls.default.http[0]
  return {
    sponsor, relayer, merchant, agentSecret, self, rpc,
    bundler: process.env.BUNDLER_URL ?? AEVUM_BUNDLER_URL,
    sponsorEnabled: Boolean(sponsor && merchant && isAddressEqual(sponsor.address, merchant)),
    agentEnabled: Boolean(merchant && agentSecret && (!self || relayer)),
  }
}

export function transport(url: string, signal?: AbortSignal, timeout = 6_000) {
  return http(url, { timeout, retryCount: 0, fetchOptions: { redirect: 'error', signal } })
}

export const publicClient = (url: string, signal?: AbortSignal, timeout?: number) =>
  createPublicClient({ chain: aevum, transport: transport(url, signal, timeout), cacheTime: 0, pollingInterval: 800 })

export const tiers = {
  basic: { amount: 50_000n, item: 'aevum-health/v1/summary', blocks: 1 },
  full: { amount: 500_000n, item: 'aevum-health/v1/full', blocks: 5 },
  'demo-basic': { amount: 10_000n, item: 'aevum-health/v1/demo-summary', blocks: 1 },
  'demo-full': { amount: 50_000n, item: 'aevum-health/v1/demo-full', blocks: 5 },
} as const

export const prices = { basic: tiers['demo-basic'].amount.toString(), full: tiers['demo-full'].amount.toString() }
