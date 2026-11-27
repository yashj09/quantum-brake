const cacheName = 'quantum-brake-wallet-v1'
const appPath = '/app/'
const shell = new Set([appPath, '/styles.css', '/favicon.svg', '/app/wallet.css', '/app/wallet.js'])

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(cacheName).then((cache) => cache.addAll([...shell])))
})

self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys().then((names) => Promise.all(
    names.filter((name) => name.startsWith('quantum-brake-wallet-') && name !== cacheName)
      .map((name) => caches.delete(name)),
  )))
})

self.addEventListener('fetch', (event) => {
  const { request } = event
  const url = new URL(request.url)
  if (request.method !== 'GET' || url.origin !== self.location.origin || !shell.has(url.pathname)) return
  event.respondWith(fetch(request).catch(async () =>
    (await caches.match(url.pathname, { cacheName })) ?? Response.error(),
  ))
})
