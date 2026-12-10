import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import {
  type Address, concat, createPublicClient, decodeFunctionData, encodeAbiParameters, getCreate2Address, type Hash,
  type Hex, http, isAddressEqual, keccak256, padHex, parseAbiParameters, parseEventLogs, stringToHex,
} from 'viem'
import { aevum, brakeAccountAbi, brakeAccountFactoryAbi } from '../src/index.ts'
import deployment from '../../../deployments/44005.json' with { type: 'json' }
import purchase from '../../../deployments/purchase-44005.json' with { type: 'json' }

const client = createPublicClient({ chain: aevum, transport: http(aevum.rpcUrls.default.http[0], { timeout: 15_000 }) })
assert.equal(await client.getChainId(), deployment.chainId, 'Unexpected chain ID')

const deterministicDeployer = '0x4e59b44847b379578588920cA78FbF26c0B4956C'
const entryPoint = deployment.entryPoint as Address
const token = deployment.token as Address
const verifier = deployment.contracts.LmsVerifier.address as Address
const factory = deployment.contracts.BrakeAccountFactory.address as Address

type AstNode = { nodeType: string; id: number; name?: string; mutability?: string; nodes?: AstNode[] }
type Artifact = {
  ast?: AstNode
  bytecode: { object: Hex }
  deployedBytecode: { object: Hex; immutableReferences?: Record<string, { start: number; length: number }[]> }
}

async function loadArtifact(name: string): Promise<Artifact> {
  const url = new URL(`../../../contracts/out/${name}.sol/${name}.json`, import.meta.url)
  return JSON.parse(await readFile(url, 'utf8'))
}

function verifyRuntime(
  name: string, artifact: Artifact, deployed: Hex, expectedImmutables: Record<string, Address>,
) {
  const local = Buffer.from(artifact.deployedBytecode.object.slice(2), 'hex')
  const remote = Buffer.from(deployed.slice(2), 'hex')
  assert.equal(remote.length, local.length, `${name} byte length differs`)
  const immutableRefs = Object.entries(artifact.deployedBytecode.immutableReferences ?? {})
  const definition = artifact.ast?.nodes?.find((node) => node.nodeType === 'ContractDefinition' && node.name === name)
  if (immutableRefs.length > 0) assert.ok(definition, 'Build with forge build --ast to identify immutable slots')

  const verified = new Set<string>()
  for (const [id, ranges] of immutableRefs) {
    const decl = definition?.nodes?.find((node) => node.id === Number(id) && node.mutability === 'immutable')
    assert.ok(decl?.name, `Unknown immutable declaration ${id}`)
    const expected = expectedImmutables[decl.name]
    assert.ok(expected && ranges.length, `No expected immutable value for ${decl.name}`)
    for (const { start, length } of ranges) {
      assert.ok(length > 0 && start >= 0 && start + length <= remote.length, 'Invalid immutable range')
      assert.equal(remote.subarray(start, start + length).toString('hex'), padHex(expected, { size: length }).slice(2).toLowerCase(),
        `Immutable ${decl.name} differs at byte ${start}`)
      remote.fill(0, start, start + length)
      local.fill(0, start, start + length)
    }
    verified.add(decl.name)
  }
  assert.deepEqual(verified, new Set(Object.keys(expectedImmutables)), 'Immutable declarations differ')
  assert.ok(remote.equals(local), 'Runtime differs outside immutable ranges')
  return local.length
}

async function verifyCreate2(
  name: string, address: Address, artifact: Artifact, record: { deployTx: string; blockNumber: number }, args: Hex,
) {
  const hash = record.deployTx as Hash
  const [tx, receipt] = await Promise.all([client.getTransaction({ hash }), client.getTransactionReceipt({ hash })])
  assert.equal(receipt.status, 'success')
  assert.equal(receipt.blockNumber, BigInt(record.blockNumber))
  assert.ok(tx.to && isAddressEqual(tx.to, deterministicDeployer), 'Unexpected deterministic deployer')
  const salt = keccak256(stringToHex(`quantum-brake/${name}/v1`))
  const bytecode = concat([artifact.bytecode.object, args])
  assert.equal(tx.input.toLowerCase(), concat([salt, bytecode]).toLowerCase(), 'Deployment initcode or constructor args differ')
  assert.ok(isAddressEqual(address, getCreate2Address({ from: deterministicDeployer, salt, bytecode })), 'CREATE2 address differs')
}

