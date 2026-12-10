import { chooseLeaf, type LmsState } from '@quantum-brake/lms'
import { clearState } from './vault-crypto.ts'

export type Bitmap = readonly [bigint, bigint, bigint, bigint]

export function approvalsLeft(localNext: number, bitmap: Bitmap) {
  let remaining = 0
  for (let q = localNext; q < 1024; q++) {
    if (!isUsed(bitmap, q)) remaining++
  }
  return remaining
}

function isUsed(bitmap: Bitmap, q: number) {
  return Boolean(bitmap[q >> 8]! & (1n << BigInt(q & 255)))
}

export function signOnce<T>({
  exclusive, load, readBitmap, persist, produce,
}: {
  exclusive: (work: () => Promise<T>) => Promise<T>
  load: () => Promise<LmsState>
  readBitmap: () => Promise<Bitmap>
  persist: (state: LmsState) => Promise<void>
  produce: (state: LmsState, q: number) => T
}): Promise<T> {
  return exclusive(async () => {
    const state = await load()
    try {
      const bitmap = await readBitmap()
      const q = chooseLeaf(state.nextLeaf, (index) => isUsed(bitmap, index))
      if (q === null) throw new Error('This vault key has no approvals left')
      state.nextLeaf = q + 1
      await persist(state)
      return produce(state, q)
    } finally {
      clearState(state)
    }
  })
}
