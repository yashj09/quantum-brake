// Test fixture for a local anvil fork: gives an address tUSD8 through the token's own mint, as the token's master
// minter. anvil impersonates that address, so no key is involved, and the fixture refuses any node but anvil.
import { type Address, createPublicClient, createTestClient, http, parseAbi, parseEther, publicActions, walletActions } from 'viem'
import { aevum } from '../src/chain.ts'

const fiatTokenAbi = parseAbi([
  'function masterMinter() view returns (address)',
  'function configureMinter(address minter, uint256 minterAllowedAmount) returns (bool)',
  'function mint(address to, uint256 amount) returns (bool)',
])

export async function mintOnFork({
  rpcUrl,
  token,
  to,
  amount,
}: {
  rpcUrl: string
  token: Address
  to: Address
  amount: bigint
}) {
  if (new URL(rpcUrl).hostname !== '127.0.0.1') throw new Error('mintOnFork requires the local rehearsal fork')
  const transport = http(rpcUrl, { timeout: 30_000, retryCount: 0 })
  const clientVersion = await createPublicClient({ transport }).request({ method: 'web3_clientVersion' })
  if (!clientVersion.startsWith('anvil/')) throw new Error(`mintOnFork runs only on anvil, not on ${clientVersion}`)
  const fork = createTestClient({ mode: 'anvil', chain: aevum, transport })
    .extend(publicActions)
    .extend(walletActions)

  const masterMinter = await fork.readContract({ abi: fiatTokenAbi, address: token, functionName: 'masterMinter' })
  await fork.setBalance({ address: masterMinter, value: parseEther('1') })
  await fork.impersonateAccount({ address: masterMinter })
  const send = async (functionName: 'configureMinter' | 'mint', recipient: Address) => {
    const hash = await fork.writeContract({
      account: masterMinter,
      abi: fiatTokenAbi,
      address: token,
      functionName,
      args: [recipient, amount],
    })
    const receipt = await fork.waitForTransactionReceipt({ hash })
    if (receipt.status !== 'success') throw new Error(`${functionName} reverted on the fork`)
  }
  try {
    await send('configureMinter', masterMinter)
    await send('mint', to)
  } finally {
    await fork.stopImpersonatingAccount({ address: masterMinter })
  }
}
