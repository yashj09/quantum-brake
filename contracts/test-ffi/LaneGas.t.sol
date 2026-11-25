// SPDX-License-Identifier: GPL-3.0
pragma solidity 0.8.28;

import {console} from "forge-std/Test.sol";
import {Vm} from "forge-std/Vm.sol";
import {IEntryPoint} from "account-abstraction/interfaces/IEntryPoint.sol";
import {PackedUserOperation} from "account-abstraction/interfaces/PackedUserOperation.sol";
import {BrakeAccount} from "../src/BrakeAccount.sol";
import {LmsTestBase} from "./LmsTestBase.sol";

/// Gas of one UserOp per lane through handleOps, for docs/gas.md. The owner signs with a genuine LMS signature.
contract LaneGasTest is LmsTestBase {
    function setUp() public override {
        super.setUp();
        vm.warp(1_700_000_000);
        mockToken.mint(address(account), 1_000e6);
        handle(lmsOwnerOp(addBothShops(), 0, 0));
    }

    /// Measures `op` as its own transaction, then its validation and its execution alone, each from the same
    /// state, and leaves that state unchanged.
    function measure(string memory label, PackedUserOperation memory op) internal {
        bytes32 userOpHash = entryPoint.getUserOpHash(op);
        PackedUserOperation[] memory ops = new PackedUserOperation[](1);
        ops[0] = op;
        uint256 beforeOp = vm.snapshotState();

        vm.recordLogs();
        entryPoint.handleOps(ops, bundler);
        Vm.Gas memory transaction = vm.lastFrameGas();
        (bool success, uint256 actualGasUsed) = userOperationResult(vm.getRecordedLogs());
        assertTrue(success, label);
        uint256 handleOpsCalldata = calldataGas(abi.encodeCall(IEntryPoint.handleOps, (ops, bundler)));
        vm.revertToState(beforeOp);

        vm.prank(address(entryPoint));
        account.validateUserOp(op, userOpHash, 0);
        uint256 validation =
            executionGas(vm.lastFrameGas(), abi.encodeCall(account.validateUserOp, (op, userOpHash, 0)));
        vm.revertToState(beforeOp);

        vm.prank(address(entryPoint));
        (bool executed,) = address(account).call(op.callData);
        assertTrue(executed, label);
        uint256 execution = executionGas(vm.lastFrameGas(), op.callData);
        vm.revertToState(beforeOp);

        console.log(label);
        console.log("  transaction gas before refunds", transaction.gasTotalUsed);
        console.log("  refund counter", uint256(int256(transaction.gasRefunded)));
        console.log("  calldata", handleOpsCalldata);
        console.log("  validateUserOp", validation);
        console.log("  execution in the account", execution);
        console.log(
            "  EntryPoint, the rest", transaction.gasTotalUsed - 21_000 - handleOpsCalldata - validation - execution
        );
        console.log("  UserOperationEvent actualGasUsed", actualGasUsed);
    }

    function test_laneUserOpGas() public {
        PackedUserOperation memory op = agentOp(payCall(shopA, 3e6, "coffee"));
        measure("agent pay, Paid: first payment", op);
        handle(op);
        assertEq(token.balanceOf(shopA), 3e6);

        measure("agent pay, Paid: same shop, same hour", agentOp(payCall(shopA, 1e6, "second coffee")));

        op = agentOp(payCall(shopB, 12e6, "textbooks"));
        measure("agent pay, Queued: over the per-payment cap", op);
        handle(op);
        assertEq(account.openPendingCount(), 1);

        op = agentOp(payCall(makeAddr("stranger"), 1e6, "hijacked"));
        measure("agent pay, Blocked: not a shop", op);
        handle(op);
        (BrakeAccount.Outcome outcome,) = account.receiptOf("hijacked");
        assertEq(uint8(outcome), uint8(BrakeAccount.Outcome.Blocked));

        measure("guardian freeze(1 days)", guardianOp(abi.encodeCall(BrakeAccount.freeze, (1 days))));

        bytes memory approve = abi.encodeCall(BrakeAccount.approvePending, (1, shopB, 12e6));
        measure("owner approvePending", lmsOwnerOp(approve, 1, 1));
    }
}
