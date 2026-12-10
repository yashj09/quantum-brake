# Quantum Brake

**Spending limits your AI can't break.** Small payments go through on their own; anything bigger waits for your tap. QDay Aevum verifies the owner's Leighton–Micali Signature (LMS) on-chain for post-quantum approvals.

**Track** · Open Innovation, Aevum Builder Challenge #1

## Problem

An agent that buys reports or calls paid APIs needs room to act without asking each time, yet it reads pages that can try to redirect a payment or ask for more. A spending rule in the agent's own instructions leaves that agent to enforce it. Quantum Brake puts the rules in the account and gives the owner a separate key.

## How it works

- **Agent.** A local MCP server exposes `pay`, `buy`, `get_allowance` and `get_receipt` to Claude. It uses an expiring ECDSA session key whose only authority is to call `pay`. The Aevum account checks the allowlist and both spending caps. It records Paid, Queued or Blocked under a payment reference.
- **Merchant.** A merchant issues a price using HTTP 402. A quote binds the chain, account, token, recipient, amount and item to a payment reference. One SDK call checks for the account's settlement event and the matching token transfer before fulfillment.
- **Owner.** A browser vault holds the LMS key. The owner reviews the recipient and amount, then approves or declines after password or optional passkey unlock. The contract binds the approval to that recipient and amount. A guardian can freeze agent spending with one tap.

## What you can try

Open the [live site](https://quantum-brake.vercel.app/), select **Try it: approve a payment** on the landing page, create a vault key and select **Create my account**. Connect the hosted demo agent, sign the allowance, and run the shopping trip. The basic report is Paid, a payment to an unfamiliar shop is Blocked, and the full report is held for your approval. Approve it, see it delivered, then freeze agent spending. The hosted trip is scripted; **My own agent (MCP)** connects a real agent. Or open the [finished demo](https://quantum-brake.vercel.app/app/?account=0x8AFDd0CCFDC4bC4a19500e316Aad3c1d065CC087&demo=1).

## Aevum proof

Every row is a successful receipt on Aevum testnet (chain 44005); both runs used QDay's bundler.

Newest live run, December 10, 20:53:34–20:54:55 UTC (81 s on-chain, onboarding defaults), account [`0x0F2C…c22C`](https://explorer-test.qday.info/address/0x0F2CE61A4d7f518B6D84026A25401b5A544Ac22C):

| Outcome | Receipt |
|---|---|
| Account created | [Created](https://explorer-test.qday.info/tx/0xac4a64edabba2bf73d5d145db3a1fbc2fbe8789683914881478ae90e7b6e4bae) |
| Allowance 0.02 / 0.20 | [LMS approval](https://explorer-test.qday.info/tx/0x9548b6822d2dce663aa43dd18b208efbe7554262f9313508e77bca6934e6085a) |
| Basic report, 0.01 | [Paid](https://explorer-test.qday.info/tx/0x678e8a15a01a9fcb0aea2e3bfc0cb6b7ffd4625029eaed82d8f5735146027c39) |
| Unapproved recipient | [Blocked](https://explorer-test.qday.info/tx/0x788ad18f073613f387dd426e7c14ae834a432bf6bca6356ec93269cf182f90da) |
| Full report, 0.05 | [Queued](https://explorer-test.qday.info/tx/0x3d660c849645a4fa289cab77253476021c27e7fb56756eb66ef0c480486de33b) |
| LMS approval settles it | [Approved](https://explorer-test.qday.info/tx/0x32e8fc10cbd5cf1cc60e455e0fc4ccf5d030fab56cc269f8facfef41089b6939) |
| Guardian freeze | [Frozen](https://explorer-test.qday.info/tx/0xed33f3859be5fc1ff70214a01ae34ef71eef317c4430336dac0a9ae443e689f3) |

Earlier recorded purchase at the shop's regular tiers:

| Outcome | Receipt |
|---|---|
| Basic report, 0.05 | [Paid](https://explorer-test.qday.info/tx/0xa705473bca8dc42a27233c05f5febe4b4e320ce82e86df17d5b74bb14321c4e9) |
| Unapproved recipient | [Blocked](https://explorer-test.qday.info/tx/0x05df19906e88fa8cfc5eea6454c6517d5d7b73e6c18c3d5135a7a5092babd0ce) |
| Full report, 0.50 | [Queued](https://explorer-test.qday.info/tx/0x619d7e81db014e29952a9f4dc1c0f225f3bcafd0951e2ef8b16331a202080f5a) |
| LMS approval settles it | [Approved](https://explorer-test.qday.info/tx/0x9e355bcea66baef8f58230840b342c2ae9c1979c9e629d520e6854974dc1dca8) |

`pnpm verify:bytecode` compares Aevum runtime code with Foundry artifacts, including constructor data, immutables and CREATE2 addresses.

## What is new

A reusable session key handles routine payments, so the signature scheme imposes no payment count limit on an agent. LMS (RFC 8554, NIST SP 800-208) handles owner approvals and policy changes. Foundry measured a median of 166,694 gas inside the verifier over 40 fixture signatures. Over-cap purchases wait for human review. Repeated blocked attempts can freeze the session. ERC-1271 only accepts explicit owner-approved hashes, so the session key cannot reach a token's separate authorization path.

## Limits and next steps

Only the owner signature is post-quantum; agent, guardian and Aevum account keys use ECDSA. The bundler can delay or refuse operations, tUSD8 can pause or blacklist, and a compromised session key can drain the account's gas deposit. SP 800-208 calls for hardware modules for stateful keys; the browser vault is not one. The prototype uses one token and one session key per account.

The intended users are people and small teams that let agents buy data. A proposed team subscription funds shared spending policies, approval notifications and audit exports. The path to mainnet includes external review, key recovery testing and a small pilot.

## Links

[Live site](https://quantum-brake.vercel.app/) · [Approval app](https://quantum-brake.vercel.app/app/) · [Finished demo](https://quantum-brake.vercel.app/app/?account=0x8AFDd0CCFDC4bC4a19500e316Aad3c1d065CC087&demo=1) · [For agents](https://quantum-brake.vercel.app/agents/) · [For shops](https://quantum-brake.vercel.app/merchants/) · [On-chain proof](https://quantum-brake.vercel.app/proof/) · [Repository](https://github.com/yashj09/quantum-brake) · [Developer feedback](https://github.com/yashj09/quantum-brake/blob/main/FEEDBACK.md)

Demo video: https://youtu.be/4K1C58uKc-I
