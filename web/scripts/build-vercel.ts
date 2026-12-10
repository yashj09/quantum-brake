import { cp, rm, writeFile } from 'node:fs/promises'
import { isBuiltin } from 'node:module'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { pages } from './pages.ts'

const web = new URL('../', import.meta.url)
const output = new URL('.vercel/output/', web)
const functions = ['agent', 'config', 'history', 'relay', 'report', 'sponsor']

await rm(output, { recursive: true, force: true })
const { metafile } = await build({
  absWorkingDir: fileURLToPath(web),
  entryPoints: functions.map((name) => ({ in: `api/${name}.ts`, out: `api/${name}.func/index` })),
  outdir: fileURLToPath(new URL('functions/', output)),
  outExtension: { '.js': '.mjs' },
  bundle: true,
  platform: 'node',
  target: 'node24',
  format: 'esm',
  metafile: true,
  logLevel: 'info',
})

for (const [file, { imports }] of Object.entries(metafile.outputs)) {
  for (const { path, external } of imports) {
    if (external && !isBuiltin(path)) throw new Error(`${file} has an unbundled import of ${path}`)
  }
}

const writeJson = (path: string, config: object) =>
  writeFile(new URL(path, output), JSON.stringify(config, null, 2) + '\n')

await Promise.all([
  cp(new URL('dist/', web), new URL('static/', output), { recursive: true }),
  ...functions.map((name) => writeJson(`functions/api/${name}.func/.vc-config.json`, {
    runtime: 'nodejs24.x',
    handler: 'index.mjs',
    launcherType: 'Nodejs',
    shouldAddHelpers: false,
    supportsResponseStreaming: true,
    ...(name === 'agent' || name === 'sponsor' ? { maxDuration: 60 } : {}),
  })),
])

await writeJson('config.json', {
  version: 3,
  routes: [
    // Match Vercel's trailingSlash redirects, including the .well-known exception.
    { src: '^/\\.well-known(?:/.*)?$' },
    { src: '^/((?:[^/]+/)*[^/\\.]+)$', headers: { Location: '/$1/' }, status: 308 },
    { src: '^/((?:[^/]+/)*[^/]+\\.\\w+)/$', headers: { Location: '/$1' }, status: 308 },
    { src: '^/$', dest: '/index.html' },
    { src: '^/app/$', dest: '/app/index.html' },
    ...pages.map((page) => ({ src: `^/${page}/$`, dest: `/${page}/index.html` })),
    { src: `^/api/(${functions.join('|')})/$`, dest: '/api/$1' },
    { handle: 'filesystem' },
  ],
})
