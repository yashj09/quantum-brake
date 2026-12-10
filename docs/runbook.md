# Runbook

How to build and test the workspace, deploy to Aevum and run Spike B: one owner-lane UserOp, signed with an LMS key, through the Aevum bundler. Every command runs from the repository root.

## Build and test

Use Node 24 for the workspace and hosted build, pnpm as pinned in [package.json](../package.json), Foundry and gitleaks.

```sh
git clone --recurse-submodules https://github.com/yashj09/quantum-brake.git
cd quantum-brake
git config core.hooksPath .githooks
pnpm install --frozen-lockfile
pnpm build:contracts
pnpm check:shanghai
pnpm test:contracts
pnpm -r test
pnpm --filter @quantum-brake/web build
```

Tests: 157 Foundry test functions and 8 invariants in [contracts/test](../contracts/test), plus 6 LMS end-to-end and gas tests in [contracts/test-ffi](../contracts/test-ffi) (`FOUNDRY_PROFILE=ffi`). `pnpm -r test` runs 175 TypeScript tests: 118 in `packages/lms`, 22 in `packages/brake-sdk`, 5 in `packages/brake-mcp` and 30 in `web`.

The fork rehearsals write to Anvil and require live upstream reads. If Spike B fails with `Excess blob gas not set`, see the [Shanghai workaround](#anvil-shanghai-workaround). The SDK live test and bytecode check only read Aevum.

```sh
pnpm rehearse:spike-b
pnpm --filter @quantum-brake/brake-mcp test:fork
pnpm --filter @quantum-brake/web exec playwright install chromium
pnpm --filter @quantum-brake/web test:e2e
pnpm --filter @quantum-brake/brake-sdk test:live
pnpm verify:bytecode
```

## Environment

Use [`.env.example`](../.env.example), the [web setup guide](../web/README.md) and the [MCP README](../packages/brake-mcp/README.md). Keep private keys and credentials out of git.

| Variable | Use |
|---|---|
| `CHAIN_ID`, `EXPLORER_URL` | Example network settings for Aevum. |
| `ENTRYPOINT`, `TUSD8` | Deployment overrides. The SDK uses the Aevum constants. |
| `RPC_URL`, `BUNDLER_URL` | Default to `https://rpc-test.qday.info` and `https://bundler.qday.info`. |
| `SUBMIT_MODE`, `RELAYER_PRIVATE_KEY` | Defaults to `bundler`. `self` uses a funded relayer's private key. |
| `SPONSOR_PRIVATE_KEY` | Private key for the demo funding account. |
| `AGENT_MASTER_SECRET` | Secret used by the scripted demo agent to derive session keys. |
| `MERCHANT_ADDRESS` | Report payee. Set it to the sponsor's address to enable sponsored onboarding. |
| `BRAKE_ACCOUNT`, `BRAKE_SESSION_KEY` | MCP account address and private session key. |
| `BRAKE_APP_URL` | Base URL for MCP approval links. Defaults to the hosted approval app. |
| `FORK_DEMO`, `PORT`, `FORK_URL`, `FORK_BLOCK`, `SCREENSHOT_DIR` | Local web harness and browser rehearsal options. |

## Rehearse on a fork first

```sh
pnpm rehearse:spike-b
```

The script starts `anvil --fork-url https://rpc-test.qday.info`, so the fork has the real EntryPoint, tUSD8 and deterministic deployer. If Anvil returns `Excess blob gas not set`, use the [Shanghai workaround](#anvil-shanghai-workaround). It signs every transaction with anvil's default dev keys and sends nothing to Aevum. It then does these steps:

1. Runs `contracts/script/Deploy.s.sol` and writes `deployments/fork/44005.json`, which git ignores.
2. Creates a `BrakeAccount` through the factory for the public LMS test key in `packages/lms/scripts/test-key.ts`, with a guardian that may freeze for at most 7 days, and deposits 0.005 tQDAY for it in the EntryPoint.
3. Builds a `setAllowance` UserOp with `packages/brake-sdk`, signs it with `packages/lms`, and sends it with `SUBMIT_MODE=self` (`EntryPoint.handleOps` from a relayer).
4. Checks that the account emitted `AllowanceSet` and `OwnerKeyUsed`, that `isLeafUsed(q)` is true, and that the SDK's userOpHash equals `EntryPoint.getUserOpHash`. It then replays the same signed UserOp with `eth_call` and checks that the EntryPoint refuses it with `FailedOpWithRevert(0, "AA23 reverted", LeafUsed(q))`.
5. Funds the account with tUSD8 on the local fork, sends an agent payment, and checks the token balances and payment receipt. It then sends a guardian UserOp and checks the freeze expiry.
6. Prints the owner UserOp hash, transaction hashes and gas measurements.

Every check prints a line that starts with `ok`. The script exits with an error at the first check that fails.

### Anvil Shanghai workaround

Anvil 1.8.7 defaults to the latest hard fork. On the Aevum fork, the default failed on a read with `Excess blob gas not set`. This temporary wrapper selects Shanghai for the child process.

```sh
(
  export QB_REAL_ANVIL="$(command -v anvil)"
  qb_anvil_dir=$(mktemp -d)
  trap 'rm -f "$qb_anvil_dir/anvil"; rmdir "$qb_anvil_dir"' EXIT
  cat > "$qb_anvil_dir/anvil" <<'SH'
#!/bin/sh
exec "$QB_REAL_ANVIL" --hardfork shanghai "$@"
SH
  chmod +x "$qb_anvil_dir/anvil"
  PATH="$qb_anvil_dir:$PATH" pnpm rehearse:spike-b
)
```

## Set up the deployer key

Import your own key into an encrypted Foundry keystore. The command prompts for the private key and for a password, so the key never appears in your shell history.

```sh
cast wallet import deployer --interactive
cast balance "$(cast wallet address --account deployer)" --rpc-url https://rpc-test.qday.info --ether
```

The deployer needs at least 0.02 tQDAY. See [What it costs](#what-it-costs).

## Deploy

```sh
pnpm deploy:contracts --rpc-url https://rpc-test.qday.info --account deployer
```

The command deploys `LmsVerifier` and `BrakeAccountFactory` through the deterministic deployer at `0x4e59b44847b379578588920cA78FbF26c0B4956C` and writes `deployments/44005.json`. Commit that file. It holds each address, deploy transaction, block and runtime code hash.

The addresses depend only on the salts, the bytecode, the EntryPoint and the token. With the contracts at this commit they are:

| Contract | Address |
|---|---|
| `LmsVerifier` | `0x27B2c4AE0F39D336dCC28a7c3B23b7446B1cc0cd` |
| `BrakeAccountFactory` | `0x40F14b002fDA1A1b41D5b035e0e42E58408c2E13` |

The command is safe to rerun. It skips a contract that already has code and keeps the deploy transaction from the earlier record. The script refuses to run on a chain where the EntryPoint, the token or the deterministic deployer has no code. To use another EntryPoint or token, set `ENTRYPOINT` or `TUSD8`.

## Run Spike B

```sh
SAFE=<your safe address> GUARDIAN=<your guardian address> pnpm rehearse:spike-b --live --account deployer
```

This runs the same steps as the fork rehearsal on live Aevum, with these differences:

- Forge and cast sign the deploy, `createAccount` and `depositTo` transactions with the `deployer` keystore. Each of the three steps prompts for its password.
- The UserOp goes to `https://bundler.qday.info` (`SUBMIT_MODE=bundler`). Set `BUNDLER_URL` or `RPC_URL` to use other endpoints.
- `SAFE` is the address the account can sweep to. It is immutable, and it is part of the account address.
- `GUARDIAN` is the address that may freeze the agent and sweep to `SAFE`. The owner can replace it later with `setGuardian`. The first guardian and its 7-day freeze bound are part of the account address.

The replay check is an `eth_call`, so it sends nothing. If the bundler refuses the UserOp, rerun with `SUBMIT_MODE=self` and a funded `RELAYER_PRIVATE_KEY` in the environment, and record the bundler's error.

### Live Spike B result

On 2026-11-27, the QDay bundler accepted the LMS-signed `setAllowance` UserOp on Aevum (`44005`). `UserOperationEvent.success` was true, `AllowanceSet` and `OwnerKeyUsed` were emitted, and leaf 0 was marked used. The read-only replay check returned `LeafUsed(0)`. The UserOp used 479,525 gas and cost 0.000527477503356675 tQDAY from the EntryPoint deposit.

| Item | Aevum evidence |
|---|---|
| Contract deployment | [Verifier and factory deployment record](../deployments/44005.json) |
| Disposable account | `0xdcE0298Aa02634B5cA6bE98B8AEAcC1Ea0Fff88F` |
| Account creation | [Transaction](https://explorer-test.qday.info/tx/0xca880a5470e3d681b5a569d19ea092a594b855967bc25d88d35ce6eeecf4443f) |
| EntryPoint deposit | [Transaction](https://explorer-test.qday.info/tx/0xc818527d6dfda108ef2d30d1d26bc6d2a6cdf54485b6074de7ab2e723ae77538) |
| `setAllowance` UserOp hash | `0x717fe32311938eb8b6694403be890d9b4a07849633783c48548f85b9c3eb23ab` |
| `handleOps` receipt, block 4258072 | [Transaction](https://explorer-test.qday.info/tx/0x0aa6d5f63faab78625e090fca31cca23de866a23b8626daab62c276aec26afce) |

The disposable account used the public LMS test key and the hackathon deployer address as both its safe and its guardian. Create a separate account with your own LMS, safe and guardian keys for any demo that needs to hold funds.

## Rehearse the reference-provider purchase

Run the fork in one terminal and the purchase runner in another:

```sh
anvil --fork-url https://rpc-test.qday.info --hardfork shanghai --chain-id 44005 --port 8645 --silent
node packages/brake-sdk/scripts/purchase-demo.ts
```

The runner creates an ephemeral owner and agent and uses the deployed factory on the fork. The agent buys a block activity summary for 0.05 tUSD8, receives a refusal for an unapproved recipient, and queues a five-block report for 0.50 tUSD8. The reference provider verifies the account’s `PaymentPaid` event and the corresponding tUSD8 transfer before generating each report. It refuses to fulfill the queued request before settlement. The owner signs the exact pending payment, and fetching the result again verifies the same receipt without submitting another transaction. Fork evidence stays in `deployments/fork/`.

To record the same flow on Aevum testnet, use a dedicated testnet-only funder with at least 0.02 tQDAY and 0.55 tUSD8. Store its key in a private file outside the repository and supply its path through `QB_FUNDER_FILE`:

```sh
QB_FUNDER_FILE=/absolute/path/to/secret node packages/brake-sdk/scripts/purchase-demo.ts --live
```

The reference provider uses the funder as its payee, safe, and guardian. The run uses the QDay bundler by default. To run through EntryPoint directly from the funder, set `SUBMIT_MODE=self`. The LMS key lives in the runner process, and the account is disposable. The runner prints the account address on creation and writes `deployments/purchase-44005.json` after a successful live run.

## What it costs

Gas measured on the anvil fork on 2026-11-26. The tQDAY figures are estimates at 1.2 gwei, which is what Aevum's `eth_maxPriorityFeePerGas` returned that day. The base fee was 7 wei, and the block gas limit 30,000,000.

| Step | Gas used | tQDAY at 1.2 gwei |
|---|---|---|
| Deploy `LmsVerifier` | 370,944 | 0.00045 |
| Deploy `BrakeAccountFactory` | 3,273,320 | 0.00393 |
| `createAccount` | 2,800,590 | 0.00336 |
| `depositTo` | 45,599 | 0.00005, plus the 0.005 deposit |
| One owner UserOp, paid from the deposit | 478,496 | about 0.00063 at the 1.32 gwei tip |

Forge sets a gas limit of 4,521,272 for the factory deploy, so it wants about 0.0054 tQDAY in the deployer before it sends. The deploy, the account and the deposit spend about 0.0128 tQDAY in all, so 0.02 tQDAY leaves about 0.007 for a retry.
