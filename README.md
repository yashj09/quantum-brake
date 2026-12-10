# Quantum Brake

**Spending limits your AI can't break.** Small payments go through on their own, anything bigger waits for your tap, and QDay Aevum verifies the owner's LMS signature on-chain for post-quantum approvals.

[Live site](https://quantum-brake.vercel.app/) · [Try it](https://quantum-brake.vercel.app/app/) · [Finished demo](https://quantum-brake.vercel.app/app/?account=0x8AFDd0CCFDC4bC4a19500e316Aad3c1d065CC087&demo=1) · [On-chain proof](https://quantum-brake.vercel.app/proof/) · Open Innovation, [Aevum Builder Challenge #1](https://dorahacks.io/hackathon/qday/detail)

Demo video: [Youtube Demo](https://youtu.be/4K1C58uKc-I)

<img src="docs/media/readme-landing.jpg" alt="Landing page with a paid 0.01 tUSD8 receipt" width="720">

## The problem and what it does

An agent that buys reports or paid API calls needs room to act, but a rule in its own instructions is only as strong as the agent. Quantum Brake puts the rules in an ERC-4337 account on Aevum:

- **Paid.** The agent pays approved shops on its own, within a per-payment cap and a rolling daily cap.
- **Blocked.** A payment to anyone else is refused on-chain and moves no tokens.
- **Held for you.** A bigger payment waits until the owner approves or declines it in the app.
- **Freeze.** One tap stops all agent payments.

Owner approvals are signed with LMS ([RFC 8554](https://www.rfc-editor.org/rfc/rfc8554), [NIST SP 800-208](https://csrc.nist.gov/pubs/sp/800/208/final)) and verified on-chain on QDay Aevum.

## Try it in about 3 minutes

Open [the site](https://quantum-brake.vercel.app/) in a fresh browser profile and select **Try it: approve a payment**. No wallet is needed. Each on-chain step takes 5–30 seconds.

1. **Create your vault key**: choose a password of at least 12 characters and select **Create vault key**. Under **Open a funded test account**, select **Create my account**.
2. **Set your agent's limits**: choose **Demo agent (hosted)**, keep the suggested caps and select **Set allowance with vault key**.
3. **Send it shopping**: select **Run a shopping trip**. The basic report is **Paid**, the unfamiliar shop is **Blocked**, and the full report is **Held for you**.
4. **Approve the held payment** under **Needs your approval**: check the recipient and amount and select **Approve with vault key**. The app delivers the full report after settlement, and **Activity** shows each outcome with its transaction link.
5. Select **Freeze now** to suspend agent payments. The vault can stay locked.

The hosted trip uses a scripted demo agent. A real agent uses the same account through MCP (see [Use it](#use-it)).

<img src="docs/media/readme-approval.jpg" alt="A held 0.05 tUSD8 payment with Approve with vault key and Decline" width="400"> <img src="docs/media/readme-activity.jpg" alt="Finished demo activity: frozen, queued then approved and paid, blocked, paid" width="400">

Left: browser rehearsal on an Aevum fork. Right: the live finished demo account.

## How it works

| Lane | Signer | Can call |
|---|---|---|
| Agent | ECDSA session key with an expiry | `pay` |
| Guardian | ECDSA guardian key | `freeze`, `sweep` (only to the fixed safe) |
| Owner | LMS vault key | `setAllowance`, `approvePending`, `declinePending`, `unfreeze`, `setGuardian`, `ownerSweep`, `setOwnerKey`, `approveHash`, `revokeHash` |

- **Outcomes are events, not reverts.** `pay` records Paid, Queued or Blocked and consumes the payment reference, so a retry cannot repeat an attempt.
- **Approval binds the exact payee and amount.** The owner reviews both on screen, and the contract settles only that stored entry.
- **Circuit breaker.** Blocked attempts above a daily threshold freeze the agent for 24 hours. Only the owner can unfreeze.
- **ERC-1271 is closed by construction.** `isValidSignature` accepts only a hash the owner approved, so a session key cannot reach a token's separate authorization path.

The architecture diagram, outcome rules and factory arguments are in [docs/design.md](docs/design.md).

## Proof on Aevum testnet

| Contract | Address |
|---|---|
| LmsVerifier | [`0x27B2c4AE0F39D336dCC28a7c3B23b7446B1cc0cd`](https://explorer-test.qday.info/address/0x27B2c4AE0F39D336dCC28a7c3B23b7446B1cc0cd) |
| BrakeAccountFactory | [`0x40F14b002fDA1A1b41D5b035e0e42E58408c2E13`](https://explorer-test.qday.info/address/0x40F14b002fDA1A1b41D5b035e0e42E58408c2E13) |
| EntryPoint v0.7 | [`0x0000000071727De22E5E9d8BAf0edAc6f37da032`](https://explorer-test.qday.info/address/0x0000000071727De22E5E9d8BAf0edAc6f37da032) |
| tUSD8 | [`0x456569838f1d43009A91ebA4263147Afd7233483`](https://explorer-test.qday.info/address/0x456569838f1d43009A91ebA4263147Afd7233483) |

Newest live run: December 10, 20:53:34–20:54:55 UTC, 81 s on-chain, QDay bundler, onboarding defaults (0.02 tUSD8 per payment, 0.20 per day), account [`0x0F2C…c22C`](https://explorer-test.qday.info/address/0x0F2CE61A4d7f518B6D84026A25401b5A544Ac22C). Every row returned a successful receipt.

| Step | Receipt |
|---|---|
| Account created | [Created](https://explorer-test.qday.info/tx/0xac4a64edabba2bf73d5d145db3a1fbc2fbe8789683914881478ae90e7b6e4bae) |
| Allowance 0.02 / 0.20 | [LMS owner approval](https://explorer-test.qday.info/tx/0x9548b6822d2dce663aa43dd18b208efbe7554262f9313508e77bca6934e6085a) |
| Basic report, 0.01 | [Paid](https://explorer-test.qday.info/tx/0x678e8a15a01a9fcb0aea2e3bfc0cb6b7ffd4625029eaed82d8f5735146027c39) |
| Unapproved recipient, 0.01 | [Blocked, no tUSD8 transfer](https://explorer-test.qday.info/tx/0x788ad18f073613f387dd426e7c14ae834a432bf6bca6356ec93269cf182f90da) |
| Full report, 0.05 | [Queued](https://explorer-test.qday.info/tx/0x3d660c849645a4fa289cab77253476021c27e7fb56756eb66ef0c480486de33b) |
| LMS approval settles it | [Approved](https://explorer-test.qday.info/tx/0x32e8fc10cbd5cf1cc60e455e0fc4ccf5d030fab56cc269f8facfef41089b6939) |
| Guardian freeze | [Frozen](https://explorer-test.qday.info/tx/0xed33f3859be5fc1ff70214a01ae34ef71eef317c4430336dac0a9ae443e689f3) |

The [proof page](https://quantum-brake.vercel.app/proof/) shows the finished demo account; [docs/proof.md](docs/proof.md) has the older recorded run. Blockscout shows verified source for all three contracts as a partial match (the build omits CBOR metadata), and `pnpm verify:bytecode` compares Aevum runtime code, constructor data and CREATE2 addresses with local Foundry output.

## Use it

**For agents.** In onboarding, choose **My own agent (MCP)** and keep the supplied env file outside the repository. Tools: `get_allowance`, `pay`, `buy`, `get_receipt`. [Agent guide](https://quantum-brake.vercel.app/agents/).

```json
{
  "mcpServers": {
    "quantum-brake": {
      "command": "/absolute/path/to/node",
      "args": ["--env-file=/absolute/path/to/mcp.env",
               "/absolute/path/to/quantum-brake/packages/brake-mcp/src/index.ts"]
    }
  }
}
```

**For shops.** Answer HTTP 402 with a JSON quote (`chainId`, `account`, `token`, `payee`, `amount` in base units, `item`, and `ref` from the SDK's `paymentRef`). Before delivery, check settlement:

```ts
import { verifyPayment } from '@quantum-brake/brake-sdk'

const proof = await verifyPayment(aevumClient, {
  txHash, account, token, payee, amount: BigInt(quote.amount), ref,
})
if (proof.ok) return deliverOrder(proof.blockNumber)
```

It requires a successful receipt, a matching `PaymentPaid` event and a matching tUSD8 transfer. [Shop guide](https://quantum-brake.vercel.app/merchants/).

## Why this design

| Approach | Who signs agent payments | Limit on number of payments | Owner signature standard | Verify gas | Over-limit behaviour |
|---|---|---|---|---|---|
| Generic agent-allowance vault | Delegated signer | Policy-specific | Implementation-specific | Implementation-specific | Policy-specific |
| Hashgate | Agent Winternitz one-time keys | 64 one-time keys per session, per its public write-up | WOTS | About 200,000 per verification, per its public write-up | Policy rejects the payment |
| qID Agent Limits | Delegated ECDSA signer | No signature-imposed limit within the grant | ML-DSA-44 / ML-DSA-65 in Solidity (FIPS 204) | 4.8M in Foundry; 5.21M grant activation on Aevum, per its public write-up | Spend over the cap reverts |
| Quantum Brake | Agent ECDSA session key | None; caps, funding and expiry apply | LMS (RFC 8554) | 166,694 median across 40 fixtures | Eligible payments queue for the owner |

Each design trades differently: Hashgate puts post-quantum signatures on both signers, and qID uses ML-DSA, the family of QDay's planned native scheme. Our figure measures the LMS verifier alone ([method](docs/gas.md)). Sources: [full comparison](docs/design.md#comparison-in-full).

## Honest limits

- Only owner approvals are post-quantum. Agent, guardian and Aevum account keys use ECDSA.
- A hijacked session key can spend to approved shops within the caps and burn the account's EntryPoint gas deposit.
- The browser vault is not the hardware module that SP 800-208 calls for.
- One payment token (tUSD8) and one session key per account.
- A rejection during validation (frozen or expired session, reused LMS signature) never reaches the chain, so it has no tx hash.
- The bundler can delay or refuse operations, and the tUSD8 admin can pause or blacklist.

## Run it

```sh
git clone --recurse-submodules https://github.com/yashj09/quantum-brake.git && cd quantum-brake
pnpm install --frozen-lockfile
pnpm test:contracts   # 157 Foundry tests + 8 invariants, then 6 LMS end-to-end tests
pnpm -r test          # 175 TypeScript tests across lms, brake-sdk, brake-mcp and web
pnpm verify:bytecode  # read-only comparison against Aevum
```

Needs Node 24, pnpm, Foundry and gitleaks. Deployment, fork rehearsals and env vars: [docs/runbook.md](docs/runbook.md).

## More

- [Design](docs/design.md): architecture, outcome rules, full comparison, known constraints, ML-DSA-65 migration, who pays, roadmap, repository map.
- [Security](docs/security.md): threat model and key handling.
- [Proof](docs/proof.md): all accounts, the older recorded run and explorer verification commands.
- [Gas](docs/gas.md) · [Decisions](docs/decisions.md) · [Runbook](docs/runbook.md) · [Submission summary](docs/submission.md) · [Developer feedback for QDay](FEEDBACK.md).
- **AI usage.** The author directed and reviewed work by Claude Code and OpenAI Codex. Quantum Brake calls no LLM API; a real agent connects through MCP.
- **Earlier work.** All code in this repository was written during the build window. The author's earlier Mandate project (September 2026; agent spending caps with a hardware co-sign and an MCP server, on Base Sepolia) explored the same idea; Quantum Brake shares no code with it.
- **License.** MIT, except `BrakeAccount`, `BrakeAccountFactory`, their tests and the deploy script, which build on eth-infinitism `account-abstraction` and inherit its GPL-3.0 licence as stated in each SPDX header. The LMS verifier, the control libraries in `contracts/src/controls` and the TypeScript packages stay MIT.
