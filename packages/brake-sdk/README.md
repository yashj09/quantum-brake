# @quantum-brake/brake-sdk

viem helpers for `BrakeAccount` on Aevum: the chain, contract ABIs, UserOp fees, smart accounts for each lane, and submission. Callers supply the signers.

## API

| Export | Behavior |
|---|---|
| `aevum` | The viem chain for QDay Aevum testnet (chain ID 44005), with its RPC, explorer and Multicall3. |
| `brakeAccountAbi`, `brakeAccountFactoryAbi`, `pqVerifierAbi` | ABIs generated from `contracts/out` by `pnpm gen:abi`. CI fails if they are stale. |
| `userOperationFees(baseFee, bundlerTip?)` | Returns `maxPriorityFeePerGas = max(1.1 × bundlerTip, 1 gwei)` and `maxFeePerGas = 2 × baseFee + maxPriorityFeePerGas`. |
| `estimateUserOperationFees(client, bundler?)` | Reads the base fee and `rundler_maxPriorityFeePerGas`, and falls back to a 1 gwei tip when the bundler does not answer. |
| `toOwnerAccount({ client, address, publicKey, signLms })` | A viem smart account for the owner lane. See below. |
| `toAgentAccount({ client, address, sessionKey })` | Signs `pay` UserOps with the configured session key and uses nonce key 1. |
| `toGuardianAccount({ client, address, guardian })` | Signs `freeze` and `sweep` UserOps with the guardian key and uses nonce key 2. |
| `submitCall({ client, account, data, submitter })` | Builds and submits a UserOp through the given lane and returns its receipt and execution result. |
| `submitPay({ client, account, payee, amount, ref, submitter })` | Submits an agent payment and reads its `Paid`, `Queued`, or `Blocked` outcome from the receipt. |
| `submitOwnerCall({ client, account, data, submitter })` | Builds, signs and submits one owner UserOp, waits for it, and returns the signed UserOp, its hash, the transaction and the `UserOperationEvent` result. |

`toOwnerAccount` encodes each UserOp the way `BrakeAccount` validates it:

- `encodeCalls` accepts exactly one call, to the account itself, with no value, and returns its data. The account has no `execute`.
- The nonce comes from `EntryPoint.getNonce(account, 3)`, whatever key the caller passes.
- The signature is `0x03 ‖ u16 pkLen ‖ publicKey ‖ LMS signature`. `signLms(userOpHash)` must return the 2,508-byte LMS signature.
- The stub signature carries the real public key and a well-formed LMS signature that fails, so gas estimates run the whole verifier.
- `verificationGasLimit` is pinned at 350,000. See `docs/decisions.md`.
- `signMessage` and `signTypedData` throw. ERC-1271 approvals go through `approveHash`.

`submitter` is `{ mode: 'bundler', bundler }` for a viem bundler client, or `{ mode: 'self', relayer }` for a wallet client that calls `EntryPoint.handleOps` itself.

## Verify a merchant payment

Use `paymentRef({ chainId, account, token, payee, amount, item })` when publishing a quote. Pass the same quote terms and a settlement transaction hash to `verifyPayment(client, { txHash, account, token, payee, amount, ref })`. Amounts are bigint values in token base units. The verifier requires a successful receipt with one matching account settlement event and one matching transfer from the account to the merchant. The success result includes `byOwner` and `blockNumber`.

For a reference-only lookup, `readPaymentReceipt` returns the outcome and resolves queued payments against their pending status, and `findPaymentTransaction` searches for the event's transaction hash. Verify the resulting transaction before delivering.

## Scripts

| Command | What it does |
|---|---|
| `pnpm test` | Type-checks and runs the offline unit tests. |
| `pnpm test:live` | Checks the SDK's userOpHash against `EntryPoint.getUserOpHash` on live Aevum with a read-only `eth_call`. Kept out of `pnpm test` and CI because it needs the network. |
| `pnpm gen:abi` | Rewrites `src/abi.ts` from `contracts/out`. Run `forge build` first. |
| `pnpm deploy:contracts --rpc-url <url> <forge signer flags>` | Runs `Deploy.s.sol` and writes the deployment record. See `docs/runbook.md`. |
| `pnpm verify:bytecode` (repository root) | Builds artifacts and checks the live runtime bytecode, deployment transactions and immutable values. Records results in `deployments/verification.md`. |
| `pnpm rehearse:spike-b` | Runs Spike B on an anvil fork of Aevum. See `docs/runbook.md`. |
