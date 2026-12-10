import { createHash } from 'node:crypto'
import { cp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { pages } from './pages.ts'

const web = new URL('../', import.meta.url)
const output = new URL('dist/', web)
const shell = ['app/index.html', 'app/wallet.css', 'app/manifest.webmanifest', 'app/icon-192.png', 'app/icon-512.png']
const site = ['favicon.svg', 'index.html', 'receipt.js', 'copy.js', 'styles.css', 'media/approval.webp', 'media/activity.webp',
  ...pages.map((page) => `${page}/index.html`)]
await rm(output, { recursive: true, force: true })
await Promise.all(['app/', 'media/', ...pages.map((page) => `${page}/`)].map((dir) =>
  mkdir(new URL(dir, output), { recursive: true }),
))
await Promise.all([...shell, ...site].map((name) =>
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

// The site keeps its guides on its own pages; no built page may send visitors to GitHub.
for (const file of await readdir(output, { recursive: true })) {
  if (!file.endsWith('.html')) continue
  if ((await readFile(new URL(file, output), 'utf8')).includes('github.com')) {
    throw new Error(`dist/${file} links to github.com. Link to an on-site page instead.`)
  }
}
