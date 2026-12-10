import { createHash } from 'node:crypto'
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const web = new URL('../', import.meta.url)
const output = new URL('dist/', web)
const shell = ['app/index.html', 'app/wallet.css', 'app/manifest.webmanifest', 'app/icon-192.png', 'app/icon-512.png']
await rm(output, { recursive: true, force: true })
await mkdir(new URL('app/', output), { recursive: true })
await mkdir(new URL('media/', output), { recursive: true })
await Promise.all([...shell, 'favicon.svg', 'index.html', 'receipt.js', 'styles.css', 'media/approval.webp', 'media/activity.webp'].map((name) =>
  cp(new URL(name, web), new URL(name, output)),
))
await build({
  absWorkingDir: fileURLToPath(web),
  entryPoints: { wallet: 'app/wallet.ts', 'key-worker': 'app/key-worker.ts' },
  outdir: fileURLToPath(new URL('app/', output)),
  bundle: true, minify: true, format: 'esm', platform: 'browser', target: 'es2022', logLevel: 'info',
})
const digest = createHash('sha256')
for (const asset of [...shell, 'styles.css', 'favicon.svg', 'app/wallet.js', 'app/key-worker.js']) {
  digest.update(await readFile(new URL(asset, output)))
}
const worker = await readFile(new URL('app/service-worker.js', web), 'utf8')
await writeFile(new URL('app/service-worker.js', output), worker.replace('__BUILD_HASH__', digest.digest('hex').slice(0, 16)))
