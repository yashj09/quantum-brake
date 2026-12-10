# Design

How the account, the agent tools and the merchant check fit together, plus known constraints, the ML-DSA-65 migration path, who pays, the roadmap and a map of the repository. Individual choices and their reasons are in [decisions](decisions.md); keys and threats are in [security](security.md).

## Architecture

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

## Agent tools

In onboarding, choose **My own agent (MCP)**. Save the supplied environment values outside the repository and approve the allowance with your vault key. For an existing account, set `BRAKE_ACCOUNT` and `BRAKE_SESSION_KEY` to the account address and its authorized session private key. Keep the environment file private. The [MCP README](../packages/brake-mcp/README.md#connect-claude-code-or-claude-desktop) covers file locations and startup.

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

## Merchant check

Return HTTP 402 with a JSON quote. The reference is `paymentRef({ chainId, account, token, payee, amount, item })` from the SDK. Use integer token base units as a string in JSON. This example shows the recorded basic purchase. The token address is in the [contracts table](proof.md#contracts-and-accounts) and the reference is abbreviated.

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

Use the merchant's stored order terms and an Aevum RPC client. The verifier requires a successful receipt, a matching `PaymentPaid` event from the account and a matching tUSD8 transfer to the merchant. Give each new order a distinct `item` and make delivery safe to retry. See the [report API](../web/api/report.ts) for a handler that accepts a settlement hash or looks it up by reference.

## Comparison in full

| Approach | Who signs agent payments | Agent payment count | Owner authority | Signature standard | Measured verify gas | Over-limit behavior | Approval UX |
|---|---|---|---|---|---|---|---|
| Generic agent-allowance vault | Delegated signer | Policy-specific | Admin sets and revokes policy | Implementation-specific | Implementation-specific | Policy-specific | Implementation-specific |
| Hashgate | Agent Winternitz one-time keys | 64 one-time keys per session, per its public write-up | Owner uses a separate 32-key pool, per its public write-up | Winternitz one-time signatures (WOTS) | About 200,000 per WOTS verification, per its public write-up | Policy rejects out-of-bounds payments | Browser demo for session grants and revocation |
| qID Agent Limits | Delegated ECDSA signer | No signature-imposed limit within the grant | Owner signs grants, revocations and withdrawals | ML-DSA-44 and ML-DSA-65 verification in Solidity (FIPS 204) | 4.8M for verification with an expanded key in Foundry. 5.21M for grant activation on Aevum, per its public write-up. | Spend over the cap reverts; its paid API answers HTTP 402 and agent payments cost about 97k gas | Dashboard for grant flow and signature checks |
| Quantum Brake | Agent ECDSA session key | No signature-imposed count limit. Caps, funding and expiry apply. | Owner signs allowance changes and individual approvals | ECDSA and LMS ([RFC 8554](https://www.rfc-editor.org/rfc/rfc8554), [NIST SP 800-208](https://csrc.nist.gov/pubs/sp/800/208/final)) | 166,694 median LMS execution gas across 40 fixtures | Eligible payments queue | Phone review, password or passkey unlock, approve or decline |

Hashgate protects both signers with post-quantum signatures and sponsors gas through a paymaster. qID checks ML-DSA at activation, then reuses the grant for ordinary payments. Its ML-DSA-44 implementation uses the same signature family as ML-DSA-65, [QDay's planned native scheme](https://wiki.qday.info/Knowledge/technical/developer-guide/precompiled-contracts/). [Hashgate write-up](https://github.com/vibhanshu-s/hashgate) · [qID write-up](https://github.com/MendeMatthias/qid-aevum-agent-limits#deployments-aevum-testnet-chain-44005)

Quantum Brake uses LMS only for owner actions. Its gas figure above measures the verifier alone. See [gas methodology](gas.md).

## Known constraints

| Limit | Effect |
|---|---|
| Shanghai-level opcode support | Aevum rejects `TSTORE` and `MCOPY`. The [CI opcode gate](../scripts/check-shanghai.sh) checks compiled constructor and runtime code. |
| RPC log range | `eth_getLogs` rejects requests spanning more than 1,000 blocks. The app pages older history through Blockscout. |
| Bundler fee | The SDK applies a 1 gwei minimum tip. The bundler's recommendation varies. The Aevum base fee was 7 wei in the December 10 read-only check. See [fee feedback](../FEEDBACK.md#3-rpc-gas-price-and-bundler-tip). |
| Source verification | All three have partially verified source on Blockscout (no CBOR metadata) and a reproducible [bytecode check](proof.md#verified-source). |
| Token contract signatures | tUSD8 checks ERC-1271 by static call. The account answers from owner hash approvals in storage. |
| Full contract per account | The [reference account creation receipt](https://explorer-test.qday.info/tx/0x5c9999deac222c2d2a62f4edc5a6bdf2b6daec0ca96d405b0a8fcff1ef5ceede) used 2,800,578 gas. |
| Account scope | One session key per account and one payment token, tUSD8. |
| Record lookup | Older receipts can fall outside the SDK's bounded history search. Delivery also accepts a known settlement transaction hash. |

## Migration to ML-DSA-65

[`IPqVerifier`](../contracts/src/IPqVerifier.sol) separates verification from account policy. [The adapter stub](../contracts/src/MlDsa65PrecompileAdapter.sol) calls a configured precompile address and has mock tests. When QDay publishes its ML-DSA-65 precompile, the adapter needs the official address and interface tests. In an account version with stateless validation, `setOwnerKey` can select the verifier and the new public key hash. The deployed account requires an LMS leaf index below 1,024 and rejects the adapter's stateless sentinel. A dedicated validation branch and a compatible account deployment are required. See [the owner-validation decision](decisions.md).

## Who pays and why

The intended users are individuals and small teams that let agents buy data, API calls or reports. They fund the account and its EntryPoint gas deposit. The testnet demo sponsor funds those for the hosted walkthrough. Merchants receive tUSD8 after settlement.

The proposed business model is a paid team subscription for shared policies, approval notifications and audit exports. The MCP server reaches teams through their existing agent client. The verifier lets merchant developers integrate paid endpoints without integrating the owner app. A mainnet pilot would follow an external contract and key-management review, a funded recovery rehearsal, and integration testing on QDay's mainnet payment infrastructure.

## Roadmap

- Deploy accounts as clones, add several session keys and support per-shop caps.
- Add x402 interoperability through EIP-3009 with owner-approved hashes.
- Add stateless ML-DSA-65 owner validation when QDay ships the precompile.
- Package the owner lane as an ERC-7579-style validator and publish the LMS, SDK and MCP packages to npm with API docs.
- Add push notifications, improve the installable app and design guardian recovery. Evaluate a hosted LLM integration separately.

## Repository map

| Path | Purpose |
|---|---|
| [contracts](../contracts) | Account, factory, verifiers, controls and Foundry tests |
| [packages/lms](../packages/lms) | TypeScript LMS signer and verifier |
| [packages/brake-sdk](../packages/brake-sdk) | UserOp submission and payment verification |
| [packages/brake-mcp](../packages/brake-mcp) | Agent tools over MCP |
| [web](../web) | Landing page, approval app, reference merchant and browser tests |
| [deployments](../deployments) | Deployment, bytecode and purchase records |
| [docs](.) | Design, security, proof, decisions, gas measurements, runbook and submission material |
| [FEEDBACK.md](../FEEDBACK.md) | Aevum developer feedback |
