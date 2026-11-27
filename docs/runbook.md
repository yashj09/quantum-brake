# Runbook

How to deploy to Aevum and run Spike B: one owner-lane UserOp, signed with an LMS key, through the Aevum bundler. Every command runs from the repository root.

## Rehearse on a fork first

```sh
pnpm rehearse:spike-b
```

The script starts `anvil --fork-url https://rpc-test.qday.info`, so the fork has the real EntryPoint, tUSD8 and deterministic deployer. It signs every transaction with anvil's default dev keys and sends nothing to Aevum. It then does these steps:

1. Runs `contracts/script/Deploy.s.sol` and writes `deployments/fork/44005.json`, which git ignores.
2. Creates a `BrakeAccount` through the factory for the public LMS test key in `packages/lms/scripts/test-key.ts`, with a guardian that may freeze for at most 7 days, and deposits 0.005 tQDAY for it in the EntryPoint.
3. Builds a `setAllowance` UserOp with `packages/brake-sdk`, signs it with `packages/lms`, and sends it with `SUBMIT_MODE=self` (`EntryPoint.handleOps` from a relayer).
4. Checks that the account emitted `AllowanceSet` and `OwnerKeyUsed`, that `isLeafUsed(q)` is true, and that the SDK's userOpHash equals `EntryPoint.getUserOpHash`. It then replays the same signed UserOp with `eth_call` and checks that the EntryPoint refuses it with `FailedOpWithRevert(0, "AA23 reverted", LeafUsed(q))`.
5. Funds the account with tUSD8 on the local fork, sends an agent payment, and checks the token balances and payment receipt. It then sends a guardian UserOp and checks the freeze expiry.
6. Prints the owner UserOp hash, transaction hashes and gas measurements.

Every check prints a line that starts with `ok`. The script exits with an error at the first check that fails.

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
