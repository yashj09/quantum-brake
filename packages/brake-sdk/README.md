# @quantum-brake/brake-sdk

viem helpers for `BrakeAccount` on Aevum: the chain, the contract ABIs, the UserOp fee rule, an owner-lane smart account and a submitter. The SDK never holds the owner's LMS key. The caller passes a signer callback.

## API

| Export | Behavior |
|---|---|
| `aevum` | The viem chain for QDay Aevum testnet (chain ID 44005), with its RPC, explorer and Multicall3. |
| `brakeAccountAbi`, `brakeAccountFactoryAbi`, `pqVerifierAbi` | ABIs generated from `contracts/out` by `pnpm gen:abi`. CI fails if they are stale. |
| `userOperationFees(baseFee, bundlerTip?)` | Returns `maxPriorityFeePerGas = max(1.1 × bundlerTip, 1 gwei)` and `maxFeePerGas = 2 × baseFee + maxPriorityFeePerGas`. |
| `estimateUserOperationFees(client, bundler?)` | Reads the base fee and `rundler_maxPriorityFeePerGas`, and falls back to a 1 gwei tip when the bundler does not answer. |
| `toOwnerAccount({ client, address, publicKey, signLms })` | A viem smart account for the owner lane. See below. |
| `submitOwnerCall({ client, account, data, submitter })` | Builds, signs and submits one owner UserOp, waits for it, and returns the signed UserOp, its hash, the transaction and the `UserOperationEvent` result. |

`toOwnerAccount` encodes each UserOp the way `BrakeAccount` validates it:

- `encodeCalls` accepts exactly one call, to the account itself, with no value, and returns its data. The account has no `execute`.
- The nonce comes from `EntryPoint.getNonce(account, 3)`, whatever key the caller passes.
- The signature is `0x03 ‖ u16 pkLen ‖ publicKey ‖ LMS signature`. `signLms(userOpHash)` must return the 2,508-byte LMS signature.
- The stub signature carries the real public key and a well-formed LMS signature that fails, so gas estimates run the whole verifier.
- `verificationGasLimit` is pinned at 350,000. See `docs/decisions.md`.
- `signMessage` and `signTypedData` throw. ERC-1271 approvals go through `approveHash`.

`submitter` is `{ mode: 'bundler', bundler }` for a viem bundler client, or `{ mode: 'self', relayer }` for a wallet client that calls `EntryPoint.handleOps` itself.

## Scripts

| Command | What it does |
|---|---|
| `pnpm test` | Type-checks and runs the offline unit tests. |
| `pnpm test:live` | Checks the SDK's userOpHash against `EntryPoint.getUserOpHash` on live Aevum with a read-only `eth_call`. Kept out of `pnpm test` and CI because it needs the network. |
| `pnpm gen:abi` | Rewrites `src/abi.ts` from `contracts/out`. Run `forge build` first. |
| `pnpm deploy:contracts --rpc-url <url> <forge signer flags>` | Runs `Deploy.s.sol` and writes the deployment record. See `docs/runbook.md`. |
| `pnpm rehearse:spike-b` | Runs Spike B on an anvil fork of Aevum. See `docs/runbook.md`. |
