import { aevum } from '@quantum-brake/brake-sdk'
import { isAddress } from 'viem'

const cursorKeys = new Set(['block_number', 'index', 'items_count'])

export async function GET(request: Request) {
  const query = new URL(request.url).searchParams
  const account = query.get('account') ?? ''
  if (!isAddress(account)) return new Response('Invalid account', { status: 400 })
  const endpoint = new URL(`/api/v2/addresses/${account}/logs`, aevum.blockExplorers.default.url)
  for (const [key, value] of query) {
    if (key === 'account') continue
    if (!cursorKeys.has(key) || !/^\d{1,20}$/.test(value)) {
      return new Response('Invalid history cursor', { status: 400 })
    }
    endpoint.searchParams.set(key, value)
  }
  try {
    const upstream = await fetch(endpoint, { redirect: 'error', signal: AbortSignal.timeout(15_000) })
    if (!upstream.ok) throw new Error('Explorer could not load activity')
    return Response.json(await upstream.json(), { headers: { 'cache-control': 'no-store' } })
  } catch {
    return new Response('Explorer could not load activity', { status: 502, headers: { 'cache-control': 'no-store' } })
  }
}
