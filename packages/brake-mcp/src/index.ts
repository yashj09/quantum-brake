import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { readConfig } from './config.ts'
import { createServer } from './server.ts'

let config
try {
  config = readConfig(process.env)
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Invalid MCP configuration')
  process.exit(1)
}

try {
  const server = await createServer(config)
  await server.connect(new StdioServerTransport())
} catch {
  console.error('MCP startup failed. Check the configured Aevum RPC, chain 44005, and account.')
  process.exitCode = 1
}
