// SPDX-License-Identifier: GPL-3.0
pragma solidity 0.8.28;

import {PackedUserOperation} from "account-abstraction/interfaces/PackedUserOperation.sol";
import {BrakeAccount} from "../src/BrakeAccount.sol";
import {ExitAgent} from "../src/controls/ExitAgent.sol";
import {ToyOwnerTestBase} from "./ToyOwnerTestBase.sol";

contract PendingQueueTest is ToyOwnerTestBase {
    uint256 constant AMOUNT = 12e6;

    function setUp() public override {
        super.setUp();
        asOwner(addBothShops());
        pay(shopB, AMOUNT, "textbooks");
    }

    function approveCall(uint256 id, address payee, uint256 amount) internal pure returns (bytes memory) {
        return abi.encodeCall(BrakeAccount.approvePending, (id, payee, amount));
    }

    function declineCall(uint256 id) internal pure returns (bytes memory) {
        return abi.encodeCall(BrakeAccount.declinePending, (id));
    }

    function assertStatus(uint256 id, BrakeAccount.PendingStatus status) internal view {
        assertEq(uint8(account.pendingOf(id).status), uint8(status));
    }

    function test_aQueuedPaymentIsStoredAsAnOpenEntry() public view {
        BrakeAccount.Pending memory pending = account.pendingOf(1);
        assertEq(pending.payee, shopB);
        assertEq(pending.amount, AMOUNT);
        assertEq(pending.ref, bytes32("textbooks"));
        assertEq(pending.createdAt, T0);
        assertStatus(1, BrakeAccount.PendingStatus.Open);
        assertEq(account.openPendingCount(), 1);
        assertStatus(2, BrakeAccount.PendingStatus.None);
    }

    function test_theOwnerApprovesAQueuedPaymentAndItIsPaid() public {
        PackedUserOperation memory op = ownerOp(approveCall(1, shopB, AMOUNT));

        vm.expectEmit(address(account));
        emit BrakeAccount.PendingApproved(1);
        vm.expectEmit(address(account));
        emit BrakeAccount.PaymentPaid("textbooks", shopB, AMOUNT, true);
        handle(op);

        assertEq(token.balanceOf(shopB), AMOUNT);
        assertStatus(1, BrakeAccount.PendingStatus.Approved);
        assertEq(account.openPendingCount(), 0);
        assertReceipt("textbooks", BrakeAccount.Outcome.Queued, 1);
    }

    function test_anApprovedPaymentDoesNotUseTheAgentsDailyLimit() public {
        asOwner(approveCall(1, shopB, AMOUNT));
        assertEq(account.spentToday(), 0);
        assertEq(account.availableToday(), 20e6);

        for (uint256 i = 0; i < 4; i++) {
            pay(shopA, 5e6, bytes32(i));
        }
        assertEq(token.balanceOf(shopA), 20e6);
    }

    function test_approvalMustRepeatTheStoredPayeeAndAmount() public {
        bytes[3] memory wrong =
            [approveCall(1, shopA, AMOUNT), approveCall(1, shopB, AMOUNT - 1), approveCall(1, shopB, AMOUNT + 1)];
        for (uint256 i = 0; i < wrong.length; i++) {
            PackedUserOperation memory op = ownerOp(wrong[i]);
            expectExecutionRevert(op, abi.encodeWithSelector(BrakeAccount.PendingMismatch.selector, 1));
            handle(op);
        }

        assertEq(token.balanceOf(shopA) + token.balanceOf(shopB), 0);
        assertStatus(1, BrakeAccount.PendingStatus.Open);
    }

    function test_aPaymentCannotBeApprovedTwice() public {
        asOwner(approveCall(1, shopB, AMOUNT));

        PackedUserOperation memory op = ownerOp(approveCall(1, shopB, AMOUNT));
        expectExecutionRevert(op, abi.encodeWithSelector(BrakeAccount.PendingNotOpen.selector, 1));
        handle(op);
        assertEq(token.balanceOf(shopB), AMOUNT);
    }

    function test_anIdThatWasNeverQueuedCannotBeApprovedOrDeclined() public {
        PackedUserOperation memory op = ownerOp(approveCall(2, address(0), 0));
        expectExecutionRevert(op, abi.encodeWithSelector(BrakeAccount.PendingNotOpen.selector, 2));
        handle(op);

        op = ownerOp(declineCall(0));
        expectExecutionRevert(op, abi.encodeWithSelector(BrakeAccount.PendingNotOpen.selector, 0));
        handle(op);
    }

    function test_aPaymentCanBeApprovedUntilItIsSevenDaysOld() public {
        vm.warp(T0 + 7 days - 1);
        asOwner(approveCall(1, shopB, AMOUNT));
        assertEq(token.balanceOf(shopB), AMOUNT);
    }

    function test_aSevenDayOldPaymentCanOnlyBeDeclined() public {
        vm.warp(T0 + 7 days);
        PackedUserOperation memory op = ownerOp(approveCall(1, shopB, AMOUNT));
        expectExecutionRevert(op, abi.encodeWithSelector(BrakeAccount.PendingExpired.selector, 1));
        handle(op);
        assertEq(token.balanceOf(shopB), 0);
        assertEq(account.openPendingCount(), 1, "an expired entry holds its queue slot until it is declined");

        asOwner(declineCall(1));
        assertStatus(1, BrakeAccount.PendingStatus.Declined);
        assertEq(account.openPendingCount(), 0);
    }

    function test_aDeclinedPaymentIsNeverPaid() public {
        PackedUserOperation memory op = ownerOp(declineCall(1));
        vm.expectEmit(address(account));
        emit BrakeAccount.PendingDeclined(1);
        handle(op);
        assertStatus(1, BrakeAccount.PendingStatus.Declined);
        assertEq(account.openPendingCount(), 0);

        op = ownerOp(approveCall(1, shopB, AMOUNT));
        expectExecutionRevert(op, abi.encodeWithSelector(BrakeAccount.PendingNotOpen.selector, 1));
        handle(op);
        op = ownerOp(declineCall(1));
        expectExecutionRevert(op, abi.encodeWithSelector(BrakeAccount.PendingNotOpen.selector, 1));
        handle(op);
        assertEq(token.balanceOf(shopB), 0);
    }

    function test_aFullQueueBlocksTheNextPaymentUntilTheOwnerClearsASlot() public {
        for (uint256 id = 2; id <= 10; id++) {
            pay(shopB, AMOUNT, bytes32(id));
        }
        assertEq(account.openPendingCount(), 10);

        PackedUserOperation memory op = payOp(shopB, AMOUNT, "eleventh");
        vm.expectEmit(address(account));
        emit BrakeAccount.PaymentBlocked("eleventh", shopB, AMOUNT, BrakeAccount.BlockReason.QueueFull);
        handle(op);
        assertReceipt("eleventh", BrakeAccount.Outcome.Blocked, 0);
        assertEq(account.openPendingCount(), 10);

        asOwner(declineCall(4));
        op = payOp(shopB, AMOUNT, "after a slot opened");
        vm.expectEmit(address(account));
        emit BrakeAccount.PaymentQueued(
            "after a slot opened", 11, shopB, AMOUNT, BrakeAccount.QueueReason.OverPerPayment
        );
        handle(op);
    }

    function test_theOwnerCanApproveWhileTheAgentIsFrozen() public {
        BrakeAccount.Allowance memory a = defaultAllowance();
        a.maxBlockedPerDay = 0;
        setAllowance(a);
        pay(makeAddr("stranger"), 1e6, "trip");
        assertEq(account.guardian().frozenUntil, T0 + 24 hours);

        asOwner(approveCall(1, shopB, AMOUNT));
        assertEq(token.balanceOf(shopB), AMOUNT);
    }

    function test_approvalPaysTheStoredPayeeEvenAfterTheShopWasRemoved() public {
        address[] memory remove = new address[](1);
        remove[0] = shopB;
        asOwner(setAllowanceCall(defaultAllowance(), new address[](0), remove));

        asOwner(approveCall(1, shopB, AMOUNT));
        assertEq(token.balanceOf(shopB), AMOUNT, "the owner signed this payee and amount");
    }

    function test_aFailedTransferLeavesTheEntryOpen() public {
        mockToken.setPaused(true);
        PackedUserOperation memory op = ownerOp(approveCall(1, shopB, AMOUNT));
        expectExecutionRevert(
            op, abi.encodeWithSelector(ExitAgent.TransferFailed.selector, address(token), shopB, AMOUNT)
        );
        handle(op);
        assertStatus(1, BrakeAccount.PendingStatus.Open);

        mockToken.setPaused(false);
        asOwner(approveCall(1, shopB, AMOUNT));
        assertEq(token.balanceOf(shopB), AMOUNT);
    }

    function test_onlyTheEntryPointCanApproveOrDecline() public {
        vm.expectRevert(BrakeAccount.NotEntryPoint.selector);
        account.approvePending(1, shopB, AMOUNT);
        vm.expectRevert(BrakeAccount.NotEntryPoint.selector);
        account.declinePending(1);
    }
}
