# Security

What each key can do, what bounds it if it is stolen, and how the browser vault handles the owner key. The contract is [BrakeAccount](../contracts/src/BrakeAccount.sol); the reasoning behind each rule is in [decisions](decisions.md).

## Threat model

| Component | Authority | If compromised and what bounds it |
|---|---|---|
| Owner vault key | Post-quantum approvals via LMS | Theft of the decrypted key grants owner authority, including changing caps, payees, guardian and owner key. The on-chain leaf bitmap rejects reuse of a consumed signature index. |
| Agent session key | ECDSA | Can spend to allowlisted shops within caps before expiry, fill the queue, trigger auto-freeze and burn the account's EntryPoint gas deposit. It can neither approve queued payments nor authorize ERC-1271 hashes. |
| Guardian key | ECDSA | Can interrupt spending, repeat a bounded freeze and sweep funds only to the fixed safe. It cannot choose the sweep recipient or sign approvals. |
| Bundler | QDay infrastructure | Can delay or refuse inclusion. EntryPoint and the account validate the signed call and its nonce. |
| tUSD8 admin | Token controls | Can pause transfers and blacklist accounts. The account cannot bypass token policy. |
| Aevum accounts | Network ECDSA keys | Compromise can expose ordinary accounts, including the safe if it is an ECDSA address. The account still checks LMS for owner calls. |
| Demo sponsor and hosted agent | Sponsor ECDSA key and server-derived session keys | The sponsor funds demo accounts and is their fixed safe. A compromised demo agent can exercise each configured session key's bounded authority. The browser retains the owner vault key. |

A bundler's validation rejection for a frozen or expired session, or a reused LMS signature, never reaches the chain and has no transaction hash. A mined Blocked payment has a receipt and can cost gas. A compliant merchant waits for actual settlement.

## Key handling

- **Vault.** The browser generates the LMS key in a worker. A random data key encrypts the private key and counter with AES-256-GCM. The password wraps that key using AES-GCM and PBKDF2-SHA-256 with 600,000 iterations. An optional WebAuthn passkey wraps it separately via PRF output and HKDF-SHA-256. These parameters are set in the [vault code](../web/app/vault-crypto.ts) and [passkey code](../web/app/passkey.ts).
- **Auto-lock.** The app drops the unlocked key after five minutes idle or 60 seconds in the background, as configured in the [approval app](../web/app/wallet.ts). Manual lock is also available.
- **One-time signatures.** Under a same-origin Web Lock, the app reads the on-chain bitmap, chooses an unused leaf and writes the next index to IndexedDB before it signs. A released signature consumes its leaf even if it never lands. Use one browser profile and origin per signing key.
- **Rotation and backup.** Each H10 key has 1,024 leaves, shared across all owner actions. Use `setOwnerKey` while the current key can still sign. A backup is read-only in a fresh browser profile because the chain cannot reveal a signature that was released but never mined. The guardian key is excluded from the backup.
- **Standards boundary.** SP 800-208 specifies hardware cryptographic modules for stateful signing keys. The browser vault does not meet that requirement.
- **Guardian.** The browser stores its guardian key unencrypted in IndexedDB for emergency freeze while the vault is locked. Its authority is bounded by the freeze limit and the fixed safe recipient.

## ERC-1271

ERC-1271 is closed by construction. `isValidSignature` accepts only an unexpired hash explicitly approved by the owner. Agent and guardian signatures grant no ERC-1271 authority, so a session key cannot reach a token's separate authorization path such as EIP-3009. tUSD8 checks ERC-1271 by static call, and the account answers from owner hash approvals in storage.
