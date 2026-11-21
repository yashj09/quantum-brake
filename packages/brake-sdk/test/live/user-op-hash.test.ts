import { createPublicClient, http } from 'viem'
import { entryPoint07Abi, entryPoint07Address, toPackedUserOperation } from 'viem/account-abstraction'
import { readContract } from 'viem/actions'
import { expect, test } from 'vitest'
import { aevum } from '../../src/chain.ts'
import { userOpHash } from '../../src/owner-account.ts'
import { setAllowanceOperation } from '../user-operation.ts'

const client = createPublicClient({ chain: aevum, transport: http(process.env.RPC_URL) })

test('the SDK userOpHash equals EntryPoint.getUserOpHash on live Aevum (read-only eth_call)', async () => {
  const onChain = await readContract(client, {
    abi: entryPoint07Abi,
    address: entryPoint07Address,
    functionName: 'getUserOpHash',
    args: [toPackedUserOperation(setAllowanceOperation)],
  })
  expect(userOpHash(aevum.id, setAllowanceOperation)).toBe(onChain)
})
