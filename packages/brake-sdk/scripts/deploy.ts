// Runs contracts/script/Deploy.s.sol and writes the deployment record. Any arguments go to `forge script`.
//   node scripts/deploy.ts --rpc-url https://rpc-test.qday.info --account deployer
// A run against anvil writes deployments/fork/<chainId>.json, which git ignores; any other chain writes
// deployments/<chainId>.json.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type Address, createPublicClient, type Hash, http, isAddressEqual, keccak256 } from 'viem'
import { getChainId, getCode, readContract } from 'viem/actions'
import { brakeAccountFactoryAbi } from '../src/abi.ts'

export type ContractRecord = { address: Address; deployTx: Hash | null; blockNumber: number | null; codeHash: Hash }
export type DeploymentRecord = {
  chainId: number
  entryPoint: Address
  token: Address
  contracts: { LmsVerifier: ContractRecord; BrakeAccountFactory: ContractRecord }
}

type ForgeReceipt = { status: string; tx_hash: Hash; block_number: number; gas_used: number; contract_name: string }
type ForgeReturns = Record<'verifier' | 'factory' | 'verifierDeployed' | 'factoryDeployed', { value: string }>

const repo = (path: string) => fileURLToPath(new URL(`../../../${path}`, import.meta.url))

export async function deployContracts(forgeArgs: string[]) {
  const rpcUrl = forgeArgs[forgeArgs.indexOf('--rpc-url') + 1]
  if (!forgeArgs.includes('--rpc-url') || !rpcUrl) throw new Error('pass --rpc-url <url>')
  const client = createPublicClient({ transport: http(rpcUrl) })
  const chainId = await getChainId(client)
  const isAnvil = (await client.request({ method: 'web3_clientVersion' })).startsWith('anvil/')
  const path = repo(isAnvil ? `deployments/fork/${chainId}.json` : `deployments/${chainId}.json`)

  // stdin stays a terminal so forge can prompt for a keystore password.
  const forge = spawnSync('forge', ['script', 'script/Deploy.s.sol:Deploy', '--broadcast', '--json', ...forgeArgs], {
    cwd: repo('contracts'),
    stdio: ['inherit', 'pipe', 'inherit'],
    encoding: 'utf8',
    maxBuffer: 64 << 20,
  })
  if (forge.status !== 0) throw new Error(`forge script exited with ${forge.status}`)
  const lines = forge.stdout
    .split('\n')
    .filter((line) => line.startsWith('{'))
    .map((line) => JSON.parse(line))
  const returns: ForgeReturns = lines.find((line) => line.returns).returns
  const receipts: ForgeReceipt[] = lines.filter((line) => line.tx_hash)
  const failed = receipts.find((receipt) => receipt.status !== 'success')
  if (failed) throw new Error(`deploy transaction ${failed.tx_hash} failed`)

  const prior: DeploymentRecord | undefined = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : undefined
  async function contractRecord(name: keyof DeploymentRecord['contracts'], address: Address, deployed: boolean) {
    const code = await getCode(client, { address })
    if (!code) throw new Error(`${name} has no code at ${address}`)
    const receipt = receipts.find((r) => r.contract_name === name)
    if (deployed && !receipt) throw new Error(`forge reported no receipt for ${name}`)
    const earlier = prior?.contracts[name]
    const known = earlier && isAddressEqual(earlier.address, address) ? earlier : undefined
    return {
      address,
      deployTx: receipt?.tx_hash ?? known?.deployTx ?? null,
      blockNumber: receipt?.block_number ?? known?.blockNumber ?? null,
      codeHash: keccak256(code),
    }
  }

  const factory = returns.factory.value as Address
  const read = (functionName: 'ENTRY_POINT' | 'TOKEN') =>
    readContract(client, { abi: brakeAccountFactoryAbi, address: factory, functionName })
  const record: DeploymentRecord = {
    chainId,
    entryPoint: await read('ENTRY_POINT'),
    token: await read('TOKEN'),
    contracts: {
      LmsVerifier: await contractRecord(
        'LmsVerifier',
        returns.verifier.value as Address,
        returns.verifierDeployed.value === 'true',
      ),
      BrakeAccountFactory: await contractRecord(
        'BrakeAccountFactory',
        factory,
        returns.factoryDeployed.value === 'true',
      ),
    },
  }
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `${JSON.stringify(record, null, 2)}\n`)
  const gasUsed = receipts.reduce((sum, receipt) => sum + BigInt(receipt.gas_used), 0n)
  return { record, path, gasUsed }
}

if (import.meta.main) {
  const { record, path, gasUsed } = await deployContracts(process.argv.slice(2))
  for (const [name, contract] of Object.entries(record.contracts)) {
    console.log(`${name} ${contract.address}, deploy tx ${contract.deployTx ?? 'unknown'}`)
  }
  console.log(`deploy gas used: ${gasUsed}`)
  console.log(`wrote ${path}`)
}
