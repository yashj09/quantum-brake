import { setTimeout as delay } from 'node:timers/promises'

export async function pollFor<T>(
  read: () => Promise<T | undefined>,
  message: string,
  { budget = 7_000, interval = 250 }: { budget?: number; interval?: number } = {},
): Promise<T> {
  const timeout = new AbortController()
  const failure = new Error(message)
  let timer: ReturnType<typeof setTimeout> | undefined
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      timeout.abort(failure)
      reject(failure)
    }, budget)
  })
  try {
    while (true) {
      const value = await Promise.race([read().catch(() => undefined), expired])
      if (value !== undefined) return value
      await Promise.race([delay(interval, undefined, { signal: timeout.signal }), expired])
      interval = Math.min(interval * 2, 1_000)
    }
  } finally {
    clearTimeout(timer)
  }
}
