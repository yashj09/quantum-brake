import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { setTimeout as sleep } from 'node:timers/promises'
import { aevum } from '@quantum-brake/brake-sdk'
import { createPublicClient, createTestClient, http } from 'viem'
import { serveFork } from '../scripts/serve-fork.ts'

export async function withFork<T>(demo: boolean, run: (urls: { rpcUrl: string; origin: string }) => Promise<T>) {
  const reserved = createServer().listen(0, '127.0.0.1')
  await once(reserved, 'listening')
  const bound = reserved.address()
  assert.ok(bound && typeof bound !== 'string')
  reserved.close()
  await once(reserved, 'close')
  const rpcUrl = `http://127.0.0.1:${bound.port}`
  const args = [
    '--host', '127.0.0.1', '--port', String(bound.port), '--chain-id', String(aevum.id), '--hardfork', 'shanghai',
    '--fork-url', process.env.FORK_URL ?? aevum.rpcUrls.default.http[0], '--no-fork-node-info', '--silent',
  ]
  if (process.env.FORK_BLOCK) args.push('--fork-block-number', process.env.FORK_BLOCK)
  const anvil = spawn('anvil', args, { stdio: ['ignore', 'ignore', 'inherit'] })
  const stop = () => { anvil.kill() }
  process.once('exit', stop)
  let spawnError: Error | undefined
  anvil.on('error', (error) => { spawnError = error })

  let server: Awaited<ReturnType<typeof serveFork>> | undefined
  try {
    const probe = createPublicClient({ transport: http(rpcUrl, { timeout: 600, retryCount: 0 }) })
    for (let attempt = 0; ; attempt++) {
      if (spawnError) throw spawnError
      assert.equal(anvil.exitCode, null, 'Anvil exited before the fork was ready')
      if ((await probe.request({ method: 'web3_clientVersion' }).catch(() => '')).startsWith('anvil/')) break
      assert.ok(attempt < 180, 'Local anvil fork did not start')
      await sleep(250)
    }
    server = (await serveFork(rpcUrl, demo, { lagSponsorReads: demo })).listen(0, '127.0.0.1')
    await once(server, 'listening')
    if (demo) {
      const miner = createTestClient({ mode: 'anvil', transport: http(rpcUrl) })
      await miner.setIntervalMining({ interval: 12 })
      console.log('Onboarding fork mines every 12 s')
    }
    const address = server.address()
    assert.ok(address && typeof address !== 'string')
    const origin = `http://127.0.0.1:${address.port}`

    return await run({ rpcUrl, origin })
  } finally {
    server?.closeAllConnections()
    server?.close()
    if (anvil.exitCode === null && anvil.signalCode === null && !spawnError) {
      const closed = once(anvil, 'close')
      stop()
      await closed
    }
    process.off('exit', stop)
  }
}
