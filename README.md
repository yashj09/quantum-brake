# Quantum Brake

Give your AI agent a spending allowance. The agent pays the shops you approved, on its own, up to a per-payment and a daily limit. A payment to anyone else is blocked by the wallet. A bigger payment waits for you, and you approve it with a post-quantum key that is verified on-chain.

Built for [Aevum Builder Challenge #1](https://dorahacks.io/hackathon/qday/detail) (QDay), Open Innovation track. All code in this repository was written during the build window, which opened on 2026-11-16 06:00 UTC.

**Status:** work in progress. This README grows into the full documentation (architecture, threat model, testnet proof, reproduction steps) as the build lands.

## Network

| | |
|---|---|
| Chain | QDay Aevum testnet, chain ID 44005 |
| RPC | https://rpc-test.qday.info |
| Explorer | https://explorer-test.qday.info |
| EntryPoint v0.7 | `0x0000000071727De22E5E9d8BAf0edAc6f37da032` |
| tUSD8 | `0x456569838f1d43009A91ebA4263147Afd7233483` |

Aevum runs a Shanghai-level EVM. Contracts compile with `evm_version = "shanghai"`, and CI fails any build that contains `TLOAD`, `TSTORE`, `MCOPY`, `BLOBHASH` or `BLOBBASEFEE`.

## The account

`BrakeAccount` is an ERC-4337 v0.7 account that holds the agent's money. `BrakeAccountFactory.createAccount(ownerKeyHash, safe, guardian, guardianMaxFreeze, salt)` deploys one at the CREATE2 address that `getAddress` returns for the same arguments.

| Argument | Meaning |
|---|---|
| `ownerKeyHash` | `keccak256` of the owner's LMS public key. |
| `safe` | The only address a sweep can pay. It never changes. |
| `guardian` | The address that may freeze the agent and sweep to `safe`. The owner can replace it. |
| `guardianMaxFreeze` | The longest freeze the guardian can set in one call, in seconds. At least 86,400, because the circuit breaker's 24-hour freeze uses the same bound. |
| `salt` | Lets one owner key hold several accounts. |

Every UserOp calls one function of the account itself, and that function decides who must sign. The signature's first byte and the EntryPoint nonce key both carry the lane number.

| Lane | Number | Signer | Functions |
|---|---|---|---|
| Agent | 1 | Session key (ECDSA), until the allowance expires | `pay` |
| Guardian | 2 | Guardian key (ECDSA) | `freeze`, `sweep` |
| Owner | 3 | Post-quantum owner key (LMS) | `setAllowance`, `approvePending`, `declinePending`, `unfreeze`, `setGuardian`, `ownerSweep`, `setOwnerKey`, `approveHash`, `revokeHash` |

`pay(payee, amount, ref)` gives each `ref` exactly one outcome and emits it as an event:

- **Paid.** The payee is an approved shop and the amount is within the per-payment cap and the rolling 24-hour limit.
- **Queued.** The amount is over one of those limits. The owner approves it within 7 days by repeating the payee and the amount, or declines it. At most 10 payments wait at a time.
- **Blocked.** The payee is not an approved shop, the amount is zero or too large to queue, the agent is frozen, or the queue is full. One blocked payment more than `maxBlockedPerDay` in 24 hours freezes the agent for 24 hours.

The guardian can freeze the agent and can sweep a token or the native balance, only to `safe`, through its lane or by calling the account directly. Only the owner can unfreeze. `isValidSignature` (ERC-1271) accepts only a hash the owner approved with `approveHash`, until the approval's expiry.

Gas per UserOp is in [docs/gas.md](docs/gas.md), and the design choices are in [docs/decisions.md](docs/decisions.md).

## Develop

Requirements: Node 22 or later, pnpm, Foundry, gitleaks.

```sh
git clone --recurse-submodules <repo-url> && cd quantum-brake
git config core.hooksPath .githooks   # gitleaks runs before every commit
pnpm install                          # the end-to-end contract tests sign with packages/lms
pnpm build:contracts
pnpm check:shanghai
pnpm test:contracts
pnpm test                             # TypeScript packages, offline
pnpm rehearse:spike-b                 # anvil fork of Aevum: deploy, one LMS-signed owner UserOp, replay refused
```

Copy `.env.example` to `.env` for local secrets. `.env` is ignored by git.

To deploy to Aevum and run Spike B, follow [docs/runbook.md](docs/runbook.md).

## Prior work

The author built Qrypt, a post-quantum wallet for a person, at ETHGlobal Mumbai (2026-11-06 to 2026-11-07). Quantum Brake is a different product: post-quantum approvals over an AI agent's spending allowance, on Aevum, with a new LMS verifier. No Qrypt code is reused.

## License

MIT, except the files that build on eth-infinitism `account-abstraction` (`BrakeAccount`, `BrakeAccountFactory`, their tests and the deploy script). Those inherit its GPL-3.0 licence, and each file says so in its SPDX header. The LMS verifier, the control libraries in `contracts/src/controls` and the TypeScript packages stay MIT.
