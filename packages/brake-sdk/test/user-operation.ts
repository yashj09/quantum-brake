import { encodeFunctionData } from 'viem'
import type { UserOperation } from 'viem/account-abstraction'
import { brakeAccountAbi } from '../src/abi.ts'

export const ACCOUNT = '0x00000000000000000000000000000000000B4a4E'

/** A fully populated owner-lane setAllowance UserOp, with every field nonzero so each one moves the hash. */
export const setAllowanceOperation: UserOperation<'0.7'> = {
  sender: ACCOUNT,
  nonce: (3n << 64n) | 7n,
  callData: encodeFunctionData({
    abi: brakeAccountAbi,
    functionName: 'setAllowance',
    args: [
      {
        sessionKey: '0x00000000000000000000000000000000000a9e47',
        validUntil: 1_800_000_000,
        perPaymentCap: 5_000_000n,
        dailyCap: 20_000_000n,
        maxBlockedPerDay: 3,
      },
      ['0x000000000000000000000000000000000000c0ff'],
      [],
    ],
  }),
  callGasLimit: 123_456n,
  verificationGasLimit: 350_000n,
  preVerificationGas: 70_001n,
  maxFeePerGas: 1_320_000_014n,
  maxPriorityFeePerGas: 1_320_000_000n,
  signature: '0x03',
}
