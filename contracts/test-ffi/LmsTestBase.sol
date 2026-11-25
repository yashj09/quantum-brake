// SPDX-License-Identifier: GPL-3.0
pragma solidity 0.8.28;

import {Vm} from "forge-std/Vm.sol";
import {IEntryPoint} from "account-abstraction/interfaces/IEntryPoint.sol";
import {PackedUserOperation} from "account-abstraction/interfaces/PackedUserOperation.sol";
import {LmsVerifier} from "../src/LmsVerifier.sol";
import {BrakeAccountTestBase} from "../test/BrakeAccountTestBase.sol";

/// An account whose owner key is the public LMS test key, with signatures made by packages/lms through vm.ffi, and
/// the gas arithmetic the measurement tests share.
abstract contract LmsTestBase is BrakeAccountTestBase {
    LmsVerifier verifier;
    bytes ownerPublicKey;

    function setUp() public virtual {
        ownerPublicKey = testSigner("public-key", "", "");
        assertEq(ownerPublicKey.length, 56);
        verifier = new LmsVerifier();
        deployAccount(verifier, ownerPublicKey);
    }

    function testSigner(string memory command, string memory q, string memory message) internal returns (bytes memory) {
        string[] memory cmd = new string[](5);
        cmd[0] = "node";
        cmd[1] = string.concat(vm.projectRoot(), "/../packages/lms/scripts/test-signer.ts");
        cmd[2] = command;
        cmd[3] = q;
        cmd[4] = message;
        return vm.ffi(cmd);
    }

    function lmsSign(uint256 q, bytes32 userOpHash) internal returns (bytes memory signature) {
        signature = testSigner("sign", vm.toString(q), vm.toString(userOpHash));
        assertEq(signature.length, 2508);
    }

    function lmsOwnerOp(bytes memory callData, uint64 sequence, uint256 q)
        internal
        returns (PackedUserOperation memory op)
    {
        op = unsignedOp(callData, ownerNonce(sequence));
        op.signature = ownerSignature(ownerPublicKey, lmsSign(q, entryPoint.getUserOpHash(op)));
    }

    function executionGas(Vm.Gas memory frame, bytes memory callData) internal pure returns (uint256) {
        return frame.gasTotalUsed - 21_000 - calldataGas(callData);
    }

    function userOperationResult(Vm.Log[] memory logs) internal view returns (bool success, uint256 actualGasUsed) {
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].emitter == address(entryPoint) && logs[i].topics[0] == IEntryPoint.UserOperationEvent.selector)
            {
                (, success,, actualGasUsed) = abi.decode(logs[i].data, (uint256, bool, uint256, uint256));
                return (success, actualGasUsed);
            }
        }
        revert("no UserOperationEvent");
    }

    function calldataGas(bytes memory data) internal pure returns (uint256 total) {
        for (uint256 k = 0; k < data.length; k++) {
            total += data[k] == 0 ? 4 : 16;
        }
    }
}
