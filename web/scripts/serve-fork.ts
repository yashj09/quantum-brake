import { randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { extname } from 'node:path'
import { aevum, AEVUM_TUSD8, userOpHash } from '@quantum-brake/brake-sdk'
import { createTestClient, createWalletClient, numberToHex, parseEther, parseEventLogs, type Hash } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { entryPoint07Abi, entryPoint07Address, toPackedUserOperation, type UserOperation } from 'viem/account-abstraction'
import { mintOnFork } from '../../packages/brake-sdk/scripts/fork-fixture.ts'
import { agentOnChain, createAgentHandler } from '../api/agent.ts'
import { configuration } from '../api/config.ts'
import { createReportHandler } from '../api/report.ts'
import { createSponsorHandler, sponsorOnChain } from '../api/sponsor.ts'
import { createRelayHandler } from '../api/relay.ts'
import { demoConfig } from '../server/demo.ts'
import { json } from '../server/http.ts'
import { localFork } from './local-fork.ts'
import { pages } from './pages.ts'
import { serveApi } from './serve-api.ts'

const mime = new Map([
  ['.html', 'text/html'], ['.js', 'text/javascript'], ['.css', 'text/css'], ['.png', 'image/png'],
  ['.svg', 'image/svg+xml'], ['.webmanifest', 'application/manifest+json'], ['.webp', 'image/webp'],
])
const assets = new Set(['/app/', '/styles.css', '/favicon.svg', '/app/wallet.css', '/app/wallet.js', '/app/key-worker.js',
  '/app/service-worker.js', '/app/manifest.webmanifest', '/app/icon-192.png', '/app/icon-512.png',
  '/', '/receipt.js', '/copy.js', '/media/approval.webp', '/media/activity.webp', ...pages.map((page) => `/${page}/`)])

export async function serveFork(rpcUrl: string, enableDemo = false, { lagSponsorReads = false } = {}) {
  const { client, wallet, relayer, transport } = await localFork(rpcUrl)
  const transactions = new Map<Hash, Hash>()
  const localBundler = 'http://localhost/fixture-bundler'
  // Bundler-shaped adapter for the browser. Estimation is local and writes use EntryPoint.handleOps on the fork. The production relay uses its configured upstream instead.
  const relay = createRelayHandler({ rpc: rpcUrl, bundler: localBundler }, async (url, init) => {
    if (url !== localBundler) return fetch(url, init)
    const { id, method, params } = JSON.parse(init?.body as string)
    let result: unknown
    try {
      switch (method) {
        case 'rundler_maxPriorityFeePerGas':
          result = numberToHex(1_000_000_000n)
          break
        case 'eth_estimateUserOperationGas': {
          const operation = params[0]
          const callGas = await client.estimateGas({
            account: entryPoint07Address, to: operation.sender, data: operation.callData,
          })
          result = {
            callGasLimit: numberToHex(callGas + 15_000n), verificationGasLimit: numberToHex(350_000n),
            preVerificationGas: numberToHex(72_000n),
          }
          break
        }
        case 'eth_sendUserOperation': {
          const raw = params[0]
          if (params[1]?.toLowerCase() !== entryPoint07Address.toLowerCase()) throw new Error('Expected EntryPoint v0.7')
          const operation: UserOperation<'0.7'> = {
            sender: raw.sender, callData: raw.callData, signature: raw.signature,
            nonce: BigInt(raw.nonce), callGasLimit: BigInt(raw.callGasLimit),
            verificationGasLimit: BigInt(raw.verificationGasLimit), preVerificationGas: BigInt(raw.preVerificationGas),
            maxFeePerGas: BigInt(raw.maxFeePerGas), maxPriorityFeePerGas: BigInt(raw.maxPriorityFeePerGas),
          }
          const hash = userOpHash(aevum.id, operation)
          if (!transactions.has(hash)) {
            const tx = await wallet.writeContract({
              address: entryPoint07Address, abi: entryPoint07Abi, functionName: 'handleOps',
              args: [[toPackedUserOperation(operation)], relayer.address],
            })
            transactions.set(hash, tx)
          }
          result = hash
          break
        }
        case 'eth_getUserOperationReceipt': {
          const hash: Hash = params[0]
          const tx = transactions.get(hash)
          const receipt = tx && await client.getTransactionReceipt({ hash: tx }).catch(() => undefined)
          const event = receipt && parseEventLogs({
            abi: entryPoint07Abi, eventName: 'UserOperationEvent', logs: receipt.logs,
          }).find((log) => log.args.userOpHash === hash)
          result = event && receipt ? {
            ...event.args, entryPoint: entryPoint07Address, logs: receipt.logs, receipt,
          } : null
          break
        }
        default:
          throw new Error('Method is not available in the local bundler')
      }
      return new Response(JSON.stringify(
        { jsonrpc: '2.0', id, result }, (_, value: unknown) => typeof value === 'bigint' ? numberToHex(value) : value,
      ), { headers: { 'content-type': 'application/json' } })
    } catch (error) {
      return Response.json({ jsonrpc: '2.0', id, error: { code: -32000, message: error instanceof Error ? error.message : String(error) } })
    }
  })

  const { merchant } = demoConfig()
  const demo = enableDemo ? await (async () => {
    const fork = createTestClient({ mode: 'anvil', chain: aevum, transport })
    const sponsorSigner = privateKeyToAccount(generatePrivateKey())
    const agentRelayer = privateKeyToAccount(generatePrivateKey())
    await fork.setBalance({ address: sponsorSigner.address, value: parseEther('1') })
    await fork.setBalance({ address: agentRelayer.address, value: parseEther('1') })
    await mintOnFork({ rpcUrl, token: AEVUM_TUSD8, to: sponsorSigner.address, amount: 1_000_000n })
    // The first read of a storage slot can wait on the archive RPC behind Anvil.
    const sponsor = sponsorOnChain(rpcUrl, sponsorSigner, { rpcTimeout: 25_000 })
    const { inspect } = sponsor
    let lastReceiptBlock: bigint | undefined
    let staleReads = 0
    if (lagSponsorReads) {
      sponsor.inspect = async (account, minBlock) => {
        if (minBlock !== undefined) {
          if (minBlock !== lastReceiptBlock) {
            lastReceiptBlock = minBlock
            staleReads = 2
          }
          if (staleReads > 0) {
            staleReads--
            return { exists: false, block: minBlock - 1n }
          }
        }
        return inspect(account, minBlock)
      }
    }
    return {
      config: (request: Request) => configuration(request, {
        merchant: sponsorSigner.address, sponsorConfigured: true, agentConfigured: true,
      }),
      sponsor: createSponsorHandler(sponsor),
      agent: createAgentHandler(agentOnChain(client, {
        mode: 'self', relayer: createWalletClient({ chain: aevum, account: agentRelayer, transport }),
      }), randomBytes(32).toString('hex'), sponsorSigner.address),
      report: createReportHandler(client, sponsorSigner.address),
    }
  })() : {
    config: (request: Request) => configuration(request, { sponsorConfigured: false, agentConfigured: false }),
    sponsor: async () => json({ reason: 'Demo sponsorship is disabled on this fork.' }, 503),
    agent: async () => json({ reason: 'Demo agent is disabled on this fork.' }, 503),
    report: merchant ? createReportHandler(client, merchant)
      : async () => json({ reason: 'Configure the merchant address.' }, 503),
  }
  return serveApi({
    ...demo,
    relay,
    // A fork's new blocks are private to anvil. Its activity comes from the local RPC.
    logs: async () => Response.json({ items: [], next_page_params: null }),
    async staticFiles(url, response) {
      if (!assets.has(url.pathname)) { response.writeHead(404).end(); return }
      const path = url.pathname.endsWith('/') ? `${url.pathname}index.html` : url.pathname
      const content = await readFile(new URL(`../dist${path}`, import.meta.url))
      response.writeHead(200, { 'content-type': mime.get(extname(path))!, 'cache-control': 'no-store' }).end(content)
    },
  })
}

if (import.meta.main) {
  const server = await serveFork(process.env.RPC_URL ?? 'http://127.0.0.1:8545', process.env.FORK_DEMO === '1')
  const port = Number(process.env.PORT ?? 3000)
  server.listen(port, '127.0.0.1', () => console.log(`Fork app listening at http://127.0.0.1:${port}/app/`))
}
