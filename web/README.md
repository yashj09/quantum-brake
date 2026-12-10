# Quantum Brake web and merchant API

## Vercel project settings

| Setting | Value |
| --- | --- |
| Root Directory | `web` |
| Include source files outside of the Root Directory in the Build Step | Enabled, for the SDK and the repository's pnpm workspace and lockfile |
| Framework Preset | Other |
| Node.js version | 24.x |
| Install Command | Automatic workspace installation from the pnpm lockfile |
| Build Command | `pnpm build`, set in `vercel.json` |
| Output Directory | `dist`, set in `vercel.json` |

The build copies the landing page and bundles the approval app and its worker into `dist`. Vercel compiles the TypeScript Node.js functions under `api/` and resolves their workspace dependencies. [Vercel workspace settings](https://vercel.com/docs/monorepos/monorepo-faq) · [Vercel Node.js functions](https://vercel.com/docs/functions/runtimes/node-js)

| Variable | Secret | Purpose |
| --- | --- | --- |
| `SPONSOR_PRIVATE_KEY` | Yes | Signs account creation, EntryPoint deposits and tUSD8 funding. Holds the demo pot and is each sponsored account's safe. |
| `AGENT_MASTER_SECRET` | Yes | Stable, high-entropy secret for deriving the scripted demo agent's key per account. Use at least 32 random bytes encoded as text. Rotation requires a new allowance on accounts using the scripted agent. |
| `MERCHANT_ADDRESS` | No | Receives report payments. Set it to the sponsor's public address when enabling sponsorship so demo purchases return tUSD8 to the pot. |
| `RPC_URL` | If it includes credentials | Aevum RPC used by reports, sponsorship, the agent and the browser relay. Defaults to `https://rpc-test.qday.info`. |
| `BUNDLER_URL` | If it includes credentials | Aevum bundler used by the agent and browser relay. Defaults to `https://bundler.qday.info`. |
| `SUBMIT_MODE` | No | Defaults to `bundler`. Set `self` to send scripted-agent operations through the relayer. Browser approvals and freeze still use the bundler relay. |
| `RELAYER_PRIVATE_KEY` | Yes | Funded relayer for `SUBMIT_MODE=self`. Required only in that mode. |

The app discovers available demo options through `GET /api/config/`. The sponsor and agent functions have a 60-second configured limit. The shopping trip makes three sequential requests, one per step, with a 15-second wait for each operation receipt. [Vercel function duration](https://vercel.com/docs/functions/configuring-functions/duration)

### Demo sponsorship

A fresh visitor can create a vault key and guardian, open a sponsored account, then choose the scripted demo agent or an MCP agent. The first vault-key approval sets the allowance. Defaults are 0.02 tUSD8 per payment, 0.20 tUSD8 daily, and seven days. The demo shop is configured by the merchant address.

`POST /api/sponsor/` takes `{ ownerKeyHash, guardian }` and derives the account from the factory with a fixed salt and seven-day guardian freeze bound. The pot needs at least 0.06 tUSD8 and 0.02 tQDAY before new funding. Each account receives exactly 0.06 tUSD8 and a 0.003 tQDAY EntryPoint deposit, plus the sponsor pays normal transaction fees for creation, deposit, and transfer. [Measured UserOp gas](../docs/gas.md) totals about 1.82 million gas across three payments, approval, freeze and the estimated worst-case allowance. At a 1 gwei tip that is about 0.00182 tQDAY before margin for token checks and the next operation's prefund.

Retries read creation and funding proofs from the most recent 1,000 blocks before writing. Retry interrupted funding within that window. Older accounts reopen with their existing balances. An instance limits requests per IP and across IPs, accepts at most 24 accounts for sponsorship, and serializes its own writes. Concurrent instances can contend for a sponsor nonce. The app offers a retry and the read-only demo.

`GET /api/agent/?account=<BrakeAccount>` returns the scripted agent's public address, merchant, and report prices in token base units. `POST /api/agent/` takes `{ account, step }` with `step` equal to `basic`, `stranger`, or `full`. The account must authorize the scripted agent on-chain. The client runs the steps in order. Each step has a deterministic payment reference, so retries reuse the recorded outcome.

## Local API

From the repository root, after `pnpm install --frozen-lockfile`:

```sh
MERCHANT_ADDRESS="$SHOP_ADDRESS" pnpm --filter @quantum-brake/web dev:api
```

Set `SHOP_ADDRESS` to a 0x-prefixed address first. The harness binds to `127.0.0.1:3000`. Set `PORT` to use another local port. To check the packaged static output, run `pnpm --filter @quantum-brake/web build`.

### Paid report

Request `/api/report/?account=<BrakeAccount>&tier=basic` for 0.05 tUSD8 or `tier=full` for 0.50 tUSD8. The onboarding tiers `demo-basic` and `demo-full` cost 0.01 and 0.05 tUSD8. The 402 body contains the deterministic quote, with the amount in token base units. Submit the quote with the agent lane and retry with `&tx=<settlement-hash>`, or with `&ref=<quote-ref>` to locate the paid transaction. The latter resolves approved pending payments through their queue entry. Both routes validate the settlement event and token transfer before returning the report. The report uses the settlement block, so a retry returns the same data.

The ref-only route looks back up to 1,000 blocks, then searches up to ten 50-log Blockscout pages when using the default RPC. Supply the known settlement transaction hash if the payment falls outside that search. The same account and tier yield the same quote and can be purchased once. Merchants can use a different `item` identifier for each new purchase.

### Browser relay

POST one JSON-RPC request with a top-level `target` of `"rpc"` or `"bundler"` to `/api/relay/`. The relay accepts only the methods in its allow-list and a body up to 64 KiB. Browser clients can call the relay on the app's origin to avoid upstream CORS restrictions. Both routes use the project's configured upstream URLs. The upstream still validates every signed UserOperation.

## Approval app

Open `/app/?account=<address>` to view an account, or add `&pending=<id>` to focus a payment. The app remembers the account address locally. It reads older activity through `GET /api/history/`, a same-origin proxy for the Aevum Blockscout cursor API, and polls recent blocks through `POST /api/relay/` in ranges of up to 1,000 blocks.

The Vault key panel creates an owner key in a Web Worker and shows the public owner hash and guardian address for account setup. The app can approve, decline, and unfreeze only when the account's owner key matches the unlocked vault. The guardian button needs a matching guardian address. The guardian key is kept unencrypted in IndexedDB because its authority is limited to freezing and sweeping to the account's immutable safe address. Downloaded vault backups contain the encrypted owner key and its counter. They do not include the guardian key.

The owner key and counter are encrypted with AES-256-GCM. A random data key encrypts the vault, and the password wraps that data key through a separate AES-GCM record derived with PBKDF2-SHA-256 at 600,000 iterations. Version 1 keeps the wrapping methods separate from the encrypted payload. Optional passkey unlock uses a platform WebAuthn credential for the app hostname and derives a second AES-GCM wrapping key from its PRF output via HKDF-SHA-256. The password remains available for unlock and backup restore. The browser holds the unlocked data key in memory until manual lock, five minutes without interaction, or 60 seconds in the background.

The app coordinates owner signatures across same-origin tabs with Web Locks. It reads the current on-chain bitmap and commits the updated counter to IndexedDB before signing. A signature consumes its approval even if a bundler rejects the operation or the transaction never lands. To prevent reuse of a signature index from an older backup, the browser preserves its most recent write-ahead counter during restores. A backup restored on another browser or after clearing site data is read-only, because the chain cannot account for signatures that never landed. Use one browser profile and one origin for each signing key.

### Local fork rehearsal

Start a local fork in a terminal:

```sh
anvil --host 127.0.0.1 --port 8545 --chain-id 44005 --hardfork shanghai --fork-url https://rpc-test.qday.info
```

From the repository root in another terminal:

```sh
RPC_URL=http://127.0.0.1:8545 pnpm --filter @quantum-brake/web dev:fork
```

To rehearse onboarding, set `FORK_DEMO=1` when starting `dev:fork` and visit `http://localhost:3000/app/`. The fork harness creates temporary funded test signers and a test master secret. All writes, including the browser's bundler-shaped relay, stay on the loopback fork.

To rehearse an existing account, create a vault at `http://127.0.0.1:3000/app/` and open **Account setup values**. Pass the displayed public values to the dev fixture:

```sh
RPC_URL=http://127.0.0.1:8545 pnpm --filter @quantum-brake/web dev:account "$OWNER_HASH" "$GUARDIAN_ADDRESS"
```

Open the app with the returned address and pending ID. The fixture requires a loopback Anvil RPC on chain 44005. It uses impersonation to seed an allowance without access to the browser's vault, then uses a real agent UserOperation to queue the first payment. The local relay exposes a bundler-shaped endpoint which submits signed browser UserOperations to EntryPoint on that fork. Explorer links use the Aevum explorer, so transactions mined only by the fork are visible through the local RPC.

The browser rehearsal starts and stops its own Anvil instance and local relay. It needs network access to read Aevum fork state and a Playwright Chromium installation. Normal builds and unit tests run without an RPC, explorer, or browser.

```sh
pnpm --filter @quantum-brake/web exec playwright install chromium
pnpm --filter @quantum-brake/web test:e2e
```

The test writes screenshots to Playwright's results directory by default. Set `SCREENSHOT_DIR=../docs/media` to regenerate the repository screenshots, or add `--grep "phone onboarding"` to regenerate only the onboarding captures. Use `FORK_URL` or `FORK_BLOCK` to choose the fork source or pin a block in the browser rehearsal.
