import { createServer } from 'node:http'
import { Readable } from 'node:stream'
import type { ReadableStream as NodeReadableStream } from 'node:stream/web'
import { pipeline } from 'node:stream/promises'
import { GET } from '../api/report.ts'
import { GET as history } from '../api/history.ts'
import { POST } from '../api/relay.ts'

export function serveApi({ report = GET, relay = POST, logs = history, staticFiles }: {
  report?: typeof GET; relay?: typeof POST; logs?: typeof history;
  staticFiles?: (url: URL, response: import('node:http').ServerResponse) => Promise<void>
} = {}) {
  return createServer(async (request, response) => {
    try {
      const url = new URL(request.url ?? '/', 'http://127.0.0.1')
      const method = request.method ?? 'GET'
      const handler = url.pathname.replace(/\/$/, '') === '/api/report' ? report
        : url.pathname.replace(/\/$/, '') === '/api/relay' ? relay
        : url.pathname.replace(/\/$/, '') === '/api/history' ? logs : undefined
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
