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

The account adds its own cost on top: decoding the owner signature, the call to the verifier, the leaf bitmap update, and the ERC-4337 EntryPoint overhead. The next section measures them.

## A full owner UserOp costs about 438,000 gas

One owner-lane UserOp calls `setAllowance` with two shops. It goes through a real EntryPoint v0.7 `handleOps`, with a genuine LMS signature from leaf 0 over the real `userOpHash`. The whole transaction uses 440,595 gas before refunds and 437,795 after the 2,800 gas refund.

| Part | Gas |
|---|---|
| Transaction base | 21,000 |
| Calldata of the `handleOps` call | 46,184 |
| `validateUserOp`, inside the account | 213,771 |
| of which `LmsVerifier.verify` | 174,938 |
| of which the account's own work | 38,833 |
| `setAllowance`, inside the account | 97,340 |
| EntryPoint, everything else | 62,300 |
| **Total before refunds** | **440,595** |

The EntryPoint's `UserOperationEvent` reports `actualGasUsed = 418,276`. That figure is what the account pays: the 60,000 `preVerificationGas` the test sets, the gas metered inside `handleOps`, and the 10% penalty on unused `callGasLimit`. It is not the transaction's gas.

## What sets these numbers

- **LMS verification.** This signature makes 525 chain steps, close to the mean of 506 from the grind. The fit above predicts 174,995 gas for 525 steps, and the measurement is 174,938. The worst-case signature costs 49,890 more, so a worst-case owner UserOp would cost about 490,000 gas before refunds (inferred, not measured).
- **The account's own validation work.** Most of the 38,833 gas is storage: 22,100 for the first write to a bitmap word, 2,900 to update the slot that holds the verifier, epoch and used count, 4,200 for two cold reads, and 2,600 for the cold call to the verifier (inferred from the EIP-2929 and EIP-2200 prices). The rest decodes the signature, hashes the public key and emits `OwnerKeyUsed`.
- **`setAllowance`.** This is a first-time write. Two allowance slots and two shop slots go from zero to nonzero at 22,100 each, 88,400 in all, plus three events. Changing an allowance that already exists writes nonzero to nonzero at 5,000 per slot, so it costs much less (inferred).
- **EntryPoint.** The largest parts are the first nonce in the owner lane's nonce key (22,100), the deposit update, the cold call into the account, the reentrancy guard, and the fee payment to the bundler. The test bundler holds a balance, as a real one does. A beneficiary with no balance adds 25,000 gas for account creation.
- **Calldata.** The owner signature is 2,567 bytes (lane byte, key length, 56-byte key, 2,508-byte LMS signature), and almost every byte is nonzero.

Two limits for the SDK follow from this (inferred). First, `preVerificationGas` must cover at least the 21,000 base and the calldata, about 67,000 gas for this op, because the EntryPoint does not meter them. The test's 60,000 is too low for a real bundler. Second, a `verificationGasLimit` of 500,000 leaves room for the worst case: the account needs 213,771 + 49,890 = 263,661, and the EntryPoint's own validation work (the nonce write, the deposit update, and the hash) adds roughly 30,000 to 35,000.

## How it was measured

- Command: `cd contracts && FOUNDRY_PROFILE=ffi forge test --mt test_ownerUserOpGas -vv`. Two runs gave identical numbers, because the signature is deterministic.
- Each part is a separate top-level call from one state snapshot. With Foundry's `isolate = true`, each such call runs as its own transaction with cold state, and `vm.lastFrameGas().gasTotalUsed` includes the 21,000 base and the calldata. The test subtracts both to get the gas inside the account. `LmsVerifier.verify` is a static call, which is not isolated, so its frame gas is execution only.
- Calldata gas is 16 per nonzero byte and 4 per zero byte, counted over the ABI-encoded `handleOps` call.
- Tooling: forge 1.8.7, solc 0.8.28, optimizer on with 200 runs, `evm_version = "shanghai"`, account-abstraction v0.7.0.
