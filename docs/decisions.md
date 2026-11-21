# Decisions

One row per decision, newest last. Dates are IST.

| Date | Decision | Why |
|---|---|---|
| 2026-11-17 | Compile everything with `evm_version = "shanghai"` and gate CI on banned opcodes | Aevum's node rejects TSTORE, TLOAD, MCOPY and BLOBBASEFEE as invalid opcodes. Solc 0.8.25+ targets Cancun by default and can emit MCOPY. |
| 2026-11-17 | Own minimal ERC-4337 v0.7 account on eth-infinitism `BaseAccount`, not Kernel | Kernel's 1271 wrapping and policy encoding cost about 6–8 h, and Kernel session keys can bypass caps through EIP-3009 plus 1271. |
| 2026-11-17 | Three signature lanes (agent, guardian, owner), each bound to a fixed selector set | The lane binding is the whole authorization model, so it can be tested exhaustively with a selector-coverage test. |
| 2026-11-17 | The guardian may freeze and may sweep, and a sweep only ever goes to the immutable safe address | One-tap emergency exit with no Face ID prompt. A stolen guardian key can move money only to the owner's own safe. |
| 2026-11-17 | Blocked agent payments emit `PaymentBlocked` and consume the ref instead of reverting | A revert leaves no account event, and an unused ref lets a retry repeat the attempt. |
| 2026-11-17 | Pip runs on `claude-sonnet-5-5`, with a labelled scripted fallback | The contract is the only payment gate, so the model choice affects UX, not safety. |
| 2026-11-17 | Repository is private during the build and becomes public before submission | The submission requires a public repo; the history must stay free of secrets either way (gitleaks pre-commit and CI). |
| 2026-11-18 | The activity feed loads history from the explorer API and polls the RPC only for new blocks | Aevum's RPC caps `eth_getLogs` at 1,000 blocks per query ("block range too large, max range: 1000", probed 2026-11-18), about 17 minutes of chain. The Blockscout API `/api/v2/addresses/{address}/logs` pages 50 logs at a time with a cursor. |
| 2026-11-18 | LMS randomizer `C` is derived from the seed and q, not drawn at random | Re-signing after a crash gives identical bytes, and fixtures are reproducible. Safe because a leaf never signs two different messages. |
| 2026-11-19 | Build contracts without the CBOR metadata tail (`bytecode_hash = "none"`, `cbor_metadata = false`) | `scripts/check-shanghai.sh` disassembles the whole deployed bytecode, and the metadata hash bytes decoded as TLOAD and BLOBBASEFEE in 3 of the first 15 artifacts. Every edit changes the hash, so the gate would fail at random. |
| 2026-11-20 | The callData selector picks the lane, and the signature's first byte and the EntryPoint nonce key must both equal it | `BrakeAccount.laneOf` is the one table that maps selectors to lanes. Each lane gets its own nonce sequence, so a pending owner approval never blocks an agent payment. |
| 2026-11-20 | The Foundry end-to-end tests get real LMS signatures through `vm.ffi`, not from a fixture | The `userOpHash` covers the account address, which is a CREATE2 address over the account's bytecode. A fixture would go stale on every contract edit. `ffi` is on only in the `ffi` profile, whose `test-ffi` directory holds only those tests. |
| 2026-11-20 | The owner lane accepts only a leaf index below 1,024 | That is the size of the per-epoch bitmap and of one LMS H10 key. A stateless verifier such as the ML-DSA-65 adapter returns `type(uint256).max` and fails validation, so supporting it later needs its own branch. |
| 2026-11-22 | `BrakeAccount`, `BrakeAccountFactory` and their tests are GPL-3.0; everything else stays MIT | They inherit eth-infinitism `BaseAccount` (GPL-3.0). Rewriting the account interface to stay MIT costs about an hour for no product gain; the reusable parts (LMS verifier, TS packages) stay MIT. |
