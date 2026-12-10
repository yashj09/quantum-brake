import { createServer } from 'node:http'
import { Readable } from 'node:stream'
import type { ReadableStream as NodeReadableStream } from 'node:stream/web'
import { pipeline } from 'node:stream/promises'
import { GET } from '../api/report.ts'
import { GET as history } from '../api/history.ts'
import { POST } from '../api/relay.ts'
import { GET as configuration } from '../api/config.ts'
import { POST as sponsorAccount } from '../api/sponsor.ts'
import { GET as demoAgent } from '../api/agent.ts'

export function serveApi({ report = GET, relay = POST, logs = history, config = configuration, sponsor = sponsorAccount, agent = demoAgent, staticFiles }: {
  report?: typeof GET; relay?: typeof POST; logs?: typeof history;
  config?: typeof configuration; sponsor?: typeof sponsorAccount; agent?: typeof demoAgent;
  staticFiles?: (url: URL, response: import('node:http').ServerResponse) => Promise<void>
} = {}) {
  const handlers = new Map([
    ['/api/report', report], ['/api/relay', relay], ['/api/history', logs],
    ['/api/config', config], ['/api/sponsor', sponsor], ['/api/agent', agent],
  ])
  return createServer(async (request, response) => {
    try {
      const url = new URL(request.url ?? '/', 'http://127.0.0.1')
      const method = request.method ?? 'GET'
      const handler = handlers.get(url.pathname.replace(/\/$/, ''))
      if (!handler) {
        if (method === 'GET' && staticFiles) await staticFiles(url, response)
        else response.writeHead(404).end()
        return
      }
      const body = method === 'GET' || method === 'HEAD' ? undefined : Readable.toWeb(request) as ReadableStream<Uint8Array>
      const result = await handler(new Request(url, {
        method, headers: new Headers(request.headers as Record<string, string>), body,
        ...(body && { duplex: 'half' }),
      }))
      response.writeHead(result.status, Object.fromEntries(result.headers))
      if (result.body) await pipeline(Readable.fromWeb(result.body as NodeReadableStream), response)
      else response.end()
    } catch {
      if (!response.headersSent) response.writeHead(500)
      response.end()
    }
  })
}

if (import.meta.main) {
  const port = Number(process.env.PORT ?? 3000)
  serveApi().listen(port, '127.0.0.1', () => console.log(`API listening on http://127.0.0.1:${port}`))
}