async function verifyDemoConstructor(artifact: Artifact, address: Address) {
  const hash = purchase.created as Hash
  const [tx, receipt] = await Promise.all([client.getTransaction({ hash }), client.getTransactionReceipt({ hash })])
  assert.equal(receipt.status, 'success')
  assert.ok(tx.to && isAddressEqual(tx.to, factory), 'Unexpected demo account factory')
  const call = decodeFunctionData({ abi: brakeAccountFactoryAbi, data: tx.input })
  assert.equal(call.functionName, 'createAccount')
  const [ownerKeyHash, safe, guardian, guardianMaxFreeze, salt] = call.args
  assert.ok(isAddressEqual(safe, purchase.merchant as Address) && isAddressEqual(guardian, safe), 'Unexpected demo safe or guardian')
  assert.equal(guardianMaxFreeze, 604_800)
  const logsFrom = (emitter: Address) => receipt.logs.filter((log) => isAddressEqual(log.address, emitter))
  const [created] = parseEventLogs({ abi: brakeAccountFactoryAbi, eventName: 'AccountCreated', logs: logsFrom(factory) })
  assert.ok(created && isAddressEqual(created.args.account, address)
    && created.args.ownerKeyHash === ownerKeyHash && isAddressEqual(created.args.safe, safe)
    && isAddressEqual(created.args.guardian, guardian) && created.args.guardianMaxFreeze === guardianMaxFreeze,
  'Factory creation event differs')
  const [initialOwner] = parseEventLogs({ abi: brakeAccountAbi, eventName: 'OwnerKeySet', logs: logsFrom(address) })
  const [initialGuardian] = parseEventLogs({ abi: brakeAccountAbi, eventName: 'GuardianSet', logs: logsFrom(address) })
  assert.ok(initialOwner && initialOwner.args.epoch === 0n && isAddressEqual(initialOwner.args.verifier, verifier)
    && initialOwner.args.keyHash === ownerKeyHash, 'Initial owner differs')
  assert.ok(initialGuardian && isAddressEqual(initialGuardian.args.guardian, guardian)
    && initialGuardian.args.maxFreeze === guardianMaxFreeze, 'Initial guardian differs')
  const args = encodeAbiParameters(
    parseAbiParameters('address, address, address, address, bytes32, address, uint32'),
    [entryPoint, token, safe, verifier, ownerKeyHash, guardian, guardianMaxFreeze],
  )
  const bytecode = concat([artifact.bytecode.object, args])
  assert.ok(isAddressEqual(address, getCreate2Address({ from: factory, salt, bytecode })), 'Demo CREATE2 address differs')
  return { ENTRY_POINT: entryPoint, TOKEN: token, SAFE: safe }
}

const rows = [
  '| Contract | Aevum address | Runtime bytes | Runtime and constructor |',
  '| --- | --- | ---: | --- |',
]
const failures: string[] = []
async function record(name: string, address: Address, verify: (artifact: Artifact, deployed: Hex) => Promise<number>) {
  try {
    const [artifact, code] = await Promise.all([loadArtifact(name), client.getCode({ address })])
    assert.ok(code && code !== '0x', 'No deployed bytecode')
    const size = await verify(artifact, code)
    rows.push(`| ${name} | \`${address}\` | ${size} | Match |`)
  } catch (error) {
    rows.push(`| ${name} | \`${address}\` | — | Failed |`)
    failures.push(`${name}: ${error instanceof Error ? error.message : String(error)}`)
  }
}

for (const [name, deploymentRecord] of Object.entries(deployment.contracts)) {
  const address = deploymentRecord.address as Address
  await record(name, address, async (artifact, code) => {
    assert.equal(keccak256(code), deploymentRecord.codeHash, 'Deployment record code hash differs')
    const immutables: Record<string, Address> = name === 'BrakeAccountFactory'
      ? { ENTRY_POINT: entryPoint, TOKEN: token, VERIFIER: verifier } : {}
    const args = name === 'BrakeAccountFactory'
      ? encodeAbiParameters(parseAbiParameters('address, address, address'), [entryPoint, token, verifier]) : '0x'
    const size = verifyRuntime(name, artifact, code, immutables)
    await verifyCreate2(name, address, artifact, deploymentRecord, args)
    return size
  })
}
await record('BrakeAccount', purchase.account as Address, async (artifact, code) =>
  verifyRuntime('BrakeAccount', artifact, code, await verifyDemoConstructor(artifact, purchase.account as Address)),
)

const table = rows.join('\n')
console.log(table)
const notes = [
  'Runtime bytes were read from QDay Aevum testnet (chain 44005) and compared with local Foundry artifacts.',
  'The check verifies each immutable against its constructor value before masking those byte ranges for the runtime comparison.',
  'It also checks the deployment transactions and derives the CREATE2 addresses from local initcode.',
]
const output = ['# Aevum bytecode verification', table, notes.join(' '), ...failures.map((failure) => `- ${failure}`)].join('\n\n')
await writeFile(new URL('../../../deployments/verification.md', import.meta.url), output + '\n')
if (failures.length) {
  for (const failure of failures) console.error(failure)
  process.exitCode = 1
}
