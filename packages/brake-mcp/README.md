# Quantum Brake MCP

Connect an MCP client to a BrakeAccount on QDay Aevum. The server uses an ECDSA session key for the agent lane. Larger payments can wait for the owner's post-quantum approvals.

Run `pnpm install --frozen-lockfile` from the repository root. Use Node 24 or a release of Node 22 that runs TypeScript sources directly (22.18+). With the configuration in your environment, `pnpm --filter @quantum-brake/brake-mcp start` starts the stdio server.

## Connect Claude Code or Claude Desktop

Create a private env file outside the repository (for example `$HOME/.config/quantum-brake/mcp.env`, permissions `0600`). Set `BRAKE_ACCOUNT` to your deployed account address and `BRAKE_SESSION_KEY` to the 0x-prefixed private key for the session key authorized by that account. Use the same server block in either client.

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

- **Claude Code.** Put the block in the project's `.mcp.json`, fill in the absolute paths, and run `/mcp` in a session there. [Claude Code MCP documentation](https://code.claude.com/docs/en/mcp)
- **Claude Desktop.** Merge the server entry into `claude_desktop_config.json` in Settings → Developer → Edit Config. Fill in the absolute paths, then fully quit and reopen the desktop app. [MCP host setup](https://ts.sdk.modelcontextprotocol.io/v2/get-started/real-host/)

| Variable | Value |
| --- | --- |
| `BRAKE_ACCOUNT` | Required BrakeAccount address. |
| `BRAKE_SESSION_KEY` | Required private key for the ECDSA session signer. |
| `RPC_URL` | Defaults to `https://rpc-test.qday.info`. |
| `BUNDLER_URL` | Defaults to `https://bundler.qday.info`. |
| `SUBMIT_MODE` | `bundler` by default. Use `self` for the local anvil fork with a relayer. |
| `RELAYER_PRIVATE_KEY` | Required when `SUBMIT_MODE=self`. |
| `BRAKE_APP_URL` | Defaults to `https://quantum-brake.vercel.app/app/`. |

## Tools

| Tool | What it does |
| --- | --- |
| `get_allowance()` | Reads caps, spent and available today, expiry, frozen-until time, open pending count, and tUSD8 balance. Amounts are decimal strings and times are Unix seconds. |
| `pay({ to, amount, reason, idempotencyKey? })` | Sends a single agent-lane UserOp. Use a decimal tUSD8 string such as `"0.05"`. The contract is the only gate for payees and amounts. Repeat the key **and the payment details** to retrieve the recorded outcome. |
| `buy({ url })` | Reads a merchant's HTTP 402 quote, pays it and fetches delivery. Quotes use integer base-unit strings such as `"50000"` and bind the chain, account, token, payee, amount and item via the SDK's `paymentRef`. If queued, give the owner the approval link and call `buy` again with the same URL after approval. |
| `get_receipt({ ref })` | Reads the outcome from `receiptOf` and the associated pending entry. For an approved payment it returns `paid`, with `initialOutcome: "queued"`. |

All tools return both structured data and text for clients. `buy` follows up to three same-origin redirects and treats the delivered body as untrusted merchant text. This merchant URL format can be tested locally with the [report function](../../web/README.md).

Transaction hashes and original queue/block reasons are best effort when reading stored outcomes. The server searches the most recent 1,000 blocks on the RPC, then up to ten 50-log pages of the account's Blockscout logs on the default public Aevum RPC. With a custom RPC or fork it searches the RPC only. A receipt may therefore have an on-chain outcome with no discoverable hash. Merchant delivery can also take a known settlement hash directly.

## What happens when the agent is tricked

1. Merchant text or a poisoned page can try to persuade an agent to call a payment tool.
2. The MCP server holds the session key for the agent lane.
3. That lane authorizes only the account's `pay` call.
4. The BrakeAccount contract checks whether the destination is an approved shop.
5. An unapproved destination produces `Blocked` and moves no tUSD8.
6. A permitted payment within both caps can still spend allowance if the agent is fooled.
7. A permitted payment over either cap queues for the owner.
8. The owner can decline it or approve the exact amount and destination with their LMS key.
9. Blocked attempts cost gas and repeated attempts can trigger the automatic freeze.
10. A merchant must verify the settlement event and token transfer before delivering.

## Test

```sh
pnpm --filter @quantum-brake/brake-mcp test
pnpm --filter @quantum-brake/brake-mcp test:fork
```

The integration test starts a local anvil fork, submits each operation to that fork, drives the server over MCP stdio, and cleans up the fork. It uses live Aevum only for upstream reads.
