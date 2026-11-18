# @quantum-brake/lms

RFC 8554 Leighton-Micali signatures (LMS) for one parameter set: `LMS_SHA256_M32_H10` (type `0x00000006`, m = 32, h = 10) with `LMOTS_SHA256_N32_W4` (type `0x00000003`, n = 32, w = 4, p = 67, ls = 4). One key signs at most 1,024 messages. SHA-256 comes from `@noble/hashes`, so the same synchronous code runs in a browser Web Worker and in Node.

## API

| Function | Behavior |
|---|---|
| `generateKey(opts?)` | Returns `{ publicKey, state }`. `opts.seed` (32 bytes) and `opts.I` (16 bytes) default to `crypto.getRandomValues`. `opts.onProgress(doneLeaves)` runs after each of the 1,024 leaves. |
| `sign(state, q, message)` | Returns a 2,508-byte signature from leaf `q`. Does not change `state`. Throws `RangeError` when `q` is not an integer in 0..1023. |
| `verify(publicKey, message, signature)` | Returns `{ valid: true, q }` or `{ valid: false, q: null }`. Never throws on malformed bytes. |
| `messageDigits(I, q, C, message)` | Returns the 67 Winternitz digits `a_i` that sign and verify use. Verification makes Σ(15 − a_i) chain hashes, which sets its on-chain gas. |
| `chooseLeaf(localNext, usedOnChain)` | Returns the lowest `q >= localNext` for which `usedOnChain(q)` is false, or `null` when no leaf is left. |
| `encodePublicKey`, `decodePublicKey`, `encodeSignature`, `decodeSignature` | Convert between bytes and `{ I, root }` or `{ q, C, y, path }`. A decoder returns `null` for a wrong length, a wrong type code, or `q >= 1024`. |

`PARAMS` holds the parameter table keyed by type code. Every length (`PUBLIC_KEY_BYTES`, `SIGNATURE_BYTES`, `TREE_NODES`) derives from it.

## Wire formats

All integers are big-endian.

| Item | Layout | Bytes |
|---|---|---|
| Public key | `u32 lmsType ‖ u32 otsType ‖ I[16] ‖ T[1][32]` | 56 |
| Signature | `u32 q ‖ u32 otsType ‖ C[32] ‖ y[67][32] ‖ u32 lmsType ‖ path[10][32]` | 2,508 |

## Private state

`LmsState` is `{ seed, I, tree, nextLeaf }`. `seed` is 32 bytes and `I` is 16 bytes. `tree` holds all 2,047 Merkle nodes (65,504 bytes), with node `r` at byte offset `(r - 1) * 32`. Signing reads the authentication path from `tree` instead of rebuilding it. The one-time private keys follow RFC 8554 Appendix A: `x_q[i] = H(I ‖ u32str(q) ‖ u16str(i) ‖ u8str(0xff) ‖ SEED)`.

The randomizer `C` is `H(I ‖ u32str(q) ‖ u16str(0xfffd) ‖ u8str(0xff) ‖ SEED)`, not a fresh random value. Signing the same message at the same leaf twice therefore gives the identical signature, so a retry after a crash leaks nothing. RFC 8554 verifiers accept any `C`.

## Leaf safety

Each leaf signs once. A second signature from the same leaf over a different message lets anyone forge signatures from that leaf. The library does not track spent leaves: `sign` is pure, and the caller owns `nextLeaf`.

To sign safely, follow these steps in order:

1. Read the on-chain record of used leaves. If the read fails, do not sign.
2. Pick `q = chooseLeaf(state.nextLeaf, usedOnChain)`. If `q` is `null`, the key is spent.
3. Persist `nextLeaf = q + 1` to durable storage.
4. Call `sign(state, q, message)` and release the signature.

Never release a signature before step 3 completes. Never call `sign` twice with the same `q` for different messages. Use one key per device.

## Performance

Measured with `pnpm --filter @quantum-brake/lms bench` on an Apple M4 (10 cores, 16 GiB), macOS (Darwin 27.0.0), Node 24.15.0, load average 1.7:

| Operation | Median | Range | Runs |
|---|---|---|---|
| `generateKey` | 484 ms | 481 to 486 ms | 7 |
| `sign` | 0.26 ms | 0.19 to 0.40 ms | 1,024 (every leaf) |
| `verify` | 0.24 ms | 0.20 to 0.34 ms | 1,024 (every leaf) |
| one `sha256` call on 55 bytes | 424 ns | | 1,000,000 |

All 1,024 signatures in the run verified.

Key generation is bound by SHA-256 on one core. It makes about 1.10 million single-block hash calls: per leaf, 67 seed derivations and 67 × 15 = 1,005 chain steps, plus the leaf and tree hashes. At 424 ns per call that predicts about 466 ms of the measured 484 ms. A CPU profile puts about 87% of self time inside `@noble/hashes`: 45% in the compression function and most of the rest in per-call hasher setup. The library's own code is about 2%. Signing and verification each cost about 500 chain steps, set by the message digits. Browser and phone numbers are not measured yet.

## Test vectors

The fixtures live in `contracts/test/vectors/`, so the Foundry verifier tests read the same files. Each item is `{ name, publicKey, message, signature, valid, q }` with `0x` hex strings. In `negative.json`, `q` is the leaf of the valid vector that the case was derived from.

| File | Source | Regenerate with |
|---|---|---|
| `rfc8554-tc2.json`, `rfc8554-tc2-key.json` | RFC 8554 Appendix F Test Case 2, top level. The signed message is the level-2 public key. The RFC text hash is pinned. | `python3 -I tools/vectors/rfc8554-tc2.py` |
| `pyhsslms.json` | 20 signatures from pyhsslms 2.0.0, leaves 0 to 1023 | `tools/vectors/.venv/bin/python -I tools/vectors/gen_pyhsslms.py` |
| `ts-signer.json` | 20 signatures from this package with a fixed seed and `I` | `pnpm --filter @quantum-brake/lms gen:vectors` |
| `negative.json` | 48 invalid cases derived from the TC2 and TS leaf-1023 vectors | `pnpm --filter @quantum-brake/lms gen:vectors` |
| `worst-case.json` | The TS-key signature at leaf 42 whose 32-byte message, out of 2^24 candidates, needs the most chain steps to verify. Adds a `chainSteps` field. See `docs/gas.md`. | `pnpm --filter @quantum-brake/lms grind:worst-case` |

To set up the pyhsslms environment, run `python3 -m venv tools/vectors/.venv` and then `tools/vectors/.venv/bin/pip install -r tools/vectors/requirements.txt`. `tools/vectors/check_pyhsslms.py` compares pyhsslms's verdict with `valid` on every fixture. It agrees on all except four negatives, where pyhsslms 2.0.0 accepts input that RFC 8554 rejects: a public key with trailing bytes (Algorithm 6, step 2d) and a public key whose OTS type differs from the signature's (Algorithm 6a, step 2c).
