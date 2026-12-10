import { AEVUM_BUNDLER_URL, aevum } from '@quantum-brake/brake-sdk'
import { getAddress, isAddress, type Hex } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'

export function httpUrl(value: string, label: string) {
  const url = URL.canParse(value) ? new URL(value) : undefined
  if (!url || (url.protocol !== 'https:' && url.protocol !== 'http:')) {
    throw new Error(`${label} must be an HTTP(S) URL`)
  }
  return url
}

function signer(env: NodeJS.ProcessEnv, name: string) {
  const value = env[name]
  if (value && /^0x[0-9a-f]{64}$/i.test(value)) {
    try {
      return privateKeyToAccount(value as Hex)
    } catch {
      // Keep invalid key material out of startup errors.
    }
  }
  throw new Error(`${name} must be a valid 0x-prefixed ECDSA private key`)
}

export function readConfig(env: NodeJS.ProcessEnv) {
  if (!env.BRAKE_ACCOUNT || !isAddress(env.BRAKE_ACCOUNT)) {
    throw new Error('BRAKE_ACCOUNT must be a valid address')
  }
  const mode = env.SUBMIT_MODE ?? 'bundler'
  if (mode !== 'self' && mode !== 'bundler') throw new Error('SUBMIT_MODE must be bundler or self')

  return {
    address: getAddress(env.BRAKE_ACCOUNT),
    sessionKey: signer(env, 'BRAKE_SESSION_KEY'),
    rpcUrl: httpUrl(env.RPC_URL ?? aevum.rpcUrls.default.http[0], 'RPC_URL'),
    bundlerUrl: httpUrl(env.BUNDLER_URL ?? AEVUM_BUNDLER_URL, 'BUNDLER_URL'),
    appUrl: httpUrl(env.BRAKE_APP_URL ?? 'https://quantum-brake.vercel.app/app/', 'BRAKE_APP_URL'),
    submission: mode === 'self'
      ? { mode, relayer: signer(env, 'RELAYER_PRIVATE_KEY') } as const
      : { mode } as const,
  }
}
