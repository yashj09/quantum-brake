import { aevum, AEVUM_TUSD8 } from '@quantum-brake/brake-sdk'
import type { Address } from 'viem'
import { entryPoint07Address } from 'viem/account-abstraction'
import { demoConfig, factoryAddress, verifierAddress } from '../server/demo.ts'
import { json } from '../server/http.ts'

export function configuration(request: Request, config: {
  merchant?: Address; sponsorConfigured: boolean; agentConfigured: boolean
}) {
  if (request.method !== 'GET') return json({ reason: 'Use GET.' }, 405)
  return json({
    chainId: aevum.id, factory: factoryAddress, verifier: verifierAddress,
    token: AEVUM_TUSD8, entryPoint: entryPoint07Address, ...config, merchant: config.merchant ?? null,
  })
}

export function GET(request: Request) {
  const { sponsorEnabled, merchant, agentEnabled } = demoConfig()
  return configuration(request, { merchant, sponsorConfigured: sponsorEnabled, agentConfigured: agentEnabled })
}
