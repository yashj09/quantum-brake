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

The build copies the static site into `dist`. Vercel compiles the two TypeScript Node.js functions under `api/` and resolves their workspace dependencies. [Vercel workspace settings](https://vercel.com/docs/monorepos/monorepo-faq) · [Vercel Node.js functions](https://vercel.com/docs/functions/runtimes/node-js)

Set `MERCHANT_ADDRESS` to the shop's public address. The agent's allowance must include this shop. Optional `RPC_URL` and `BUNDLER_URL` override `https://rpc-test.qday.info` and `https://bundler.qday.info`. The report uses the RPC, and the relay uses both. The functions need no private keys.

## Local API

From the repository root, after `pnpm install --frozen-lockfile`:

```sh
MERCHANT_ADDRESS="$SHOP_ADDRESS" pnpm --filter @quantum-brake/web dev:api
```

Set `SHOP_ADDRESS` to a 0x-prefixed address first. The harness binds to `127.0.0.1:3000`. Set `PORT` to use another local port. To check the packaged static output, run `pnpm --filter @quantum-brake/web build`.

### Paid report

Request `/api/report/?account=<BrakeAccount>&tier=basic` for 0.05 tUSD8 or `tier=full` for 0.50 tUSD8. The 402 body contains the deterministic quote, with the amount in token base units. Submit the quote with the agent lane and retry with `&tx=<settlement-hash>`, or with `&ref=<quote-ref>` to locate the paid transaction. The latter resolves approved pending payments through their queue entry. Both routes validate the settlement event and token transfer before returning the report. The report uses the settlement block, so a retry returns the same data.

The ref-only route looks back up to 1,000 blocks, then searches up to ten 50-log Blockscout pages when using the default RPC. Supply the known settlement transaction hash if the payment falls outside that search. The same account and tier yield the same quote and can be purchased once. Merchants can use a different `item` identifier for each new purchase.

### Browser relay

POST one JSON-RPC request with a top-level `target` of `"rpc"` or `"bundler"` to `/api/relay/`. The relay accepts only the methods in its allow-list and a body up to 64 KiB. Browser clients can call the relay on the app's origin to avoid upstream CORS restrictions. Both routes use the project's configured upstream URLs. The upstream still validates every signed UserOperation.
