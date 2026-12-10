import { encodePublicKey, M, sign, type LmsState } from '@quantum-brake/lms'
import { bytesToHex, hexToBytes, keccak256, type Hash, type Hex } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { clearState, decryptState, encryptState, encryptVault, parseBackup, unlockVault, unlockWithPasskey, wrapWithPasskey, type VaultEnvelope } from './vault-crypto.ts'
import { signOnce, type Bitmap } from './vault-sign.ts'

type StoredVault = { envelope: VaultEnvelope; ownerHash: Hash; publicKey: Hex; guardianKey?: Hex }
type Snapshot = { record?: StoredVault; frontier?: number }
type Generated = { publicKey: Uint8Array; state: LmsState; elapsed: number }

const exclusive = <T>(work: () => Promise<T>) => {
  if (!navigator.locks) throw new Error('This browser does not support safe vault access')
  return navigator.locks.request('qb-vault-sign', work)
}

function database(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('quantum-brake-vault', 1)
    request.onupgradeneeded = () => request.result.createObjectStore('vault')
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

async function read(): Promise<Snapshot> {
  const db = await database()
  return new Promise((resolve, reject) => {
    const tx = db.transaction('vault')
    const store = tx.objectStore('vault')
    const get = store.get('current')
    let snapshot: Snapshot = {}
    get.onsuccess = () => {
      const record = get.result as StoredVault | undefined
      if (!record) return
      const frontier = store.get(record.ownerHash)
      frontier.onsuccess = () => { snapshot = { record, frontier: frontier.result } }
    }
    tx.oncomplete = () => { db.close(); resolve(snapshot) }
    tx.onabort = () => { db.close(); reject(tx.error) }
  })
}

async function save(record: StoredVault, frontier?: number) {
  const db = await database()
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction('vault', 'readwrite', { durability: 'strict' })
    const store = tx.objectStore('vault')
    store.put(record, 'current')
    if (frontier !== undefined) store.put(frontier, record.ownerHash)
    tx.oncomplete = () => { db.close(); resolve() }
    tx.onabort = () => { db.close(); reject(tx.error) }
  })
}

function generate(progress: (done: number) => void): Promise<Generated> {
  return new Promise((resolve, reject) => {
    const worker = new Worker('/app/key-worker.js', { type: 'module' })
    worker.onmessage = ({ data }: MessageEvent<Generated | { done: number }>) => {
      if ('done' in data) progress(data.done)
      else {
        worker.terminate()
        resolve(data)
      }
    }
    worker.onerror = () => {
      worker.terminate()
      reject(new Error('Could not create a vault key in this browser'))
    }
  })
}

export class Vault {
  record?: StoredVault
  frontier?: number
  #dataKey?: CryptoKey

  get unlocked() { return this.#dataKey !== undefined }
  get guardian() { return this.record?.guardianKey ? privateKeyToAccount(this.record.guardianKey) : undefined }

  lock() { this.#dataKey = undefined }

  async refresh() {
    const { record, frontier } = await read()
    this.record = record
    this.frontier = frontier
  }

  async reset() {
    return exclusive(async () => {
      this.lock()
      const db = await database()
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction('vault', 'readwrite', { durability: 'strict' })
        tx.objectStore('vault').clear()
        tx.oncomplete = () => { db.close(); resolve() }
        tx.onabort = () => { db.close(); reject(tx.error) }
      })
      await this.refresh()
    })
  }

  async create(password: string, progress: (done: number) => void, mayUnlock: () => boolean) {
    return exclusive(async () => {
      if ((await read()).record) throw new Error('This browser already has a vault')
      const { state, publicKey, elapsed } = await generate(progress)
      try {
        const { envelope, dataKey } = await encryptVault(state, password)
        const pub = bytesToHex(publicKey)
        // This key can freeze or sweep only to the immutable safe address. It cannot approve payments.
        const record = { envelope, publicKey: pub, ownerHash: keccak256(pub), guardianKey: generatePrivateKey() }
        await save(record, 0)
        if (mayUnlock()) this.#dataKey = dataKey
        await this.refresh()
        return elapsed
      } finally {
        clearState(state)
      }
    })
  }

