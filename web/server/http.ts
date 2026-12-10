import { getAddress, isAddress, zeroAddress, type Hash } from 'viem'

export const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { 'cache-control': 'no-store' } })

export function address(value: unknown) {
  if (typeof value === 'string' && isAddress(value) && value !== zeroAddress) return getAddress(value)
}

export async function objectBody(request: Request, keys: string[], optional: string[] = []) {
  if (request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json') return
  const reader = request.body?.getReader()
  if (!reader) return
  try {
    const decoder = new TextDecoder('utf-8', { fatal: true })
    let length = 0
    let text = ''
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      length += value.byteLength
      if (length > 1024) return
      text += decoder.decode(value, { stream: true })
    }
    const body: unknown = JSON.parse(text + decoder.decode())
    if (!body || typeof body !== 'object' || Array.isArray(body)) return
    if (keys.every((key) => Object.hasOwn(body, key)) && Object.keys(body).every((key) => keys.includes(key) || optional.includes(key))) {
      return body as Record<string, unknown>
    }
  } catch {
    return
  } finally {
    await reader.cancel().catch(() => {})
  }
}

// Fixed windows bound both request volume and memory in a warm instance.
export function rateLimit(windowMs: number, maxPerKey: number, maxTotal: number) {
  let end = 0
  let total = 0
  const keys = new Map<string, number>()
  return (key: string) => {
    const now = Date.now()
    if (now >= end) {
      keys.clear()
      end = now + windowMs
      total = 0
    }
    const count = keys.get(key) ?? 0
    if (total >= maxTotal || count >= maxPerKey) return false
    keys.set(key, count + 1)
    total++
    return true
  }
}

export function isHash(value: unknown): value is Hash {
  return typeof value === 'string' && /^0x[0-9a-f]{64}$/i.test(value)
}
