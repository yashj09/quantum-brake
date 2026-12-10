import { aevum } from '@quantum-brake/brake-sdk'
import { createPublicClient, createWalletClient, http } from 'viem'

export async function localFork(rpcUrl: string) {
  const url = new URL(rpcUrl)
  if (url.origin !== `http://127.0.0.1:${url.port}` || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('Use a local anvil RPC at http://127.0.0.1:<port>')
  }
  const transport = http(rpcUrl, { timeout: 15_000, retryCount: 0, fetchOptions: { redirect: 'error' } })
  const client = createPublicClient({ chain: aevum, transport })
  const [version, id] = await Promise.all([
    client.request({ method: 'web3_clientVersion' }), client.getChainId(),
  ])
  if (!version.startsWith('anvil/') || id !== aevum.id) throw new Error('Expected a local Aevum anvil fork')
  const [unlocked] = await createWalletClient({ chain: aevum, transport }).getAddresses()
  if (!unlocked) throw new Error('Anvil has no unlocked dev account')
  const wallet = createWalletClient({ chain: aevum, transport, account: unlocked })
  return { client, wallet, relayer: wallet.account, transport }
}
