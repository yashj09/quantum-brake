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

- Command: `cd contracts && forge test --mt test_verifyGasStaysWithinTheSpikeABudget -vv`, the test in `contracts/test/LmsVerifier.t.sol`. The test fails if the worst case exceeds 400,000 gas or costs less than any fixture signature.
- Tooling: forge 1.8.7 (commit 985eeea), solc 0.8.28, optimizer on with 200 runs, `via_ir = false`, `evm_version = "shanghai"`.
- Metric: `vm.lastFrameGas().gasTotalUsed`, the gas spent inside the `verify` call frame. It leaves out the caller's cost to reach the verifier: 2,600 gas for a cold account access, plus copying the call data in the account.

## Cross-check on live Aevum

`bash scripts/aevum-verify-gas.sh` runs the worst-case `verify` on `https://rpc-test.qday.info` with a read-only `eth_call`. A state override places the verifier and a small probe contract at unused addresses, and the probe reads `GAS` before and after one STATICCALL to the verifier. Nothing is sent to the chain. Aevum's `eth_estimateGas` rejects a state override ("too many arguments, want at most 2"), which is why the script uses a probe.

On 2026-11-19 the node (`cdk-erigon/2.0-qday-v2.61.19`) returned `valid = true, q = 42` and a gas delta of 227,444. That is 224,828 + 2,600 for the cold account access + 16 for the probe's own opcodes, so Aevum charges exactly what Foundry measures.

## Not counted here

The account adds its own cost on top: decoding the owner signature, the call to the verifier, the leaf bitmap update, and the ERC-4337 EntryPoint overhead. The next section measures them.

## A full owner UserOp costs about 497,000 gas

One owner-lane UserOp calls `setAllowance` with two shops. It goes through a real EntryPoint v0.7 `handleOps`, with a genuine LMS signature from leaf 0 over the real `userOpHash`. The whole transaction uses 499,363 gas before refunds and 496,563 after the 2,800 gas refund. Until 2026-11-26 it used 440,595: `setAllowance` now also configures the two rolling limiters, and the signature changed with the account address.

| Part | Gas |
|---|---|
| Transaction base | 21,000 |
| Calldata of the `handleOps` call | 46,412 |
| `validateUserOp`, inside the account | 226,575 |
| of which `LmsVerifier.verify` | 187,403 |
| of which the account's own work | 39,172 |
| `setAllowance`, inside the account | 143,076 |
| EntryPoint, everything else | 62,300 |
| **Total before refunds** | **499,363** |

The EntryPoint's `UserOperationEvent` reports `actualGasUsed = 492,242`. That figure is what the account pays: the 60,000 `preVerificationGas` the test sets, the gas metered inside `handleOps`, and the 10% penalty on unused `callGasLimit`. It is not the transaction's gas. The test's `callGasLimit` is now 400,000, up from 200,000, because a first agent payment needs about 161,000 inside the account. The change from the earlier 418,276 adds up exactly: 12,804 more validation, 45,736 more execution, and 15,426 more penalty, which is 10% of the extra 200,000 limit less the extra 45,736 used.

## What sets these numbers

- **LMS verification.** The verification costs 187,403 gas, which the fit above puts at 570 chain steps, where it predicts 187,464 (the step count is inferred from the fit, not counted). The mean from the grind is 506. The signature differs from the one measured on 2026-11-20, which cost 174,938, because the `userOpHash` covers the account address and that address changes with the account's bytecode. The worst-case signature costs 37,425 more, so a worst-case owner UserOp would cost about 537,000 gas before refunds (inferred, not measured).
- **The account's own validation work.** Most of the 39,172 gas is storage: 22,100 for the first write to a bitmap word, 2,900 to update the slot that holds the verifier, epoch and used count, 4,200 for two cold reads, and 2,600 for the cold call to the verifier (inferred from the EIP-2929 and EIP-2200 prices). The rest decodes the signature, hashes the public key and emits `OwnerKeyUsed`.
- **`setAllowance`.** This is a first-time write. Two allowance slots, the cap slots of the two rolling limiters and two shop slots go from zero to nonzero at 22,100 each, 132,600 in all, plus three events. Changing an allowance that already exists writes nonzero to nonzero at 5,000 per slot, so it costs much less (inferred).
- **EntryPoint.** The largest parts are the first nonce in the owner lane's nonce key (22,100), the deposit update, the cold call into the account, the reentrancy guard, and the fee payment to the bundler. The test bundler holds a balance, as a real one does. A beneficiary with no balance adds 25,000 gas for account creation.
- **Calldata.** The owner signature is 2,567 bytes (lane byte, key length, 56-byte key, 2,508-byte LMS signature), and almost every byte is nonzero.

Two limits for the SDK follow from this (inferred). First, `preVerificationGas` must cover at least the 21,000 base and the calldata, about 67,000 gas for this op, because the EntryPoint does not meter them. The test's 60,000 is too low for a real bundler. Second, a `verificationGasLimit` of 500,000 leaves room for the worst case: the account needs 226,575 + 37,425 = 264,000, and the EntryPoint's own validation work (the nonce write, the deposit update, and the hash) adds roughly 30,000 to 35,000.

