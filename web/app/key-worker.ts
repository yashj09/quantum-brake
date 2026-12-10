import { generateKey } from '@quantum-brake/lms'

const started = performance.now()
const { publicKey, state } = generateKey({
  onProgress(done) {
    if (done % 16 === 0) self.postMessage({ done })
  },
})
self.postMessage({ publicKey, state, elapsed: performance.now() - started }, {
  transfer: [publicKey.buffer as ArrayBuffer, state.seed.buffer as ArrayBuffer,
    state.tree.buffer as ArrayBuffer, state.I.buffer as ArrayBuffer],
})
