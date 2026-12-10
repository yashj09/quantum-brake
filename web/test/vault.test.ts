import assert from 'node:assert/strict'
import { test } from 'node:test'
import { I_BYTES, M, SEED_BYTES, TREE_NODES, type LmsState } from '@quantum-brake/lms'
import { decryptState, encryptState, encryptVault, parseBackup, unlockVault } from '../app/vault-crypto.ts'
import { approvalsLeft, signOnce, type Bitmap } from '../app/vault-sign.ts'

function state(nextLeaf: number): LmsState {
  return {
    seed: new Uint8Array(SEED_BYTES).fill(17), I: new Uint8Array(I_BYTES).fill(4),
    tree: new Uint8Array(TREE_NODES * M).fill(64), nextLeaf,
  }
}

test('an encrypted vault survives backup round trip and rejects other passwords', async () => {
  const original = state(3)
  const password = 'unit test password'
  const { envelope } = await encryptVault(original, password)
  const restored = parseBackup(JSON.stringify(envelope))
  assert.deepEqual((await unlockVault(restored, password)).state, original)
  await assert.rejects(unlockVault(restored, 'incorrect password'), /Incorrect password/)
})

test('v1 wraps a random 256-bit data key separately from the encrypted payload', async () => {
  const original = state(3)
  const password = 'unit test password'
  const { envelope, dataKey } = await encryptVault(original, password)
  const other = await encryptVault(original, password)
  const wrap = envelope.unlock.password
  assert.equal(envelope.version, 1)
  assert.equal(wrap.kdf, 'PBKDF2-SHA-256')
  assert.equal(wrap.iterations, 600000)
  assert.equal(atob(wrap.salt).length, 16)
  assert.equal(atob(wrap.wrappedKey.iv).length, 12)
  assert.equal(atob(wrap.wrappedKey.ciphertext).length, 48)
  assert.notEqual(wrap.salt, other.envelope.unlock.password.salt)
  await assert.rejects(decryptState(envelope.payload, other.dataKey))
  const updated = await encryptState(state(4), dataKey)
  assert.notEqual(updated.iv, envelope.payload.iv)
  assert.deepEqual((await unlockVault({ ...envelope, payload: updated }, password)).state, state(4))
})

const used: Bitmap = [4n, 0n, 0n, 0n]

test('a failed bitmap read refuses to reserve an approval or sign', async () => {
  await assert.rejects(signOnce<number>({
    exclusive: (work) => work(),
    load: async () => state(2),
    readBitmap: async () => { throw new Error('bitmap unavailable') },
    persist: async () => assert.fail('approval was reserved'),
    produce: () => assert.fail('signature was produced'),
  }), /bitmap unavailable/)
})

test('signing skips used approvals and waits for durable writes; concurrent work waits on the same lock', async () => {
  const log: string[] = []
  let releaseWrite!: () => void
  const write = new Promise<void>((resolve) => { releaseWrite = resolve })
  let signalWrite!: () => void
  const enteredWrite = new Promise<void>((resolve) => { signalWrite = resolve })
  let next = 2
  let tail = Promise.resolve()
  const attempts = () => signOnce<number>({
    exclusive(work) {
      const result = tail.then(work)
      tail = result.then(() => {}, () => {})
      return result
    },
    async load() { log.push(`load ${next}`); return state(next) },
    async readBitmap() { log.push('read'); return used },
    async persist(updated) {
      log.push(`writing ${updated.nextLeaf}`)
      signalWrite()
      await write
      next = updated.nextLeaf
      log.push(`saved ${next}`)
    },
    produce(_, q) {
      assert.equal(next, q + 1)
      log.push(`signed ${q}`)
      return q
    },
  })
  const first = attempts()
  await enteredWrite
  const second = attempts()
  await Promise.resolve()
  assert.deepEqual(log, ['load 2', 'read', 'writing 4'])
  releaseWrite()
  assert.deepEqual(await Promise.all([first, second]), [3, 4])
  assert.deepEqual(log, ['load 2', 'read', 'writing 4', 'saved 4', 'signed 3',
    'load 4', 'read', 'writing 5', 'saved 5', 'signed 4'])
  assert.equal(approvalsLeft(2, used), 1021)
})

test('a failed durable write never releases a signature', async () => {
  await assert.rejects(signOnce<number>({
    exclusive: (work) => work(),
    load: async () => state(2),
    readBitmap: async () => used,
    persist: async () => { throw new Error('write failed') },
    produce: () => assert.fail('signature was produced'),
  }), /write failed/)
})
