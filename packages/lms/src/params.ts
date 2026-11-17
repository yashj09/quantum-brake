export const LMS_SHA256_M32_H10 = 0x00000006
export const LMOTS_SHA256_N32_W4 = 0x00000003

export const PARAMS = {
  [LMS_SHA256_M32_H10]: { name: 'LMS_SHA256_M32_H10', m: 32, h: 10 },
  [LMOTS_SHA256_N32_W4]: { name: 'LMOTS_SHA256_N32_W4', n: 32, w: 4, p: 67, ls: 4 },
} as const

const { m: M, h: H } = PARAMS[LMS_SHA256_M32_H10]
const { n: N, w: W, p: P, ls: LS } = PARAMS[LMOTS_SHA256_N32_W4]
export { M, H, N, W, P, LS }

export const I_BYTES = 16
export const SEED_BYTES = N
export const LEAVES = 2 ** H
export const TREE_NODES = 2 * LEAVES - 1
export const PUBLIC_KEY_BYTES = 4 + 4 + I_BYTES + M
export const OTS_SIGNATURE_BYTES = 4 + N + P * N
export const SIGNATURE_BYTES = 4 + OTS_SIGNATURE_BYTES + 4 + H * M
