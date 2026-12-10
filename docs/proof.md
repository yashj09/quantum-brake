# Proof on Aevum testnet

Every transaction below returned a successful receipt from Aevum testnet. The [on-chain proof page](https://quantum-brake.vercel.app/proof/) shows the finished demo account's run with the same kind of evidence.

## Contracts and accounts

| Aevum testnet | Value |
|---|---|
| Chain ID from `eth_chainId` | 44005 |
| LMS verifier | [`0x27B2c4AE0F39D336dCC28a7c3B23b7446B1cc0cd`](https://explorer-test.qday.info/address/0x27B2c4AE0F39D336dCC28a7c3B23b7446B1cc0cd) |
| Account factory | [`0x40F14b002fDA1A1b41D5b035e0e42E58408c2E13`](https://explorer-test.qday.info/address/0x40F14b002fDA1A1b41D5b035e0e42E58408c2E13) |
| EntryPoint v0.7 | [`0x0000000071727De22E5E9d8BAf0edAc6f37da032`](https://explorer-test.qday.info/address/0x0000000071727De22E5E9d8BAf0edAc6f37da032) |
| tUSD8 | [`0x456569838f1d43009A91ebA4263147Afd7233483`](https://explorer-test.qday.info/address/0x456569838f1d43009A91ebA4263147Afd7233483) |
| Recorded demo account | [`0xA2c6852A3a8FAd8668Fea52E7ff9EC25f13a347f`](https://explorer-test.qday.info/address/0xA2c6852A3a8FAd8668Fea52E7ff9EC25f13a347f) |
| Finished demo account | [`0x8AFDd0CCFDC4bC4a19500e316Aad3c1d065CC087`](https://explorer-test.qday.info/address/0x8AFDd0CCFDC4bC4a19500e316Aad3c1d065CC087) |

## Newest live run

December 10, 20:53:34–20:54:55 UTC, 81 s on-chain, QDay bundler, onboarding defaults. Account [`0x0F2CE61A4d7f518B6D84026A25401b5A544Ac22C`](https://explorer-test.qday.info/address/0x0F2CE61A4d7f518B6D84026A25401b5A544Ac22C), run through the approval app with the default 0.02 tUSD8 per-payment cap and 0.20 tUSD8 daily cap.

| Outcome | On-chain evidence |
|---|---|
| Created | [Account created by the factory](https://explorer-test.qday.info/tx/0xac4a64edabba2bf73d5d145db3a1fbc2fbe8789683914881478ae90e7b6e4bae) |
| Allowance 0.02 / 0.20 | [LMS owner approval set the caps and the shop](https://explorer-test.qday.info/tx/0x9548b6822d2dce663aa43dd18b208efbe7554262f9313508e77bca6934e6085a) |
| Paid 0.01 | [Basic report settled within the cap](https://explorer-test.qday.info/tx/0x678e8a15a01a9fcb0aea2e3bfc0cb6b7ffd4625029eaed82d8f5735146027c39) |
| Blocked | [0.01 tUSD8 to an unapproved recipient, no tUSD8 transfer](https://explorer-test.qday.info/tx/0x788ad18f073613f387dd426e7c14ae834a432bf6bca6356ec93269cf182f90da) |
| Queued 0.05 | [Full report over the per-payment cap, pending owner approval](https://explorer-test.qday.info/tx/0x3d660c849645a4fa289cab77253476021c27e7fb56756eb66ef0c480486de33b) |
| Approved (LMS) | [LMS owner approval settled the queued full report](https://explorer-test.qday.info/tx/0x32e8fc10cbd5cf1cc60e455e0fc4ccf5d030fab56cc269f8facfef41089b6939) |
| Guardian freeze | [Guardian key froze agent payments](https://explorer-test.qday.info/tx/0xed33f3859be5fc1ff70214a01ae34ef71eef317c4430336dac0a9ae443e689f3) |

## Recorded purchase run

The [purchase record](../deployments/purchase-44005.json) and [Spike B runbook](runbook.md#live-spike-b-result) record submission through QDay's bundler. The purchase amounts come from the account's event logs. This run used the reference merchant's regular tiers at 0.05 and 0.50 tUSD8.

| Outcome | On-chain evidence |
|---|---|
| Paid | [Basic report settled for 0.05 tUSD8](https://explorer-test.qday.info/tx/0xa705473bca8dc42a27233c05f5febe4b4e320ce82e86df17d5b74bb14321c4e9) |
| Blocked | [Unapproved recipient, no tUSD8 transfer](https://explorer-test.qday.info/tx/0x05df19906e88fa8cfc5eea6454c6517d5d7b73e6c18c3d5135a7a5092babd0ce) |
| Queued | [Full report at 0.50 tUSD8, pending owner approval](https://explorer-test.qday.info/tx/0x619d7e81db014e29952a9f4dc1c0f225f3bcafd0951e2ef8b16331a202080f5a) |
| Approved | [LMS owner approval settled the queued full report](https://explorer-test.qday.info/tx/0x9e355bcea66baef8f58230840b342c2ae9c1979c9e629d520e6854974dc1dca8) |
| Spike B | [LMS owner approval set the allowance](https://explorer-test.qday.info/tx/0x0aa6d5f63faab78625e090fca31cca23de866a23b8626daab62c276aec26afce) |

## Verified source

QDay's Blockscout explorer lists Solidity compiler versions as of December 2026. The explorer reports verified source (a partial match, because the build omits CBOR metadata; see the bytecode check) for [LmsVerifier](https://explorer-test.qday.info/address/0x27B2c4AE0F39D336dCC28a7c3B23b7446B1cc0cd?tab=contract), [BrakeAccountFactory](https://explorer-test.qday.info/address/0x40F14b002fDA1A1b41D5b035e0e42E58408c2E13?tab=contract), and the [BrakeAccount demo instance](https://explorer-test.qday.info/address/0xA2c6852A3a8FAd8668Fea52E7ff9EC25f13a347f?tab=contract).

From the repository root, use the Foundry settings in `contracts/foundry.toml`. Pass the encoded constructor arguments for the BrakeAccount instance because the factory assembled them in the instance's CREATE2 initcode.

```sh
forge verify-contract 0x27B2c4AE0F39D336dCC28a7c3B23b7446B1cc0cd src/LmsVerifier.sol:LmsVerifier \
  --root contracts --verifier blockscout --verifier-url https://explorer-test.qday.info/api/ --chain 44005
forge verify-contract 0x40F14b002fDA1A1b41D5b035e0e42E58408c2E13 src/BrakeAccountFactory.sol:BrakeAccountFactory \
  --root contracts --verifier blockscout --verifier-url https://explorer-test.qday.info/api/ --chain 44005 \
  --constructor-args 0x0000000000000000000000000000000071727de22e5e9d8baf0edac6f37da032000000000000000000000000456569838f1d43009a91eba4263147afd723348300000000000000000000000027b2c4ae0f39d336dcc28a7c3b23b7446b1cc0cd
forge verify-contract 0xA2c6852A3a8FAd8668Fea52E7ff9EC25f13a347f src/BrakeAccount.sol:BrakeAccount \
  --root contracts --verifier blockscout --verifier-url https://explorer-test.qday.info/api/ --chain 44005 \
  --constructor-args 0x0000000000000000000000000000000071727de22e5e9d8baf0edac6f37da032000000000000000000000000456569838f1d43009a91eba4263147afd723348300000000000000000000000033014845047c61ccf1672b7f6766c5cc00999c0900000000000000000000000027b2c4ae0f39d336dcc28a7c3b23b7446b1cc0cd119379b0dad7ee814c5304e81ec364a142ea884efec47fc921e48d7cdc544aa500000000000000000000000033014845047c61ccf1672b7f6766c5cc00999c090000000000000000000000000000000000000000000000000000000000093a80
```

Run `pnpm verify:bytecode` for the independent [bytecode check](../deployments/verification.md). It compares local Foundry output against Aevum runtime bytecode, validates immutable values and checks the constructor data and CREATE2 addresses. See [QDay feedback](../FEEDBACK.md#1-explorer-compiler-list).

| Contract | Runtime bytes from `eth_getCode` | Runtime and constructor |
|---|---:|---|
| LmsVerifier | 1,464 | Match |
| BrakeAccountFactory | 14,872 | Match |
| BrakeAccount | 12,963 | Match |
