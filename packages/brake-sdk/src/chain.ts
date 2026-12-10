import { defineChain } from 'viem'

export const aevum = defineChain({
  id: 44005,
  name: 'QDay Aevum testnet',
  nativeCurrency: { name: 'tQDAY', symbol: 'tQDAY', decimals: 18 },
  rpcUrls: { default: { http: ['https://rpc-test.qday.info'] } },
  blockExplorers: {
    default: {
      name: 'Aevum explorer',
      url: 'https://explorer-test.qday.info',
      apiUrl: 'https://explorer-test.qday.info/api',
    },
  },
  contracts: {
    multicall3: { address: '0xcA11bde05977b3631167028862bE2a173976CA11', blockCreated: 537_040 },
  },
  testnet: true,
})

export const AEVUM_BUNDLER_URL = 'https://bundler.qday.info'
export const AEVUM_TUSD8 = '0x456569838f1d43009A91ebA4263147Afd7233483' as const