## How it was measured

- Command: `cd contracts && FOUNDRY_PROFILE=ffi forge test --mt test_ownerUserOpGas -vv`, the test in `contracts/test-ffi/OwnerLaneLms.t.sol`. Two runs gave identical numbers, because the signature is deterministic.
- Each part is a separate top-level call from one state snapshot. With Foundry's `isolate = true`, each such call runs as its own transaction with cold state, and `vm.lastFrameGas().gasTotalUsed` includes the 21,000 base and the calldata. The test subtracts both to get the gas inside the account. `LmsVerifier.verify` is a static call, which is not isolated, so its frame gas is execution only.
- Calldata gas is 16 per nonzero byte and 4 per zero byte, counted over the ABI-encoded `handleOps` call.
- Tooling: forge 1.8.7, solc 0.8.28, optimizer on with 200 runs, `evm_version = "shanghai"`, account-abstraction v0.7.0.

## An agent payment costs about 200,000 to 250,000 gas

One UserOp per case, each through a real EntryPoint v0.7 `handleOps` as its own transaction. The agent and the guardian sign with ECDSA keys. The owner signs `approvePending` with a genuine LMS signature. The account already has an allowance, two shops and a token balance.

| UserOp | Transaction gas before refunds | After refunds | Calldata | `validateUserOp` | Execution in the account | EntryPoint, the rest | `actualGasUsed` |
|---|---|---|---|---|---|---|---|
| Agent `pay`, Paid: first payment | 257,260 | 251,660 | 5,128 | 10,233 | 160,934 | 59,965 | 289,551 |
| Agent `pay`, Paid: same shop, same hour | 206,386 | 200,786 | 5,224 | 10,233 | 127,064 | 42,865 | 241,968 |
| Agent `pay`, Queued: over the per-payment cap | 207,115 | 201,515 | 5,152 | 10,233 | 127,865 | 42,865 | 242,688 |
| Agent `pay`, Blocked: payee is not a shop | 198,016 | 192,416 | 5,164 | 10,233 | 118,754 | 42,865 | 234,489 |
| Guardian `freeze(1 days)` | 100,769 | 97,969 | 4,572 | 7,979 | 7,655 | 59,563 | 149,315 |
| Owner `approvePending` | 363,868 | 358,268 | 44,812 | 188,786 | 64,267 | 45,003 | 366,301 |

Each row adds up: 21,000 base + calldata + `validateUserOp` + execution + EntryPoint = transaction gas. The refund is 5,600 where the account's reentrancy guard runs and 2,800 for `freeze`, which has none.

## What sets these numbers

The causes below are inferred from the EIP-2929 and EIP-2200 prices, except where a measured difference is given.

- **The limiter scan.** A rolling limiter reads all 25 of its ring slots, cold, to sum the last 24 hours: 25 × 2,100 = 52,500 gas. A Paid payment scans the spend limiter. A Blocked payment scans the blocked-attempts limiter. A payment over the per-payment cap scans neither, but it writes a three-slot queue entry and the queue counters instead, about 88,000 gas, which is why Queued costs about the same.
- **First writes.** The first payment writes a new hour bucket, a receipt for its ref, and the shop's first token balance. The next payment to the same shop in the same hour is 33,870 gas cheaper (measured: 160,934 against 127,064). Two of those writes then change a nonzero slot instead of filling an empty one, which saves 17,100 each. The receipt is a new slot every time.
- **The first UserOp in a lane.** The EntryPoint's share is 17,100 higher for the first agent UserOp and the first guardian UserOp (measured: 59,965 against 42,865), because each lane's nonce key starts with a zero-to-nonzero write.
- **Validation.** An ECDSA lane costs 8,000 to 10,000 gas to validate: one cold storage read for the guardian or two for the agent, one `ecrecover` and the EIP-191 hash. The owner's 188,786 is LMS verification plus the leaf bitmap update.
- **`freeze`.** One write to a slot that already holds the guardian, and one event.
- **The token.** These tests pay in the repository's `MockERC20`. tUSD8 is a proxy with pause and blacklist checks, so its transfer costs more. That difference is not measured here.
- **`actualGasUsed`.** It is above the transaction gas for the agent and guardian rows because it includes the 60,000 `preVerificationGas` the test sets, against about 26,000 of real base and calldata gas, plus 10% of the unused part of the 400,000 `callGasLimit`.

The separate execution figure is about 2,000 gas high for an agent payment, and the EntryPoint figure low by the same amount: in the real transaction, validation has already read the slot that holds the freeze time.

## How it was measured

- Command: `cd contracts && FOUNDRY_PROFILE=ffi forge test --mt test_laneUserOpGas -vv`, the test in `contracts/test-ffi/LaneGas.t.sol`, on 2026-11-26. Two runs gave identical numbers.
- Method and tooling are those of the owner UserOp above: the whole `handleOps` call, then `validateUserOp` alone, then the account call alone, each as its own transaction from the same state.
- Each case starts from the state the earlier cases left: the first payment, then the queued payment, then the blocked payment have executed before the next case is measured.
