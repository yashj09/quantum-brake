// SPDX-License-Identifier: GPL-3.0
pragma solidity 0.8.28;

import {console} from "forge-std/Test.sol";
import {Vm} from "forge-std/Vm.sol";
import {IEntryPoint} from "account-abstraction/interfaces/IEntryPoint.sol";
import {PackedUserOperation} from "account-abstraction/interfaces/PackedUserOperation.sol";
import {BrakeAccount} from "../src/BrakeAccount.sol";
import {LmsVerifier} from "../src/LmsVerifier.sol";
import {BrakeAccountTestBase} from "../test/BrakeAccountTestBase.sol";

/// The owner lane end to end: genuine LMS signatures from packages/lms over the userOpHash that the real EntryPoint
/// computes, checked on-chain by LmsVerifier inside handleOps.
contract OwnerLaneLmsTest is BrakeAccountTestBase {
    LmsVerifier verifier;
    bytes ownerPublicKey;

    function setUp() public {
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

    function signedOp(bytes memory callData, uint64 sequence, uint256 q)
        internal
        returns (PackedUserOperation memory op)
    {
        op = unsignedOp(callData, ownerNonce(sequence));
        op.signature = ownerSignature(ownerPublicKey, lmsSign(q, entryPoint.getUserOpHash(op)));
    }

    function test_anLmsSignedSetAllowanceRunsThroughHandleOps() public {
        PackedUserOperation memory op = signedOp(addBothShops(), 0, 0);

        vm.expectEmit(address(account));
        emit BrakeAccount.OwnerKeyUsed(0, 0, 1023);
        vm.expectEmit(address(account));
        emit BrakeAccount.AllowanceSet(defaultAllowance());
        handle(op);

        assertEq(account.allowance().dailyCap, 20e6);
        assertTrue(account.isShop(shopA));
        assertTrue(account.isShop(shopB));
        assertTrue(account.isLeafUsed(0));
    }

    function test_replayingAnLmsLeafIsRejectedWithLeafUsed() public {
        PackedUserOperation memory op = signedOp(addBothShops(), 0, 0);
        handle(op);

        expectLeafUsed(0);
        handle(op);

        PackedUserOperation memory sameLeafNewOp = signedOp(addBothShops(), 1, 0);
        expectLeafUsed(0);
        handle(sameLeafNewOp);

        handle(signedOp(addBothShops(), 1, 1));
        assertTrue(account.isLeafUsed(1));
    }

    function test_aTamperedLmsSignatureFailsValidation() public {
        PackedUserOperation memory op = signedOp(addBothShops(), 0, 0);
        op.signature[op.signature.length - 1] ^= 0x80;

        expectFailedOp("AA24 signature error");
        handle(op);
        assertFalse(account.isLeafUsed(0));
    }

    /// `isolate = true` runs each top-level call below as its own transaction, with cold state as in a bundler's
    /// transaction, and its frame gas then includes the 21,000 base and the calldata.
    function test_ownerUserOpGas() public {
        PackedUserOperation memory op = unsignedOp(addBothShops(), ownerNonce(0));
        bytes32 userOpHash = entryPoint.getUserOpHash(op);
        bytes memory lmsSignature = lmsSign(0, userOpHash);
        op.signature = ownerSignature(ownerPublicKey, lmsSignature);
        PackedUserOperation[] memory ops = new PackedUserOperation[](1);
        ops[0] = op;
        uint256 beforeOp = vm.snapshotState();

        vm.recordLogs();
        entryPoint.handleOps(ops, bundler);
        Vm.Gas memory transaction = vm.lastFrameGas();
        (bool success, uint256 actualGasUsed) = userOperationResult(vm.getRecordedLogs());
        assertTrue(success);
        uint256 handleOpsCalldata = calldataGas(abi.encodeCall(IEntryPoint.handleOps, (ops, bundler)));
        uint256 transactionExecution = transaction.gasTotalUsed - 21_000 - handleOpsCalldata;
        vm.revertToState(beforeOp);

        vm.prank(address(entryPoint));
        account.validateUserOp(op, userOpHash, 0);
        uint256 validation =
            executionGas(vm.lastFrameGas(), abi.encodeCall(account.validateUserOp, (op, userOpHash, 0)));
        vm.revertToState(beforeOp);

        vm.prank(address(entryPoint));
        (bool executed,) = address(account).call(op.callData);
        assertTrue(executed);
        uint256 execution = executionGas(vm.lastFrameGas(), op.callData);

        (bool valid,) = verifier.verify(ownerPublicKey, abi.encodePacked(userOpHash), lmsSignature);
        assertTrue(valid);
        uint256 verify = vm.lastFrameGas().gasTotalUsed;

        console.log("transaction gas before refunds", transaction.gasTotalUsed);
        console.log("  refund counter", uint256(int256(transaction.gasRefunded)));
        console.log("  calldata", handleOpsCalldata);
        console.log("  execution", transactionExecution);
        console.log("    validateUserOp", validation);
        console.log("      LmsVerifier.verify", verify);
        console.log("    setAllowance", execution);
        console.log("    EntryPoint, the rest", transactionExecution - validation - execution);
        console.log("UserOperationEvent actualGasUsed", actualGasUsed);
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
