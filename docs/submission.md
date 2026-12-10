# Quantum Brake

**The approval layer for agent payments.** An AI agent pays approved shops within the limits you set. A larger payment waits for you to approve the exact recipient and amount in a phone-first app. QDay Aevum verifies the owner's Leighton–Micali Signature (LMS) on-chain for post-quantum approvals.

**Track** · Open Innovation, Aevum Builder Challenge #1

## Problem

An agent that can buy reports or call paid APIs needs room to act without prompting a person each time. It also reads material from outside the organization. A page can try to redirect a payment or request more than the owner intended. A spending rule in the agent's instructions gives the same agent responsibility for enforcing it. Quantum Brake puts the rules in the account and gives the owner a separate key for decisions about that account.

## How it works

- **Agent.** A local MCP server exposes `pay`, `buy`, `get_allowance` and `get_receipt` to Claude. It uses an expiring ECDSA session key whose only authority is to call `pay`. The Aevum account checks the allowlist and both spending caps. It records Paid, Queued or Blocked under a payment reference. Repeating that reference recovers the recorded outcome.
- **Merchant.** A merchant issues a price using HTTP 402. A quote binds the chain, account, token, recipient, amount and item to a payment reference. One SDK call checks for the account's settlement event and the matching token transfer before fulfillment. The reference report API demonstrates settlement checks and delivery retries.
- **Owner.** A browser vault holds the LMS key. The owner reviews the recipient and amount, then approves or declines after password or optional passkey unlock. The contract binds the approval to the exact recipient and amount. A guardian can freeze agent spending with one tap. The app shows payment activity and links to Aevum receipts.

## What you can try

Open the approval app. When sponsorship is enabled, create a vault and a test account in **Try it**. Connect the hosted demo agent, sign the allowance, and run the shopping trip. The basic report is Paid, a payment to an unfamiliar shop is Blocked, and the full report is Queued. Approve the full report, see it delivered, then freeze agent spending. The hosted trip is scripted. **My own agent (MCP)** lets you connect a real agent to the same account. The repository includes a local fork rehearsal for the full workflow and a read-only record of the testnet run.

## Aevum proof

All rows are successful transaction receipts on Aevum testnet, chain 44005, read with `eth_getTransactionReceipt`. The testnet purchase run used QDay's bundler.

| Outcome | Receipt |
|---|---|
| Agent buys the basic report | [Paid](https://explorer-test.qday.info/tx/0xa705473bca8dc42a27233c05f5febe4b4e320ce82e86df17d5b74bb14321c4e9) |
| Unapproved recipient receives no tokens | [Blocked](https://explorer-test.qday.info/tx/0x05df19906e88fa8cfc5eea6454c6517d5d7b73e6c18c3d5135a7a5092babd0ce) |
| Full report waits for owner approval | [Queued](https://explorer-test.qday.info/tx/0x619d7e81db014e29952a9f4dc1c0f225f3bcafd0951e2ef8b16331a202080f5a) |
| LMS approval settles the same quote | [Approved](https://explorer-test.qday.info/tx/0x9e355bcea66baef8f58230840b342c2ae9c1979c9e629d520e6854974dc1dca8) |

The repository lists deployed addresses and includes `pnpm verify:bytecode`. It compares runtime code from Aevum with Foundry artifacts and checks constructor data, immutable values and the derived CREATE2 addresses.

## What is new

A reusable session key handles routine payments, so the signature scheme imposes no payment count limit on an agent. LMS, standardized in RFC 8554 and specified by NIST SP 800-208, handles owner approvals and policy changes. Foundry measured a median of 166,694 gas inside the verifier over 40 fixture signatures. An eligible purchase above either cap can go through human review. Repeated blocked attempts can freeze the session. ERC-1271 only accepts explicit owner-approved hashes, so the session key cannot reach a token's separate authorization path.

## Limits and next steps

The owner signature is the post-quantum part. The agent, guardian and ordinary Aevum account keys use ECDSA. The bundler can delay or refuse operations, tUSD8 can pause or blacklist, and a compromised session key can drain the account's gas deposit. The browser vault implements stateful signing safeguards. SP 800-208 calls for key handling in hardware cryptographic modules. The prototype uses one token and one session key per account.

The intended users are people and small teams that let agents buy data. A proposed team subscription funds shared spending policies, approval notifications and audit exports. The path to mainnet includes external review, key recovery testing and a small pilot. The reusable control libraries, merchant verifier and QDay feedback are in the repository.

## Links

[Live site](https://quantum-brake.vercel.app/) · [Approval app](https://quantum-brake.vercel.app/app/) · [Repository and reproduction](https://github.com/yashj09/quantum-brake) · [Developer feedback](https://github.com/yashj09/quantum-brake/blob/main/FEEDBACK.md)

Demo video: TODO-VIDEO-URL
