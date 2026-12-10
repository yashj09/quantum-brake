import { AEVUM_BUNDLER_URL, aevum } from '@quantum-brake/brake-sdk'

const allowedMethods = new Set([
  'eth_call', 'eth_getLogs', 'eth_blockNumber', 'eth_getBlockByNumber', 'eth_getTransactionReceipt',
  'eth_chainId', 'eth_getCode', 'eth_estimateUserOperationGas', 'eth_sendUserOperation',
  'eth_getUserOperationReceipt', 'eth_getUserOperationByHash', 'eth_supportedEntryPoints',
  'rundler_maxPriorityFeePerGas', 'eth_maxPriorityFeePerGas', 'eth_gasPrice', 'eth_getBalance',
])
const maxBytes = 64 * 1024

async function readBody(request: Request) {
  const reader = request.body?.getReader()
  if (!reader) return ''
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let bytes = 0
  let body = ''
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return body + decoder.decode()
      bytes += value.byteLength
      if (bytes > maxBytes) return null
      body += decoder.decode(value, { stream: true })
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
}

export function createRelayHandler(upstreams: { rpc: string; bundler: string }, forward = fetch) {
  return async (request: Request) => {
    const error = (message: string, httpStatus: number, code: number, id: string | number | null = null) =>
      Response.json({ jsonrpc: '2.0', id, error: { code, message } }, { status: httpStatus, headers: { 'cache-control': 'no-store' } })

    if (request.method !== 'POST') return error('Use POST', 405, -32600)
    if (Number(request.headers.get('content-length')) > maxBytes) return error('Body exceeds 64 KiB', 413, -32600)
    let body: unknown
    try {
      const text = await readBody(request)
      if (text === null) return error('Body exceeds 64 KiB', 413, -32600)
      body = JSON.parse(text)
    } catch {
      return error('Invalid JSON', 400, -32700)
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return error('Expected one JSON-RPC request', 400, -32600)
    const { target, jsonrpc, method, id, params } = body as Record<string, unknown>
    if ((target !== 'rpc' && target !== 'bundler') || jsonrpc !== '2.0' || typeof method !== 'string'
      || (id !== null && typeof id !== 'string' && typeof id !== 'number')
      || (params !== undefined && !Array.isArray(params))) {
      return error('Invalid JSON-RPC request', 400, -32600)
    }
    if (!allowedMethods.has(method)) return error('Method is not allowed', 403, -32601, id)

    try {
      const upstream = await forward(upstreams[target], {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc, method, id, params }), signal: AbortSignal.timeout(10_000),
        redirect: 'error',
      })
      return Response.json(await upstream.json(), { status: upstream.status, headers: { 'cache-control': 'no-store' } })
    } catch {
      return error('Upstream unavailable', 502, -32000, id)
    }
  }
}

export function POST(request: Request) {
  return createRelayHandler({
    rpc: process.env.RPC_URL ?? aevum.rpcUrls.default.http[0],
    bundler: process.env.BUNDLER_URL ?? AEVUM_BUNDLER_URL,
  })(request)
}
