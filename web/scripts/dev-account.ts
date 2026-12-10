import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { AEVUM_TUSD8, aevum, brakeAccountAbi, brakeAccountFactoryAbi, submitPay, toAgentAccount } from '@quantum-brake/brake-sdk'
import {
  type Address, bytesToHex, createTestClient, getAddress, isAddress, parseEther, walletActions,
} from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { entryPoint07Abi, entryPoint07Address } from 'viem/account-abstraction'
import deployment from '../../deployments/44005.json' with { type: 'json' }
import { mintOnFork } from '../../packages/brake-sdk/scripts/fork-fixture.ts'
import { localFork } from './local-fork.ts'

export async function devAccount(rpcUrl: string, ownerHash: string, guardianAddress: string) {
  if (!/^0x[0-9a-fA-F]{64}$/.test(ownerHash) || !isAddress(guardianAddress)) {
    throw new Error('Usage: dev-account.ts <owner key hash> <guardian address>')
  }
  const { client, wallet, relayer, transport } = await localFork(rpcUrl)
  const shop = relayer.address
  const sessionKey = privateKeyToAccount(generatePrivateKey())
  const args = [ownerHash as `0x${string}`, shop, getAddress(guardianAddress),
    604_800, bytesToHex(randomBytes(32))] as const
  const factory = { address: deployment.contracts.BrakeAccountFactory.address as Address, abi: brakeAccountFactoryAbi }
  const address = await client.readContract({ ...factory, functionName: 'getAddress', args })
  async function included(hash: `0x${string}`) {
    assert.equal((await client.waitForTransactionReceipt({ hash, pollingInterval: 300 })).status, 'success')
  }
  await included(await wallet.writeContract({ ...factory, functionName: 'createAccount', args }))
  await mintOnFork({ rpcUrl, token: AEVUM_TUSD8, to: address, amount: 2_000_000n })
  await included(await wallet.writeContract({
    address: entryPoint07Address, abi: entryPoint07Abi, functionName: 'depositTo', args: [address], value: parseEther('0.02'),
  }))

  // Anvil fixture only: impersonate EntryPoint to install the allowance without exporting the browser's owner key.
  // Browser approvals and the agent payment still go through live contract validation on the fork.
  const fork = createTestClient({ mode: 'anvil', chain: aevum, transport }).extend(walletActions)
  const funds = await client.getBalance({ address: entryPoint07Address })
  await fork.setBalance({ address: entryPoint07Address, value: funds + parseEther('1') })
  await fork.impersonateAccount({ address: entryPoint07Address })
  try {
    await included(await fork.writeContract({
      account: entryPoint07Address, address, abi: brakeAccountAbi, functionName: 'setAllowance',
      args: [{
        sessionKey: sessionKey.address, validUntil: Number((await client.getBlock()).timestamp + 3600n),
        perPaymentCap: 250_000n, dailyCap: 2_000_000n, maxBlockedPerDay: 3,
      }, [shop], []],
    }))
  } finally {
    await fork.stopImpersonatingAccount({ address: entryPoint07Address })
  }

  const account = await toAgentAccount({ client, address, sessionKey })
  const { payment, success, transactionHash } = await submitPay({
    client, account, submitter: { mode: 'self', relayer: wallet }, payee: shop,
    amount: 500_000n, ref: bytesToHex(randomBytes(32)),
  })
  assert.ok(success && payment?.outcome === 'Queued')
  return { address, pending: String(payment.id), queued: transactionHash }
}

if (import.meta.main) {
  const [owner, guardian] = process.argv.slice(2)
  const result = await devAccount(process.env.RPC_URL ?? 'http://127.0.0.1:8545', owner ?? '', guardian ?? '')
  console.log(JSON.stringify(result))
}
