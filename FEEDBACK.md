# Developer feedback for QDay Aevum

Quantum Brake used Aevum RPC, Blockscout, tUSD8 and the QDay ERC-4337 bundler. The observations marked **Rechecked** use read-only requests from December 10, 2026. Set `RPC=https://rpc-test.qday.info` for the Cast commands below. No transaction is required for those checks.

## 1. Explorer compiler list

- **Observation.** The November 14 response contained an empty Solidity compiler list. **Rechecked.** The list now includes Solidity 0.8.28, the version used by this project.
- **Reproduce.** Run `curl -fsS https://explorer-test.qday.info/api/v2/smart-contracts/verification/config | jq '.solidity_compiler_versions | length'`.
- **Impact.** The empty picker blocked verification during the build. Blockscout now reports partially verified source for all three deployed contracts (a partial match, because the build omits CBOR metadata). For the factory-created BrakeAccount, provide the ABI-encoded constructor arguments explicitly. The repository documents both [explorer verification](docs/proof.md#verified-source) and the independent [bytecode check](deployments/verification.md).
- **Suggestion.** Add a compiler-list health check and document Standard JSON Input verification for Foundry and CREATE2 deployments.

## 2. Chain registries

- **Observation.** The November 14 checks found chain 44005 absent from Sourcify and chainid.network. **Rechecked.** Sourcify still omits it, while chainid.network now lists it.
- **Reproduce.** Run `curl -fsSL https://sourcify.dev/server/chains | jq '[.[] | select((.chainId | tostring) == "44005")]'` and `curl -fsSL https://chainid.network/chains.json | jq '[.[] | select(.chainId == 44005)]'`.
- **Impact.** Sourcify cannot serve as a verification fallback for this chain.
- **Suggestion.** Register Aevum with Sourcify and include registry links in the network setup guide.

## 3. RPC gas price and bundler tip

- **Observation.** **Rechecked.** `eth_gasPrice` returned 1 gwei. The latest block sampled, 5,336,995, had a base fee of 7 wei. The November 14 bundler quote was about 1 gwei. The December 10 bundler quote was 19,993 wei, so the earlier quote is a snapshot. We did not find the bundler method or fee policy in the starter guide.
- **Reproduce.** Run `cast rpc --rpc-url "$RPC" eth_gasPrice`, `cast rpc --rpc-url "$RPC" eth_getBlockByNumber latest false | jq -r .baseFeePerGas`, and `cast rpc --rpc-url https://bundler.qday.info rundler_maxPriorityFeePerGas`.
- **Impact.** The block base fee alone cannot predict admission or prefunding for a UserOperation. Our [SDK](packages/brake-sdk/src/fees.ts) uses the bundler estimate and applies its own 1 gwei floor.
- **Suggestion.** Document the recommendation method, the admission floor if any, and how to compute direct-transaction versus bundler fees.

## 4. EVM fork support

- **Observation.** **Rechecked.** Aevum returned invalid-opcode errors for Cancun's `TSTORE` and `MCOPY`. Generic EVM compatibility wording leaves the supported fork unclear.
- **Reproduce.** Run the following state-override calls with an unused address. The code exists only for each simulated call.

  ```sh
  probe=0x000000000000000000000000000000000000bEEF
  for opcode in 5d 5e; do
    cast rpc --rpc-url "$RPC" eth_call "{\"to\":\"$probe\"}" latest \
      "{\"$probe\":{\"code\":\"0x600060006000${opcode}00\"}}"
  done
  ```

- **Impact.** A Cancun-targeted compiler or dependency can compile successfully and fail on Aevum. We target Shanghai and use [`scripts/check-shanghai.sh`](scripts/check-shanghai.sh) in CI to scan constructor and runtime code.
- **Suggestion.** Publish the activated EVM fork and a known-good compiler configuration next to the RPC details.

## 5. Log history

- **Observation.** **Rechecked.** `eth_getLogs` reports a 1,000-block range cap.
- **Reproduce.** Run `cast rpc --rpc-url "$RPC" eth_getLogs '{"fromBlock":"0x500000","toBlock":"0x500401"}'`.
- **Impact.** A wallet activity feed needs cursor history or many RPC calls. We use the explorer cursor API for older logs and the RPC for recent blocks. See [decisions](docs/decisions.md).
- **Suggestion.** Publish the range cap, example pagination and the recommended way to recover older history.

## 6. State overrides in gas estimation

- **Observation.** **Rechecked.** A third state-override argument worked in `eth_call`. `eth_estimateGas` returned `too many arguments, want at most 2`.
- **Reproduce.** Use the probe address from item 4 with override code `0x600160005260206000f3`. Send the same three parameters to each method. The first call returns the encoded value 1.
- **Impact.** To measure the verifier without deploying a test contract, we used a `GAS` probe with an `eth_call` override. See [the live gas cross-check](docs/gas.md#cross-check-on-live-aevum).
- **Suggestion.** Document supported method signatures and consider parity with `eth_call` for simulations.

## 7. tUSD8 smart-account signatures

- **Observation.** The November 14 read-only probes found that tUSD8's EIP-3009 path calls ERC-1271 in a static context.
- **Reproduce.** In an `eth_call` for tUSD8's bytes-signature `transferWithAuthorization` overload, override the payer's `isValidSignature` to return the ERC-1271 magic value. Compare with a stub that attempts a storage write before returning the same value. The read-only stub passed verification and the writing stub failed in the recorded probe.
- **Impact.** The check cannot consume a stateful signing leaf. In wallet stacks where a session key can authorize the token's EIP-3009 digest through ERC-1271, that transfer can bypass the account's normal payment cap. Quantum Brake accepts only hashes the owner approved in advance.
- **Suggestion.** Include the static-call requirement and session-key scoping guidance in the token integration guide. See [our ERC-1271 decision](docs/decisions.md).

## 8. Faucet eligibility and tUSD8

- **Observation.** The faucet guide documents a recipient Ethereum mainnet balance gate. The November 13–14 explorer records showed transfers of 1 tUSD8 per claim. The event research recorded a daily claim window per address.
- **Reproduce.** Read the recipient requirements on the faucet page. Inspect the tUSD8 transfer history through Aevum Blockscout and compare the November 13–14 faucet payouts. No claim is needed.
- **Impact.** An Ethereum-mainnet-balance gate blocks clean test accounts. The tUSD8 quota makes multi-account and larger test flows harder to repeat.
- **Suggestion.** Offer a builder allocation or registration-based faucet tier and show both the gas and token quotas on the claim page. [QDay faucet](https://faucet.qday.info/en)

## 9. Starter kit links and missing sections

- **Observation.** The V3 PDF links the Origin explorer for the build and references Sepolia. The contents list **Faucet & Test Funds** and **FAQ**, but the archived PDF lacks those sections.
- **Reproduce.** Open the V3 PDF from the challenge. Follow the explorer link and compare the contents page with the section headings.
- **Impact.** Builders can start on the wrong network or miss the test funds requirements.
- **Suggestion.** Link directly to the Aevum testnet explorer and restore the missing sections in the next revision. [Starter Kit V3](https://drive.google.com/file/d/1YL574BFJTnZ9Z-WzkZMyuQnWNUOgUJ6l/view)

## 10. Upstream pyhsslms parsing note

- **Observation.** The repository records that pyhsslms 2.0.0 accepts public keys with trailing bytes and public keys whose OTS type differs from the signature's. The fixture check covers both mutations for two valid source vectors.
- **Reproduce.** Set up the Python environment from the [LMS test-vector guide](packages/lms/README.md#test-vectors) and run `tools/vectors/.venv/bin/python -I tools/vectors/check_pyhsslms.py`.
- **Impact.** The library can return a different result from a verifier that enforces RFC 8554 key encoding and type matching.
- **Suggestion.** File the two fixtures with the upstream parser and use strict encodings in interoperability tests. [RFC 8554](https://www.rfc-editor.org/rfc/rfc8554)

## 11. Transaction inclusion time

- **Observation.** The December 10 Aevum testnet rehearsals showed roughly 10–25 seconds for EOA transaction inclusion despite a nominal block time of about one second. At 12:26:17 UTC, block 5,350,457 included [`createAccount`](https://explorer-test.qday.info/tx/0x2b9e5bcfc4770117236f6cfdd367f655b01ac330191ef4e5dd760d2f18ce100c). At 12:26:39 UTC, block 5,350,462 included [`depositTo`](https://explorer-test.qday.info/tx/0x7292729ee8c6e2757094a5390c22749cfbeab45c92e84d6dab29e598a623aee1), about 16 seconds after the app sent it. The two mining timestamps were 22 seconds apart. Block 5,350,461 was timestamped 12:26:22 UTC, 17 seconds before the deposit block. Based on the estimated submission time, the deposit landed in the first subsequent block. In the morning rehearsal the equivalent mining timestamps were 06:08:13 and 06:08:23 UTC.
- **Fees.** Both afternoon sponsor transactions were EIP-1559 with a 20,001 wei fee cap and a 19,993 wei priority fee. Effective gas prices were 20,000 and 20,001 wei. Two legacy transactions in the preceding block paid 20,000 wei. A [legacy transaction in the deposit block](https://explorer-test.qday.info/tx/0xf6d95db5a49c388c9e812113402861b228279931970e3476d0d3132a74f59ad2) paid 1.2 gwei. A read-only RPC check returned 1 gwei for `eth_gasPrice`, 19,993 wei for `eth_maxPriorityFeePerGas`, and a 7 wei base fee. Explorer timestamps show mining times. We used the app logs to estimate submission time.
- **Impact.** The old seven-second wait expired while the deposit was pending. Rapid retries exhausted their budget before the transaction mined. The app now polls across requests and sets a 1 gwei EOA tip floor. The size of any inclusion improvement from the fee change is unmeasured.
- **Suggestion.** Publish expected inclusion times, fee guidance for EIP-1559 transactions, and any batching behavior clients should account for.
