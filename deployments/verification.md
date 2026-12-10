# Aevum bytecode verification

| Contract | Aevum address | Runtime bytes | Runtime and constructor |
| --- | --- | ---: | --- |
| LmsVerifier | `0x27B2c4AE0F39D336dCC28a7c3B23b7446B1cc0cd` | 1464 | Match |
| BrakeAccountFactory | `0x40F14b002fDA1A1b41D5b035e0e42E58408c2E13` | 14872 | Match |
| BrakeAccount | `0xA2c6852A3a8FAd8668Fea52E7ff9EC25f13a347f` | 12963 | Match |

Runtime bytes were read from QDay Aevum testnet (chain 44005) and compared with local Foundry artifacts. The check verifies each immutable against its constructor value before masking those byte ranges for the runtime comparison. It also checks the deployment transactions and derives the CREATE2 addresses from local initcode.