  async unlock(password: string, mayUnlock: () => boolean) {
    await this.refresh()
    if (!this.record) throw new Error('Create or restore a vault key first')
    const { dataKey, state } = await unlockVault(this.record.envelope, password)
    clearState(state)
    if (mayUnlock()) this.#dataKey = dataKey
  }

  async enablePasskey(password: string, mayUnlock: () => boolean) {
    return exclusive(async () => {
      const ownerHash = this.record?.ownerHash
      const checkUnlocked = () => {
        if (!this.unlocked || !mayUnlock()) throw new Error('Unlock the vault before setting up a passkey.')
      }
      checkUnlocked()
      const { record } = await read()
      if (!record || record.ownerHash !== ownerHash) throw new Error('Vault changed. Unlock it again.')
      const envelope = await wrapWithPasskey(record.envelope, password, checkUnlocked)
      checkUnlocked()
      await save({ ...record, envelope })
      await this.refresh()
    })
  }

  async unlockPasskey(mayUnlock: () => boolean) {
    await this.refresh()
    const record = this.record
    if (!record) throw new Error('Create or restore a vault key first')
    const { dataKey, state } = await unlockWithPasskey(record.envelope)
    clearState(state)
    await this.refresh()
    if (mayUnlock() && this.record?.ownerHash === record.ownerHash) this.#dataKey = dataKey
  }

  async restore(json: string, password: string, mayUnlock: () => boolean) {
    return exclusive(async () => {
      const envelope = parseBackup(json)
      const { dataKey, state } = await unlockVault(envelope, password)
      try {
        const publicKey = bytesToHex(encodePublicKey({ I: state.I, root: state.tree.subarray(0, M) }))
        const ownerHash = keccak256(publicKey)
        const { record, frontier } = await read()
        if (record && record.ownerHash !== ownerHash) throw new Error('This browser already has a different vault key')
        // A backup may predate a signed operation that never landed. Only this browser's write-ahead
        // counter can prove where signing may resume, so a restore elsewhere stays read-only.
        if (frontier !== undefined) state.nextLeaf = Math.max(state.nextLeaf, frontier)
        await save({
          envelope: { ...envelope, payload: await encryptState(state, dataKey) },
          publicKey, ownerHash, guardianKey: record?.guardianKey,
        }, frontier === undefined ? undefined : state.nextLeaf)
        this.#dataKey = mayUnlock() ? dataKey : undefined
        await this.refresh()
      } finally {
        clearState(state)
      }
    })
  }

  async backup() {
    return exclusive(async () => {
      const { record } = await read()
      if (!record) throw new Error('Create or restore a vault key first')
      return JSON.stringify(record.envelope)
    })
  }

  async sign(ownerHash: Hash, hash: Hash, readBitmap: () => Promise<Bitmap>, checkLock: () => void,
    reserved: () => void) {
    let record: StoredVault
    let key: CryptoKey
    return signOnce<Hex>({
      exclusive,
      load: async () => {
        checkLock()
        const snapshot = await read()
        if (snapshot.record?.ownerHash !== ownerHash || snapshot.frontier === undefined) {
          throw new Error('This browser cannot sign with this vault key')
        }
        record = snapshot.record
        const unlocked = this.#dataKey
        if (!unlocked) throw new Error('Unlock the vault to continue')
        key = unlocked
        const state = await decryptState(record.envelope.payload, key).catch(() => {
          this.lock()
          throw new Error('Vault changed in another tab. Unlock it again')
        })
        state.nextLeaf = Math.max(state.nextLeaf, snapshot.frontier)
        return state
      },
      readBitmap,
      persist: async (state) => {
        checkLock()
        const payload = await encryptState(state, key)
        checkLock()
        await save({ ...record, envelope: { ...record.envelope, payload } }, state.nextLeaf)
        this.frontier = state.nextLeaf
        reserved()
      },
      produce: (state, q) => {
        checkLock()
        return bytesToHex(sign(state, q, hexToBytes(hash)))
      },
    })
  }
}
