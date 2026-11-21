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

MIT, except the files that build on eth-infinitism `account-abstraction` (`BrakeAccount`, `BrakeAccountFactory`, their tests and the deploy script). Those inherit its GPL-3.0 licence, and each file says so in its SPDX header. The LMS verifier and the TypeScript packages stay MIT.
