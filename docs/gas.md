# Gas

## LMS verification fits the 400,000 gas budget with room to spare

`LmsVerifier.verify` checks one LMS_SHA256_M32_H10 / LMOTS_SHA256_N32_W4 signature. The Spike A gate is at most 400,000 gas of execution for the worst case. The costliest signature found costs 224,828 gas, so the gate passes.

| Case | Execution gas | Chain steps |
|---|---|---|
| Cheapest of the 40 fixture signatures | 150,088 | 435 |
| Median of the 40 fixture signatures | 166,694 | 495 |
| Costliest of the 40 fixture signatures | 195,998 | 600 |
| `worst-case.json`, the costliest of 2^24 candidate messages | **224,828** | 705 |
| Ceiling, not reachable in practice | about 304,000 (extrapolated) | 990 |

The 40 fixture signatures are `pyhsslms.json` and `ts-signer.json`. Their messages are 0 to 512 bytes. The worst-case message is 32 bytes, the size of a `userOpHash`.

Calldata is a separate cost, paid by whoever submits the transaction:

| Bytes | Calldata gas |
|---|---|
| Public key and signature, 56 + 2,508 = 2,564 bytes, as raw bytes | 40,760 |
| The whole `verify(bytes,bytes,bytes)` call for the worst case, 2,820 bytes with ABI padding | 42,216 |

Calldata costs 16 gas per nonzero byte and 4 per zero byte. Aevum is Shanghai-level, so the EIP-7623 calldata floor does not apply. The signature is mostly hash output, so almost every byte is nonzero.

## What sets the number

Each chain step is one SHA-256 precompile call over 55 bytes. A least-squares fit over all 41 measured signatures gives:

```
execution gas = 29,517 + 277.1 × chainSteps     (max residual 226 gas)
```

Of the 277 gas per step, 184 is the precompile call itself: 100 for a STATICCALL to a warm address (precompiles are always warm) and 84 for SHA-256 over two 32-byte words (60 + 12 × 2). The other 93 gas is the loop, the one-byte `j` write, the call arguments, and the success flag. The fixed 29,517 gas covers the 67 chain setups, the checksum, the 2,166-byte `Kc` hash, the leaf and 10 interior hashes, the message hash, memory expansion, and ABI decoding. The residual most likely comes from message length, which changes the message hash cost (inferred, not isolated).

The chain-step count is the only input that changes the cost much. Verification hashes chain `i` from its digit `a_i` up to 15, so it makes Σ(15 − a_i) steps over the 67 digits. The first 64 digits come from the message hash and average 7.5 each. The last three digits are the nibbles of the checksum, which is Σ(15 − a_i) over the first 64. So the total is always a multiple of 15, and it peaks at 990 when every message digit is 0. That ceiling is below the naive 67 × 15 = 1,005, and reaching it needs about 2^256 hash attempts.

## How the worst case was found

`pnpm --filter @quantum-brake/lms grind:worst-case` hashes 2^24 = 16,777,216 candidate 32-byte messages at leaf 42 of the ts-signer key, counts the chain steps for each with the package's own `messageDigits`, and signs the costliest. On an Apple M4 with Node 24.15.0 it took 46 and 61 seconds in two runs. The mean was 505.9 steps and the best was 705, against a ceiling of 990. The run is deterministic, so it rewrites the same `worst-case.json`. More grinding buys little, because the best score grows roughly with the square root of the log of the candidate count (an estimate, not measured). Only the key holder can grind at all, because the digits depend on `C`, which comes from the secret seed.

## How it was measured

- Command: `cd contracts && forge test --mt test_verifyGasStaysWithinTheSpikeABudget -vv`. The test fails if the worst case exceeds 400,000 gas or costs less than any fixture signature.
- Tooling: forge 1.8.7 (commit 985eeea), solc 0.8.28, optimizer on with 200 runs, `via_ir = false`, `evm_version = "shanghai"`.
- Metric: `vm.lastFrameGas().gasTotalUsed`, the gas spent inside the `verify` call frame. It leaves out the caller's cost to reach the verifier: 2,600 gas for a cold account access, plus copying the call data in the account.

## Cross-check on live Aevum

`bash scripts/aevum-verify-gas.sh` runs the worst-case `verify` on `https://rpc-test.qday.info` with a read-only `eth_call`. A state override places the verifier and a small probe contract at unused addresses, and the probe reads `GAS` before and after one STATICCALL to the verifier. Nothing is sent to the chain. Aevum's `eth_estimateGas` rejects a state override ("too many arguments, want at most 2"), which is why the script uses a probe.

On 2026-11-19 the node (`cdk-erigon/2.0-qday-v2.61.19`) returned `valid = true, q = 42` and a gas delta of 227,444. That is 224,828 + 2,600 for the cold account access + 16 for the probe's own opcodes, so Aevum charges exactly what Foundry measures.

## Not counted here

The account adds its own cost on top: decoding the owner signature, the call to the verifier, the leaf bitmap update, and the ERC-4337 EntryPoint overhead. Those belong to `BrakeAccount` and will be measured there.
