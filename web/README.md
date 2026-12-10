# Quantum Brake web and merchant API

## Vercel project settings

| Setting | Value |
| --- | --- |
| Root Directory | `web` |
| Include source files outside of the Root Directory in the Build Step | Enabled, for the SDK and the repository's pnpm workspace and lockfile |
| Framework Preset | Other |
| Node.js version | 24.x |
| Install Command | Automatic workspace installation from the pnpm lockfile |
| Build Command and Output Directory | Managed by the explicit builder in `web/vercel.json`. No dashboard overrides are required. |

From the linked repository root, deploy with `vercel deploy --prod`. The explicit static builder runs the `vercel-build` script and publishes `web/.vercel/output` using Build Output API v3. It copies `dist` into the static output and bundles each API with its workspace and npm dependencies into a standalone Node.js 24 module. The build checks that only Node built-ins remain external. [Vercel workspace settings](https://vercel.com/docs/monorepos/monorepo-faq) · [Build Output API](https://vercel.com/docs/build-output-api)

Run `pnpm --filter @quantum-brake/web vercel-build` from the repository root to generate and check the same output locally. The normal `build` script produces `web/dist` for local development and the browser tests.

| Variable | Secret | Purpose |
| --- | --- | --- |
| `SPONSOR_PRIVATE_KEY` | Yes | Signs account creation, EntryPoint deposits and tUSD8 funding. Holds the demo pot and is each sponsored account's safe. |
| `AGENT_MASTER_SECRET` | Yes | Stable, high-entropy secret for deriving the scripted demo agent's key per account. Use at least 32 random bytes encoded as text. Rotation requires a new allowance on accounts using the scripted agent. |
| `MERCHANT_ADDRESS` | No | Receives report payments. Set it to the sponsor's public address when enabling sponsorship so demo purchases return tUSD8 to the pot. |
| `RPC_URL` | If it includes credentials | Aevum RPC used by reports, sponsorship, the agent and the browser relay. Defaults to `https://rpc-test.qday.info`. |
| `BUNDLER_URL` | If it includes credentials | Aevum bundler used by the agent and browser relay. Defaults to `https://bundler.qday.info`. |
| `SUBMIT_MODE` | No | Defaults to `bundler`. Set `self` to send scripted-agent operations through the relayer. Browser approvals and freeze still use the bundler relay. |
| `RELAYER_PRIVATE_KEY` | Yes | Funded relayer for `SUBMIT_MODE=self`. Required only in that mode. |

The app discovers available demo options through `GET /api/config/`. The sponsor and agent functions have a 60-second configured limit. Each function uses a 49-second RPC deadline and waits up to 35 seconds for one receipt per request. [Vercel function duration](https://vercel.com/docs/functions/configuring-functions/duration)

### Demo sponsorship

A fresh visitor can create a vault key and guardian, open a sponsored account, then choose the scripted demo agent or an MCP agent. The first vault-key approval sets the allowance. Defaults are 0.02 tUSD8 per payment, 0.20 tUSD8 daily, and seven days. The demo shop is configured by the merchant address.

`POST /api/sponsor/` takes `{ ownerKeyHash, guardian }` and derives the account from the factory with a fixed salt and seven-day guardian freeze bound. The pot needs at least 0.06 tUSD8 and 0.02 tQDAY before new funding. Each account receives exactly 0.06 tUSD8 and a 0.003 tQDAY EntryPoint deposit, plus the sponsor pays normal transaction fees for creation, deposit, and transfer. [Measured UserOp gas](../docs/gas.md) totals about 1.82 million gas across three payments, approval, freeze and the estimated worst-case allowance. At a 1 gwei tip that is about 0.00182 tQDAY before margin for token checks and the next operation's prefund.

Each request broadcasts at most one transaction. A request returns HTTP 202 with `{ account, status: 'pending', step, transactions, retryAfterMs }` when a step is still confirming or another step remains. The browser shows the current step and confirmed transaction links, then polls after two seconds with a 165-second setup budget. **Try again** resumes setup with the same vault key and guardian. Successful setup returns HTTP 200 with `status: 'ready'`.

The sponsor reads creation, deposit and transfer proofs from the most recent 1,000 blocks before writing and waits for a mined step's proof before advancing. Older accounts reopen with their existing balances. Each instance serializes its writes and checks pending and snapshot nonces before broadcasting. The per-IP and global rate limits count new accounts and exempt confirmation polls. Each instance accepts up to 24 accounts for sponsorship.

Sponsor and self-relay EOA transactions set a 1 gwei priority fee and a maximum fee of twice the base fee plus the priority fee. Aevum testnet rehearsals saw roughly 10–25 seconds between submission and inclusion even with a nominal block time near one second. The December 10 deposit took about 16 seconds from submission with the prior 19,993 wei tip. [Aevum inclusion evidence](../FEEDBACK.md#11-transaction-inclusion-time)

### Hosted agent

`GET /api/agent/?account=<BrakeAccount>` returns the scripted agent's public address, merchant and report prices in token base units. `POST /api/agent/` takes `{ account, step }` with `step` equal to `basic`, `stranger` or `full`. The account must authorize the scripted agent on-chain. The client runs the steps in order with a 165-second budget per step.

A slow step returns HTTP 202 with the deterministic payment ref, its UserOperation hash and the polling delay. The browser displays **Waiting for the network…** and sends back the UserOperation hash on subsequent polls. Self-relay polls also send back the transaction hash. The server checks `receiptOf(ref)` before the submission receipt. Recorded outcomes replay by ref, and confirmation polls are exempt from the limit on new submissions.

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

Allowance, approval, decline, freeze and unfreeze operations display the UserOperation hash on submission and wait up to 90 seconds for a bundler receipt. After that the app keeps the hash in the tab and checks EntryPoint events as it refreshes the account. The account view refreshes the allowance, pending payments and freeze state directly from Aevum. A timeout never triggers another vault-key signature.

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

To rehearse an existing account, create a vault at `http://127.0.0.1:3000/app/`, open **Key settings** and then **Account setup values**. Pass the displayed public values to the dev fixture:

```sh
RPC_URL=http://127.0.0.1:8545 pnpm --filter @quantum-brake/web dev:account "$OWNER_HASH" "$GUARDIAN_ADDRESS"
```

Open the app with the returned address and pending ID. The fixture requires a loopback Anvil RPC on chain 44005. It uses impersonation to seed an allowance without access to the browser's vault, then uses a real agent UserOperation to queue the first payment. The local relay exposes a bundler-shaped endpoint which submits signed browser UserOperations to EntryPoint on that fork. Explorer links use the Aevum explorer, so transactions mined only by the fork are visible through the local RPC.

The browser rehearsal starts and stops its own Anvil instance and local relay. The onboarding fork mines on a 12-second interval after the fixture is funded. It needs network access to read Aevum fork state and a Playwright Chromium installation. Normal builds and unit tests run without an RPC, explorer, or browser.

```sh
pnpm --filter @quantum-brake/web exec playwright install chromium
pnpm --filter @quantum-brake/web test:e2e
```

The test writes screenshots to Playwright's results directory by default. Set `SCREENSHOT_DIR=../docs/media` to regenerate the repository screenshots, or add `--grep "phone onboarding"` to regenerate only the onboarding captures. Use `FORK_URL` or `FORK_BLOCK` to choose the fork source or pin a block in the browser rehearsal.

### Live rehearsal

From `web`, run the judge path against a deployment only when you intend to spend testnet gas and tUSD8 from the demo sponsor.

```sh
LIVE_ORIGIN=https://quantum-brake.vercel.app pnpm exec playwright test --config e2e/playwright.config.ts live-judge
```
