export class ApiError extends Error {
  readonly retryable: boolean

  constructor(message: string, retryable: boolean) {
    super(message)
    this.retryable = retryable
  }
}

function retryable(route: string, status: number, reason: string, allowUnsettled: boolean) {
  if (route === 'sponsor/' || route === 'agent/') {
    return status === 503 && reason.includes('could not confirm')
  }
  if (!route.startsWith('report/?')) return false
  return (status === 409 && reason === 'ReceiptUnavailable')
    || (status === 402 && (reason === 'SettlementTransactionUnavailable' || !allowUnsettled && reason === 'PaymentUnsettled'))
    || (status === 503 && reason === 'AevumUnavailable')
}

type Retry = {
  onRetry: () => void
  allowUnsettled?: boolean
  delay?: (ms: number) => Promise<void>
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

async function request(route: string, body?: object, timeout = 55_000) {
  const response = await fetch(`/api/${route}`, {
    cache: 'no-store', signal: AbortSignal.timeout(timeout),
    ...(body && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
  })
  return { response, data: await response.json() }
}

export async function api<T>(route: string, body?: object, retry?: Retry): Promise<T> {
  const delay = retry?.delay ?? sleep
  for (let attempt = 0; ; attempt++) {
    const { response, data } = await request(route, body)
    if (response.ok) return data as T
    const reason = typeof data.reason === 'string' ? data.reason : 'Could not confirm. Try again.'
    const transient = retryable(route, response.status, reason, retry?.allowUnsettled ?? false)
    if (!transient || !retry || attempt === 3) throw new ApiError(reason, transient)
    retry.onRetry()
    await delay(750 * (attempt + 1))
  }
}

export async function confirm<T, P extends { retryAfterMs: number }>(
  route: string, body: object, onPending: (pending: P) => object | void,
  { budget = 165_000, now = () => performance.now(), delay = sleep } = {},
): Promise<T> {
  const end = now() + budget
  let payload = body
  const waiting = () => new ApiError('The network is still confirming. Try again to resume.', true)
  const pause = async (ms: number) => {
    const remaining = end - now()
    if (remaining > 0) await delay(Math.min(ms, remaining))
  }
  while (now() < end) {
    const timeout = Math.max(1, Math.min(55_000, Math.ceil(end - now())))
    const result = await request(route, payload, timeout).catch((error) => {
      if (!(error instanceof DOMException && error.name === 'TimeoutError')) throw error
    })
    if (!result) {
      await pause(2_000)
      continue
    }
    const { response, data } = result
    if (response.status === 202) {
      payload = onPending(data as P) ?? payload
      await pause(Math.max(2_000, Math.min(4_000, Number(data.retryAfterMs) || 2_000)))
    } else {
      if (response.ok) return data as T
      const reason = typeof data.reason === 'string' ? data.reason : 'Could not confirm. Try again.'
      throw new ApiError(reason, retryable(route, response.status, reason, false))
    }
  }
  throw waiting()
}

export type Config = { merchant: `0x${string}` | null; sponsorConfigured: boolean; agentConfigured: boolean }
let configuration: Promise<Config> | undefined
// The app names the demo shop in the feed and onboarding reads the same response.
export const loadConfig = () => configuration ??= api<Config>('config/')
