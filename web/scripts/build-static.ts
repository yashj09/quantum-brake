import { cp, mkdir } from 'node:fs/promises'

const web = new URL('../', import.meta.url)
const output = new URL('dist/', web)
await mkdir(output, { recursive: true })
await Promise.all(['app', 'favicon.svg', 'index.html', 'receipt.js', 'styles.css'].map((name) =>
  cp(new URL(name, web), new URL(name, output), { recursive: true }),
))
