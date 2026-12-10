# Quantum Brake

**Spending limits your AI can't break.** Small payments go through on their own; anything bigger waits for your tap. QDay Aevum verifies the owner's Leighton–Micali Signature (LMS) on-chain for post-quantum approvals.

[Aevum Builder Challenge #1](https://dorahacks.io/hackathon/qday/detail) · Open Innovation · [Live site](https://quantum-brake.vercel.app/) · [Approval app](https://quantum-brake.vercel.app/app/) · [Repository](https://github.com/yashj09/quantum-brake) · [On-chain proof](https://quantum-brake.vercel.app/proof/)

Demo video: TODO-VIDEO-URL

## Try it in about 3 minutes (no wallet)

Open [the site](https://quantum-brake.vercel.app/) in a fresh browser profile and select **Try it: approve a payment**. Each on-chain step takes 5–30 seconds; full live runs took 1.6 and 3.2 minutes. The following path uses a scripted demo agent. A real agent uses the same account through MCP.

1. **Create your vault key**: choose a password of at least 12 characters and select **Create vault key**. Then, under **Open a funded test account**, select **Create my account** (0.06 tUSD8 and gas from the demo sponsor). Passkey unlock is optional: **Key settings → Set up a passkey → Turn on passkey**, after which the lock screen offers **Use Face ID / fingerprint**.
2. **Set your agent's limits**: choose **Demo agent (hosted)**. Keep the suggested caps and select **Set allowance with vault key**.
3. **Send it shopping**: select **Run a shopping trip**. The basic report is **Paid**. The unfamiliar shop is **Blocked** on-chain and receives no tokens. The full report is **Held for you**.
4. **Approve the held payment**: it waits at the top of the page under **Needs your approval**. Check the recipient and amount and select **Approve with vault key**. The app delivers the full report after settlement. **Activity** shows the outcome and transaction links.
5. Select **Freeze now** to suspend agent payments. The vault can stay locked.

Under the default onboarding settings, the basic report costs 0.01 tUSD8, the full report costs 0.05 tUSD8, and the per-payment cap is 0.02 tUSD8. Those values come from the [demo tiers](web/server/demo.ts) and [app defaults](web/app/index.html). Use the [finished demo](https://quantum-brake.vercel.app/app/?account=0x8AFDd0CCFDC4bC4a19500e316Aad3c1d065CC087&demo=1) and [testnet proof](#testnet-proof) for a read-only walkthrough. The [local fork](web/README.md#local-fork-rehearsal) exercises the full path.

Guides: [For agents](https://quantum-brake.vercel.app/agents/) · [For shops](https://quantum-brake.vercel.app/merchants/) · [On-chain proof](https://quantum-brake.vercel.app/proof/).

Screens from the app (browser rehearsal against a copy of Aevum); the receipts below are live.

<img src="docs/media/step-trip-phone.jpg" alt="Setup step 4, Send it shopping, with the account funded and the allowance confirmed" width="200">
<img src="docs/media/approval-hero-phone.jpg" alt="The held 0.05 tUSD8 payment to the demo report shop, with Approve with vault key and Decline" width="200">
<img src="docs/media/activity-pills-phone.jpg" alt="The activity feed with Paid, Blocked and Held for you outcomes, each with a transaction link" width="200">
<img src="docs/media/frozen-phone.jpg" alt="The frozen status bar with its end date above the approved payment" width="200">

<img src="docs/media/landing-hero-paid-phone.jpg" alt="Landing receipt: 0.01 tUSD8 paid inside the 0.02 limit" width="200">
<img src="docs/media/landing-hero-blocked-phone.jpg" alt="Landing receipt: 0.01 tUSD8 to an unknown address, blocked" width="200">
<img src="docs/media/landing-hero-held-phone.jpg" alt="Landing receipt: 0.05 tUSD8 over the 0.02 limit, held for you" width="200">

## Use it from your own agent

In onboarding, choose **My own agent (MCP)**. Save the supplied environment values outside the repository and approve the allowance with your vault key. For an existing account, set `BRAKE_ACCOUNT` and `BRAKE_SESSION_KEY` to the account address and its authorized session private key. Keep the environment file private.

Install the workspace dependencies and use the same stdio configuration in Claude Code or Claude Desktop. The [MCP README](packages/brake-mcp/README.md#connect-claude-code-or-claude-desktop) covers file locations and startup.

```json
{
  "mcpServers": {
    "quantum-brake": {
      "command": "/absolute/path/to/node",
      "args": [
        "--env-file=/absolute/path/to/mcp.env",
        "/absolute/path/to/quantum-brake/packages/brake-mcp/src/index.ts"
      ]
    }
  }
}
```

| Tool | Result |
|---|---|
| `get_allowance()` | Caps, rolling spend, expiry, freeze, open queue size and tUSD8 balance. |
| `pay({ to, amount, reason, idempotencyKey? })` | Makes a payment using a decimal tUSD8 amount. Repeat the same key and details to retry. |
| `buy({ url })` | Reads a merchant quote, submits payment and fetches delivery. After an owner approval, call again with the same URL. |
| `get_receipt({ ref })` | Reads the outcome. An approved queue entry returns `paid` with `initialOutcome: "queued"`. |

Example tool messages and selected result fields. Transaction hashes and links are abbreviated.

```text
Merchant delivered the purchase.
{"outcome":"paid","txHash":"0x…","delivered":true}
The owner must approve this payment. Call buy again with the same URL after approval.
{"outcome":"queued","pendingId":"1","approveUrl":"https://…"}
Payment outcome is blocked.
{"outcome":"blocked","reason":"NotAllowlisted","txHash":"0x…"}
```

## Accept payments as a merchant

Return HTTP 402 with a JSON quote. The reference is `paymentRef({ chainId, account, token, payee, amount, item })` from the SDK. Use integer token base units as a string in JSON. This example shows the recorded basic purchase. The token address is in the testnet table and the reference is abbreviated.

```json
{
  "chainId": 44005,
  "account": "0xA2c6852A3a8FAd8668Fea52E7ff9EC25f13a347f",
  "token": "<tUSD8 contract address>",
  "payee": "0x33014845047C61CCF1672b7F6766C5Cc00999C09",
  "amount": "50000",
  "item": "aevum-health/v1/summary",
  "ref": "0x…"
}
```

```ts
import { verifyPayment } from '@quantum-brake/brake-sdk'

const proof = await verifyPayment(aevumClient, {
  txHash, account, token, payee, amount: BigInt(quote.amount), ref,
})
if (proof.ok) return deliverOrder(proof.blockNumber)
```

Use the merchant's stored order terms and an Aevum RPC client. The verifier requires a successful receipt, a matching `PaymentPaid` event from the account and a matching tUSD8 transfer to the merchant. Give each new order a distinct `item` and make delivery safe to retry. See the [report API](web/api/report.ts) for a handler that accepts a settlement hash or looks it up by reference.

## Testnet proof

| Aevum testnet | Value |
|---|---|
| Chain ID from `eth_chainId` | 44005 |
| LMS verifier | [`0x27B2c4AE0F39D336dCC28a7c3B23b7446B1cc0cd`](https://explorer-test.qday.info/address/0x27B2c4AE0F39D336dCC28a7c3B23b7446B1cc0cd) |
| Account factory | [`0x40F14b002fDA1A1b41D5b035e0e42E58408c2E13`](https://explorer-test.qday.info/address/0x40F14b002fDA1A1b41D5b035e0e42E58408c2E13) |
| EntryPoint v0.7 | [`0x0000000071727De22E5E9d8BAf0edAc6f37da032`](https://explorer-test.qday.info/address/0x0000000071727De22E5E9d8BAf0edAc6f37da032) |
| tUSD8 | [`0x456569838f1d43009A91ebA4263147Afd7233483`](https://explorer-test.qday.info/address/0x456569838f1d43009A91ebA4263147Afd7233483) |
| Recorded demo account | [`0xA2c6852A3a8FAd8668Fea52E7ff9EC25f13a347f`](https://explorer-test.qday.info/address/0xA2c6852A3a8FAd8668Fea52E7ff9EC25f13a347f) |
| Finished demo account | [`0x8AFDd0CCFDC4bC4a19500e316Aad3c1d065CC087`](https://explorer-test.qday.info/address/0x8AFDd0CCFDC4bC4a19500e316Aad3c1d065CC087) |

The [purchase record](deployments/purchase-44005.json) and [Spike B runbook](docs/runbook.md#live-spike-b-result) record submission through QDay's bundler. Each transaction below returned a successful receipt from Aevum. The purchase amounts come from the account's event logs. This recorded run used the reference merchant's regular tiers at 0.05 and 0.50 tUSD8.

| Outcome | On-chain evidence |
|---|---|
| Paid | [Basic report settled for 0.05 tUSD8](https://explorer-test.qday.info/tx/0xa705473bca8dc42a27233c05f5febe4b4e320ce82e86df17d5b74bb14321c4e9) |
| Blocked | [Unapproved recipient, no tUSD8 transfer](https://explorer-test.qday.info/tx/0x05df19906e88fa8cfc5eea6454c6517d5d7b73e6c18c3d5135a7a5092babd0ce) |
| Queued | [Full report at 0.50 tUSD8, pending owner approval](https://explorer-test.qday.info/tx/0x619d7e81db014e29952a9f4dc1c0f225f3bcafd0951e2ef8b16331a202080f5a) |
| Approved | [LMS owner approval settled the queued full report](https://explorer-test.qday.info/tx/0x9e355bcea66baef8f58230840b342c2ae9c1979c9e629d520e6854974dc1dca8) |
| Spike B | [LMS owner approval set the allowance](https://explorer-test.qday.info/tx/0x0aa6d5f63faab78625e090fca31cca23de866a23b8626daab62c276aec26afce) |

### Newest live run (Dec 10, 20:53:34–20:54:55 UTC, 81 s on-chain, QDay bundler, onboarding defaults)

Account [`0x0F2CE61A4d7f518B6D84026A25401b5A544Ac22C`](https://explorer-test.qday.info/address/0x0F2CE61A4d7f518B6D84026A25401b5A544Ac22C), run through the approval app with the default 0.02 tUSD8 per-payment cap and 0.20 tUSD8 daily cap. Each transaction returned a successful receipt from Aevum.

| Outcome | On-chain evidence |
|---|---|
| Created | [Account created by the factory](https://explorer-test.qday.info/tx/0xac4a64edabba2bf73d5d145db3a1fbc2fbe8789683914881478ae90e7b6e4bae) |
| Allowance 0.02 / 0.20 | [LMS owner approval set the caps and the shop](https://explorer-test.qday.info/tx/0x9548b6822d2dce663aa43dd18b208efbe7554262f9313508e77bca6934e6085a) |
| Paid 0.01 | [Basic report settled within the cap](https://explorer-test.qday.info/tx/0x678e8a15a01a9fcb0aea2e3bfc0cb6b7ffd4625029eaed82d8f5735146027c39) |
| Blocked | [0.01 tUSD8 to an unapproved recipient, no tUSD8 transfer](https://explorer-test.qday.info/tx/0x788ad18f073613f387dd426e7c14ae834a432bf6bca6356ec93269cf182f90da) |
| Queued 0.05 | [Full report over the per-payment cap, pending owner approval](https://explorer-test.qday.info/tx/0x3d660c849645a4fa289cab77253476021c27e7fb56756eb66ef0c480486de33b) |
| Approved (LMS) | [LMS owner approval settled the queued full report](https://explorer-test.qday.info/tx/0x32e8fc10cbd5cf1cc60e455e0fc4ccf5d030fab56cc269f8facfef41089b6939) |
| Guardian freeze | [Guardian key froze agent payments](https://explorer-test.qday.info/tx/0xed33f3859be5fc1ff70214a01ae34ef71eef317c4430336dac0a9ae443e689f3) |

### Verified source

QDay's Blockscout explorer lists Solidity compiler versions as of December 2026. The explorer reports verified source (a partial match, because the build omits CBOR metadata; see the bytecode check) for [LmsVerifier](https://explorer-test.qday.info/address/0x27B2c4AE0F39D336dCC28a7c3B23b7446B1cc0cd?tab=contract), [BrakeAccountFactory](https://explorer-test.qday.info/address/0x40F14b002fDA1A1b41D5b035e0e42E58408c2E13?tab=contract), and the [BrakeAccount demo instance](https://explorer-test.qday.info/address/0xA2c6852A3a8FAd8668Fea52E7ff9EC25f13a347f?tab=contract).

From the repository root, use the Foundry settings in `contracts/foundry.toml`. Pass the encoded constructor arguments for the BrakeAccount instance because the factory assembled them in the instance's CREATE2 initcode.

```sh
forge verify-contract 0x27B2c4AE0F39D336dCC28a7c3B23b7446B1cc0cd src/LmsVerifier.sol:LmsVerifier \
  --root contracts --verifier blockscout --verifier-url https://explorer-test.qday.info/api/ --chain 44005
forge verify-contract 0x40F14b002fDA1A1b41D5b035e0e42E58408c2E13 src/BrakeAccountFactory.sol:BrakeAccountFactory \
  --root contracts --verifier blockscout --verifier-url https://explorer-test.qday.info/api/ --chain 44005 \
  --constructor-args 0x0000000000000000000000000000000071727de22e5e9d8baf0edac6f37da032000000000000000000000000456569838f1d43009a91eba4263147afd723348300000000000000000000000027b2c4ae0f39d336dcc28a7c3b23b7446b1cc0cd
forge verify-contract 0xA2c6852A3a8FAd8668Fea52E7ff9EC25f13a347f src/BrakeAccount.sol:BrakeAccount \
  --root contracts --verifier blockscout --verifier-url https://explorer-test.qday.info/api/ --chain 44005 \
  --constructor-args 0x0000000000000000000000000000000071727de22e5e9d8baf0edac6f37da032000000000000000000000000456569838f1d43009a91eba4263147afd723348300000000000000000000000033014845047c61ccf1672b7f6766c5cc00999c0900000000000000000000000027b2c4ae0f39d336dcc28a7c3b23b7446b1cc0cd119379b0dad7ee814c5304e81ec364a142ea884efec47fc921e48d7cdc544aa500000000000000000000000033014845047c61ccf1672b7f6766c5cc00999c090000000000000000000000000000000000000000000000000000000000093a80
```

Run `pnpm verify:bytecode` for the independent [bytecode check](deployments/verification.md). It compares local Foundry output against Aevum runtime bytecode, validates immutable values and checks the constructor data and CREATE2 addresses. See [QDay feedback](FEEDBACK.md#1-explorer-compiler-list).

| Contract | Runtime bytes from `eth_getCode` | Runtime and constructor |
|---|---:|---|
| LmsVerifier | 1,464 | Match |
| BrakeAccountFactory | 14,872 | Match |
| BrakeAccount | 12,963 | Match |

## How it works

```mermaid
flowchart LR
  Agent["AI agent"] --> MCP["MCP server"]
  MCP -->|HTTP 402 quote and delivery| Merchant["Merchant API"]
  MCP -->|Agent UserOp| Bundler["QDay bundler"]
  App["Owner approval app"] --> Vault["Browser vault key"]
  Vault -->|Owner UserOp| Bundler
  App --> Guardian["Guardian key"]
  Guardian -->|Guardian UserOp| Bundler
  Bundler --> EP["EntryPoint v0.7"]
  EP --> Brake["BrakeAccount: agent, guardian, owner lanes"]
  Brake -->|Verify owner signature| LMS["LmsVerifier"]
  Brake -->|Settle payment| Token["tUSD8"]
  Token -->|Transfer| Payee["Merchant address"]
  Merchant -->|Check settlement event and token transfer| EP
```

`BrakeAccount` is an ERC-4337 account that holds the budget. The factory deploys it at the CREATE2 address returned by `getAddress(ownerKeyHash, safe, guardian, guardianMaxFreeze, salt)`.

| Factory argument | Meaning |
|---|---|
| `ownerKeyHash` | Keccak-256 hash of the LMS public key. |
| `safe` | Immutable recipient for all sweeps. |
| `guardian` | Address allowed to freeze or sweep. The owner can replace it. |
| `guardianMaxFreeze` | Limit per freeze call. The contract requires at least 24 hours so it can also apply the circuit breaker. |
| `salt` | Lets the same owner key create accounts at different addresses. |

Each UserOperation (UserOp) calls a single account function. The function selector, signature prefix and EntryPoint nonce key must agree on the lane.

| Lane | Nonce key in the contract | Signer | Calls |
|---|---:|---|---|
| Agent | 1 | ECDSA session key with an expiry | `pay` |
| Guardian | 2 | ECDSA guardian key | `freeze`, `sweep` |
| Owner | 3 | LMS vault key | `setAllowance`, `approvePending`, `declinePending`, `unfreeze`, `setGuardian`, `ownerSweep`, `setOwnerKey`, `approveHash`, `revokeHash` |

| `pay(payee, amount, ref)` outcome | Rule in the account |
|---|---|
| Paid | An allowlisted payee and an amount within both the per-payment cap and the rolling daily cap. The hourly buckets count each payment for 24 to 25 hours. |
| Queued | An allowlisted payment exceeds either cap. Up to 10 entries can be open. The owner can decline or approve the exact payee and amount within 7 days. Expired entries need to be declined to free their slots. |
| Blocked | An unapproved payee, zero amount, amount too large for the queue, full queue, or a freeze that lands between validation and execution. |

A recorded outcome consumes its reference. If the token transfer fails, execution reverts and the reference remains available. Owner-approved payments bypass the agent's spending caps. The circuit breaker freezes the agent for 24 hours on the first blocked attempt above the configured daily threshold. The guardian can also freeze or sweep by direct call, even with an empty EntryPoint deposit. Only the owner can unfreeze. Sweeps send tokens or native funds to the fixed safe.

ERC-1271 is closed by construction. `isValidSignature` accepts only an unexpired hash explicitly approved by the owner. Agent and guardian signatures grant no ERC-1271 authority. See [BrakeAccount](contracts/src/BrakeAccount.sol) and [design decisions](docs/decisions.md).

## Why this design

| Approach | Who signs agent payments | Agent payment count | Owner authority | Signature standard | Measured verify gas | Over-limit behavior | Approval UX |
|---|---|---|---|---|---|---|---|
| Generic agent-allowance vault | Delegated signer | Policy-specific | Admin sets and revokes policy | Implementation-specific | Implementation-specific | Policy-specific | Implementation-specific |
| Hashgate | Agent Winternitz one-time keys | 64 one-time keys per session, per its public write-up | Owner uses a separate 32-key pool, per its public write-up | Winternitz one-time signatures (WOTS) | About 200,000 per WOTS verification, per its public write-up | Policy rejects out-of-bounds payments | Browser demo for session grants and revocation |
| qID Agent Limits | Delegated ECDSA signer | No signature-imposed limit within the grant | Owner signs grants, revocations and withdrawals | ML-DSA-44 and ML-DSA-65 verification in Solidity (FIPS 204) | 4.8M for verification with an expanded key in Foundry. 5.21M for grant activation on Aevum, per its public write-up. | Spend over the cap reverts; its paid API answers HTTP 402 and agent payments cost about 97k gas | Dashboard for grant flow and signature checks |
| Quantum Brake | Agent ECDSA session key | No signature-imposed count limit. Caps, funding and expiry apply. | Owner signs allowance changes and individual approvals | ECDSA and LMS ([RFC 8554](https://www.rfc-editor.org/rfc/rfc8554), [NIST SP 800-208](https://csrc.nist.gov/pubs/sp/800/208/final)) | 166,694 median LMS execution gas across 40 fixtures | Eligible payments queue | Phone review, password or passkey unlock, approve or decline |

Hashgate protects both signers with post-quantum signatures and sponsors gas through a paymaster. qID checks ML-DSA at activation, then reuses the grant for ordinary payments. Its ML-DSA-44 implementation uses the same signature family as ML-DSA-65, [QDay's planned native scheme](https://wiki.qday.info/Knowledge/technical/developer-guide/precompiled-contracts/). [Hashgate write-up](https://github.com/vibhanshu-s/hashgate) · [qID write-up](https://github.com/MendeMatthias/qid-aevum-agent-limits#deployments-aevum-testnet-chain-44005)

Quantum Brake uses LMS only for owner actions. Its gas figure above measures the verifier alone. See [gas methodology](docs/gas.md).

## Threat model

| Component | Authority | If compromised and what bounds it |
|---|---|---|
| Owner vault key | Post-quantum approvals via LMS | Theft of the decrypted key grants owner authority, including changing caps, payees, guardian and owner key. The on-chain leaf bitmap rejects reuse of a consumed signature index. |
| Agent session key | ECDSA | Can spend to allowlisted shops within caps before expiry, fill the queue, trigger auto-freeze and burn the account's EntryPoint gas deposit. It can neither approve queued payments nor authorize ERC-1271 hashes. |
| Guardian key | ECDSA | Can interrupt spending, repeat a bounded freeze and sweep funds only to the fixed safe. It cannot choose the sweep recipient or sign approvals. |
| Bundler | QDay infrastructure | Can delay or refuse inclusion. EntryPoint and the account validate the signed call and its nonce. |
| tUSD8 admin | Token controls | Can pause transfers and blacklist accounts. The account cannot bypass token policy. |
| Aevum accounts | Network ECDSA keys | Compromise can expose ordinary accounts, including the safe if it is an ECDSA address. The account still checks LMS for owner calls. |
| Demo sponsor and hosted agent | Sponsor ECDSA key and server-derived session keys | The sponsor funds demo accounts and is their fixed safe. A compromised demo agent can exercise each configured session key's bounded authority. The browser retains the owner vault key. |

A bundler's validation rejection for a frozen or expired session, or a reused LMS signature, never reaches the chain and has no transaction hash. A mined Blocked payment has a receipt and can cost gas. A compliant merchant waits for actual settlement.

## Key handling

- **Vault.** The browser generates the LMS key in a worker. A random data key encrypts the private key and counter with AES-256-GCM. The password wraps that key using AES-GCM and PBKDF2-SHA-256 with 600,000 iterations. An optional WebAuthn passkey wraps it separately via PRF output and HKDF-SHA-256. These parameters are set in the [vault code](web/app/vault-crypto.ts) and [passkey code](web/app/passkey.ts).
- **Auto-lock.** The app drops the unlocked key after five minutes idle or 60 seconds in the background, as configured in the [approval app](web/app/wallet.ts). Manual lock is also available.
- **One-time signatures.** Under a same-origin Web Lock, the app reads the on-chain bitmap, chooses an unused leaf and writes the next index to IndexedDB before it signs. A released signature consumes its leaf even if it never lands. Use one browser profile and origin per signing key.
- **Rotation and backup.** Each H10 key has 1,024 leaves, shared across all owner actions. Use `setOwnerKey` while the current key can still sign. A backup is read-only in a fresh browser profile because the chain cannot reveal a signature that was released but never mined. The guardian key is excluded from the backup.
- **Standards boundary.** SP 800-208 specifies hardware cryptographic modules for stateful signing keys. The browser vault does not meet that requirement.
- **Guardian.** The browser stores its guardian key unencrypted in IndexedDB for emergency freeze while the vault is locked. Its authority is bounded by the freeze limit and the fixed safe recipient.

## Gas

| Measurement | Gas | Method |
|---|---:|---|
| Median LMS verification | 166,694 | Foundry verifier frame across 40 fixture signatures |
| Costliest LMS signature found | 224,828 | Foundry verifier frame, selected from 2²⁴ candidate messages |
| Initial owner allowance | 496,563 | Foundry EntryPoint transaction after refunds |
| First agent payment and repeat to same shop | 251,660 / 200,786 | Foundry EntryPoint transactions after refunds, mock token |
| Queued / Blocked | 201,515 / 192,416 | Same suite, after refunds |
| Owner approval / guardian freeze | 358,268 / 97,969 | Same suite, after refunds |

See [gas measurements](docs/gas.md) for the test commands, calldata costs and the read-only Aevum cross-check.

## Known constraints

| Limit | Effect |
|---|---|
| Shanghai-level opcode support | Aevum rejects `TSTORE` and `MCOPY`. The [CI opcode gate](scripts/check-shanghai.sh) checks compiled constructor and runtime code. |
| RPC log range | `eth_getLogs` rejects requests spanning more than 1,000 blocks. The app pages older history through Blockscout. |
| Bundler fee | The SDK applies a 1 gwei minimum tip. The bundler's recommendation varies. The Aevum base fee was 7 wei in the December 10 read-only check. See [fee feedback](FEEDBACK.md#3-rpc-gas-price-and-bundler-tip). |
| Source verification | All three have partially verified source on Blockscout (no CBOR metadata) and a reproducible bytecode check above. |
| Token contract signatures | tUSD8 checks ERC-1271 by static call. The account answers from owner hash approvals in storage. |
| Full contract per account | The [reference account creation receipt](https://explorer-test.qday.info/tx/0x5c9999deac222c2d2a62f4edc5a6bdf2b6daec0ca96d405b0a8fcff1ef5ceede) used 2,800,578 gas. |
| Account scope | One session key per account and one payment token, tUSD8. |
| Record lookup | Older receipts can fall outside the SDK's bounded history search. Delivery also accepts a known settlement transaction hash. |

## Migration to ML-DSA-65

[`IPqVerifier`](contracts/src/IPqVerifier.sol) separates verification from account policy. [The adapter stub](contracts/src/MlDsa65PrecompileAdapter.sol) calls a configured precompile address and has mock tests. When QDay publishes its ML-DSA-65 precompile, the adapter needs the official address and interface tests. In an account version with stateless validation, `setOwnerKey` can select the verifier and the new public key hash. The deployed account requires an LMS leaf index below 1,024 and rejects the adapter's stateless sentinel. A dedicated validation branch and a compatible account deployment are required. See [the owner-validation decision](docs/decisions.md).

## Who pays and why

The intended users are individuals and small teams that let agents buy data, API calls or reports. They fund the account and its EntryPoint gas deposit. The testnet demo sponsor funds those for the hosted walkthrough. Merchants receive tUSD8 after settlement.

The proposed business model is a paid team subscription for shared policies, approval notifications and audit exports. The MCP server reaches teams through their existing agent client. The verifier lets merchant developers integrate paid endpoints without integrating the owner app. A mainnet pilot would follow an external contract and key-management review, a funded recovery rehearsal, and integration testing on QDay's mainnet payment infrastructure.

## Roadmap

- Deploy accounts as clones, add several session keys and support per-shop caps.
- Add x402 interoperability through EIP-3009 with owner-approved hashes.
- Add stateless ML-DSA-65 owner validation when QDay ships the precompile.
- Package the owner lane as an ERC-7579-style validator and publish the LMS, SDK and MCP packages to npm with API docs.
- Add push notifications, improve the installable app and design guardian recovery. Evaluate a hosted LLM integration separately.

## Run it yourself

Use Node 24 for the workspace and hosted build, pnpm as pinned in [package.json](package.json), Foundry and gitleaks. Follow the [runbook](docs/runbook.md) to deploy or reproduce the recorded purchases.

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

The fork rehearsals write to Anvil and require live upstream reads. If Spike B fails with `Excess blob gas not set`, see the [Shanghai workaround](docs/runbook.md#anvil-shanghai-workaround). The SDK live test and bytecode check only read Aevum.

```sh
pnpm rehearse:spike-b
pnpm --filter @quantum-brake/brake-mcp test:fork
pnpm --filter @quantum-brake/web exec playwright install chromium
pnpm --filter @quantum-brake/web test:e2e
pnpm --filter @quantum-brake/brake-sdk test:live
pnpm verify:bytecode
```

Use [`.env.example`](.env.example), the [web setup guide](web/README.md) and the [MCP README](packages/brake-mcp/README.md). Keep private keys and credentials out of git.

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

## Repository map

| Path | Purpose |
|---|---|
| [contracts](contracts) | Account, factory, verifiers, controls and Foundry tests |
| [packages/lms](packages/lms) | TypeScript LMS signer and verifier |
| [packages/brake-sdk](packages/brake-sdk) | UserOp submission and payment verification |
| [packages/brake-mcp](packages/brake-mcp) | Agent tools over MCP |
| [web](web) | Landing page, approval app, reference merchant and browser tests |
| [deployments](deployments) | Deployment, bytecode and purchase records |
| [docs](docs) | Decisions, gas measurements, runbook and submission material |
| [FEEDBACK.md](FEEDBACK.md) | Aevum developer feedback |

Tests: 157 Foundry test functions and 8 invariants in [contracts/test](contracts/test), plus 6 LMS end-to-end and gas tests in [contracts/test-ffi](contracts/test-ffi) (`FOUNDRY_PROFILE=ffi`).

## Shared/prior work

The author built Qrypt, a personal wallet with post-quantum signing, at ETHGlobal Mumbai (November 6–7, 2026, as recorded in the project history). Quantum Brake uses a new LMS verifier for agent payment approvals on Aevum. It reuses no Qrypt code. The MIT control libraries live in this repository. The author's earlier Mandate project (September 2026; agent spending caps with a hardware co-sign and an MCP server, on Base Sepolia) explored the same idea; Quantum Brake shares no code with it.

## AI usage

The author directed and reviewed work by Claude Code and OpenAI Codex. Quantum Brake calls no LLM API. A real agent connects through MCP.

## License

MIT, except the files that build on eth-infinitism `account-abstraction` (`BrakeAccount`, `BrakeAccountFactory`, their tests and the deploy script). Those inherit its GPL-3.0 licence, and each file says so in its SPDX header. The LMS verifier, the control libraries in `contracts/src/controls` and the TypeScript packages stay MIT.
