// SPDX-License-Identifier: GPL-3.0
pragma solidity 0.8.28;

import {PackedUserOperation} from "account-abstraction/interfaces/PackedUserOperation.sol";
import {BrakeAccount} from "../src/BrakeAccount.sol";
import {BoundedGuardian} from "../src/controls/BoundedGuardian.sol";
import {ExitAgent} from "../src/controls/ExitAgent.sol";
import {ToyOwnerTestBase} from "./ToyOwnerTestBase.sol";

contract AgentLaneTest is ToyOwnerTestBase {
    address stranger = makeAddr("stranger");

    function setUp() public override {
        super.setUp();
        asOwner(addBothShops());
    }

    function agentOpAt(bytes memory callData, uint256 nonce) internal view returns (PackedUserOperation memory op) {
        op = unsignedOp(callData, nonce);
        op.signature = ecdsaSignature(BrakeAccount.Lane.Agent, SESSION_PRIVATE_KEY, op);
    }

    function handleBundle(PackedUserOperation memory first, PackedUserOperation memory second) internal {
        PackedUserOperation[] memory ops = new PackedUserOperation[](2);
        ops[0] = first;
        ops[1] = second;
        entryPoint.handleOps(ops, bundler);
    }

    function blockOnce(bytes32 ref) internal {
        pay(stranger, 1e6, ref);
    }

    function test_theAgentLaneIsClosedUntilTheOwnerSetsASessionKey() public {
        super.setUp();
        PackedUserOperation memory op = payOp(shopA, 1e6, "r1");
        expectFailedOp("AA24 signature error");
        handle(op);

        op.signature = abi.encodePacked(uint8(BrakeAccount.Lane.Agent), new bytes(65));
        expectFailedOp("AA24 signature error");
        handle(op);
    }

    function test_aSignatureThatRecoversNoSignerDoesNotMatchAZeroSessionKey() public {
        BrakeAccount.Allowance memory a = defaultAllowance();
        a.sessionKey = address(0);
        setAllowance(a);

        PackedUserOperation memory op = unsignedOp(payCall(shopA, 1e6, "r1"), nextNonce(BrakeAccount.Lane.Agent));
        op.signature = abi.encodePacked(uint8(BrakeAccount.Lane.Agent), new bytes(65));
        expectFailedOp("AA24 signature error");
        handle(op);

        op.signature = abi.encodePacked(uint8(BrakeAccount.Lane.Agent));
        expectFailedOp("AA24 signature error");
        handle(op);
    }

    function test_aPaymentWithinTheAllowanceIsPaid() public {
        PackedUserOperation memory op = payOp(shopA, 3e6, "coffee");

        vm.expectEmit(address(account));
        emit BrakeAccount.PaymentPaid("coffee", shopA, 3e6, false);
        handle(op);

        assertEq(token.balanceOf(shopA), 3e6);
        assertEq(token.balanceOf(address(account)), FUNDING - 3e6);
        assertReceipt("coffee", BrakeAccount.Outcome.Paid, 0);
        assertEq(account.spentToday(), 3e6);
        assertEq(account.availableToday(), 17e6);
    }

    function test_aPaymentOfExactlyThePerPaymentCapIsPaid() public {
        pay(shopA, 5e6, "r1");
        assertEq(token.balanceOf(shopA), 5e6);
    }

    function test_aSignatureFromAnotherKeyFailsValidation() public {
        PackedUserOperation memory op = unsignedOp(payCall(shopA, 1e6, "r1"), nextNonce(BrakeAccount.Lane.Agent));
        op.signature = ecdsaSignature(BrakeAccount.Lane.Agent, GUARDIAN_PRIVATE_KEY, op);
        expectFailedOp("AA24 signature error");
        handle(op);
    }

    function test_aSignatureOverAnotherOpFailsValidation() public {
        PackedUserOperation memory op = payOp(shopA, 1e6, "r1");
        op.callData = payCall(shopA, 2e6, "r1");
        expectFailedOp("AA24 signature error");
        handle(op);
    }

    function test_aRawUserOpHashSignatureWithoutTheEip191PrefixFailsValidation() public {
        PackedUserOperation memory op = unsignedOp(payCall(shopA, 1e6, "r1"), nextNonce(BrakeAccount.Lane.Agent));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(SESSION_PRIVATE_KEY, entryPoint.getUserOpHash(op));
        op.signature = abi.encodePacked(uint8(BrakeAccount.Lane.Agent), r, s, v);
        expectFailedOp("AA24 signature error");
        handle(op);
    }

    function testFuzz_anyLanePrefixOtherThanAgentFailsValidation(uint8 prefix) public {
        vm.assume(prefix != uint8(BrakeAccount.Lane.Agent));
        PackedUserOperation memory op = payOp(shopA, 1e6, "r1");
        op.signature[0] = bytes1(prefix);
        expectFailedOp("AA24 signature error");
        handle(op);
    }

    function testFuzz_anyNonceKeyOtherThanTheAgentLaneFailsValidation(uint192 key) public {
        vm.assume(key != uint8(BrakeAccount.Lane.Agent));
        PackedUserOperation memory op = agentOpAt(payCall(shopA, 1e6, "r1"), entryPoint.getNonce(address(account), key));
        expectFailedOp("AA24 signature error");
        handle(op);
    }

    function testFuzz_aMalformedAgentPayloadFailsValidationWithoutReverting(bytes calldata payload) public {
        PackedUserOperation memory op = unsignedOp(payCall(shopA, 1e6, "r1"), nextNonce(BrakeAccount.Lane.Agent));
        op.signature = abi.encodePacked(uint8(BrakeAccount.Lane.Agent), payload);
        expectFailedOp("AA24 signature error");
        handle(op);
    }

    function test_theSessionKeyCannotCallAnOwnerFunction() public {
        bytes[4] memory ownerCalls = [
            addBothShops(),
            abi.encodeCall(BrakeAccount.setOwnerKey, (verifier, keccak256("agent's own key"))),
            abi.encodeCall(BrakeAccount.approvePending, (1, shopA, 6e6)),
            abi.encodeCall(BrakeAccount.declinePending, (1))
        ];
        for (uint256 i = 0; i < ownerCalls.length; i++) {
            PackedUserOperation memory op = agentOp(ownerCalls[i]);
            expectFailedOp("AA24 signature error");
            handle(op);

            op = unsignedOp(ownerCalls[i], nextNonce(BrakeAccount.Lane.Owner));
            op.signature = ecdsaSignature(BrakeAccount.Lane.Owner, SESSION_PRIVATE_KEY, op);
            expectFailedOp("AA24 signature error");
            handle(op);
        }
    }

    function testFuzz_theSessionKeyCanCallNoSelectorButPay(bytes4 selector, bytes calldata args) public {
        vm.assume(selector != BrakeAccount.pay.selector);
        PackedUserOperation memory op = agentOp(abi.encodePacked(selector, args));
        expectFailedOp("AA24 signature error");
        handle(op);
    }

    function test_theOwnerKeyCannotSignAPayment() public {
        PackedUserOperation memory op = ownerOp(payCall(shopA, 1e6, "r1"));
        expectFailedOp("AA24 signature error");
        handle(op);

        op = unsignedOp(payCall(shopA, 1e6, "r1"), nextNonce(BrakeAccount.Lane.Agent));
        bytes memory message = abi.encodePacked(entryPoint.getUserOpHash(op));
        op.signature = abi.encodePacked(
            uint8(BrakeAccount.Lane.Agent),
            uint16(OWNER_KEY.length),
            OWNER_KEY,
            verifier.toySign(OWNER_KEY, message, nextLeaf++)
        );
        expectFailedOp("AA24 signature error");
        handle(op);
    }

    function test_onlyTheEntryPointCanCallPay() public {
        vm.expectRevert(BrakeAccount.NotEntryPoint.selector);
        account.pay(shopA, 1e6, "r1");
        vm.prank(sessionKey);
        vm.expectRevert(BrakeAccount.NotEntryPoint.selector);
        account.pay(shopA, 1e6, "r1");
    }

    function test_validationReturnsTheSessionExpiryAndTheFreezeEnd() public {
        PackedUserOperation memory op = payOp(shopA, 1e6, "r1");
        bytes32 userOpHash = entryPoint.getUserOpHash(op);

        vm.prank(address(entryPoint));
        assertEq(account.validateUserOp(op, userOpHash, 0), uint256(1_800_000_000) << 160);

        BrakeAccount.Allowance memory a = defaultAllowance();
        a.maxBlockedPerDay = 0;
        setAllowance(a);
        blockOnce("trip");
        uint256 frozenUntil = T0 + 24 hours;
        assertEq(account.guardian().frozenUntil, frozenUntil);

        op = payOp(shopA, 1e6, "r1");
        userOpHash = entryPoint.getUserOpHash(op);
        vm.prank(address(entryPoint));
        assertEq(
            account.validateUserOp(op, userOpHash, 0),
            uint256(1_800_000_000) << 160 | frozenUntil << 208,
            "sigFailed 0, validUntil at bit 160, validAfter at bit 208"
        );
    }

    function test_theEntryPointRefusesAnExpiredSession() public {
        vm.warp(1_800_000_000);
        pay(shopA, 1e6, "last second");
        assertEq(token.balanceOf(shopA), 1e6);

        vm.warp(1_800_000_001);
        PackedUserOperation memory op = payOp(shopA, 1e6, "too late");
        expectFailedOp("AA22 expired or not due");
        handle(op);
    }

    function test_anAllowanceWithNoExpiryTimeKeepsTheAgentLaneClosed() public {
        BrakeAccount.Allowance memory a = defaultAllowance();
        a.validUntil = 0;
        setAllowance(a);

        PackedUserOperation memory op = payOp(shopA, 1e6, "r1");
        expectFailedOp("AA24 signature error");
        handle(op);
    }

    function test_aNewSessionKeyReplacesTheOldOne() public {
        uint256 newKey = uint256(keccak256("rotated session key"));
        BrakeAccount.Allowance memory a = defaultAllowance();
        a.sessionKey = vm.addr(newKey);
        setAllowance(a);

        PackedUserOperation memory op = payOp(shopA, 1e6, "old key");
        expectFailedOp("AA24 signature error");
        handle(op);

        op = unsignedOp(payCall(shopA, 1e6, "new key"), nextNonce(BrakeAccount.Lane.Agent));
        op.signature = ecdsaSignature(BrakeAccount.Lane.Agent, newKey, op);
        handle(op);
        assertEq(token.balanceOf(shopA), 1e6);
    }

    function test_aPaymentToAnAddressOffTheShopListIsBlocked() public {
        PackedUserOperation memory op = payOp(stranger, 1e6, "r1");

        vm.expectEmit(address(account));
        emit BrakeAccount.PaymentBlocked("r1", stranger, 1e6, BrakeAccount.BlockReason.NotAllowlisted);
        handle(op);

        assertEq(token.balanceOf(stranger), 0);
        assertEq(token.balanceOf(address(account)), FUNDING);
        assertReceipt("r1", BrakeAccount.Outcome.Blocked, 0);
        assertEq(account.spentToday(), 0);
    }

    function test_aPaymentToARemovedShopIsBlocked() public {
        address[] memory remove = new address[](1);
        remove[0] = shopA;
        asOwner(setAllowanceCall(defaultAllowance(), new address[](0), remove));

        PackedUserOperation memory op = payOp(shopA, 1e6, "r1");
        vm.expectEmit(address(account));
        emit BrakeAccount.PaymentBlocked("r1", shopA, 1e6, BrakeAccount.BlockReason.NotAllowlisted);
        handle(op);
        assertEq(token.balanceOf(shopA), 0);
    }

    function test_aZeroPaymentIsBlocked() public {
        PackedUserOperation memory op = payOp(shopA, 0, "r1");
        vm.expectEmit(address(account));
        emit BrakeAccount.PaymentBlocked("r1", shopA, 0, BrakeAccount.BlockReason.ZeroAmount);
        handle(op);
        assertReceipt("r1", BrakeAccount.Outcome.Blocked, 0);
    }

    function test_anAmountTooLargeToQueueIsBlocked() public {
        uint256 amount = uint256(type(uint96).max) + 1;
        PackedUserOperation memory op = payOp(shopA, amount, "r1");
        vm.expectEmit(address(account));
        emit BrakeAccount.PaymentBlocked("r1", shopA, amount, BrakeAccount.BlockReason.AmountTooLarge);
        handle(op);
        assertEq(account.openPendingCount(), 0);
    }

    function test_aPaymentOverThePerPaymentCapIsQueued() public {
        PackedUserOperation memory op = payOp(shopB, 5e6 + 1, "textbooks");

        vm.expectEmit(address(account));
        emit BrakeAccount.PaymentQueued("textbooks", 1, shopB, 5e6 + 1, BrakeAccount.QueueReason.OverPerPayment);
        handle(op);

        assertEq(token.balanceOf(shopB), 0);
        assertReceipt("textbooks", BrakeAccount.Outcome.Queued, 1);
        assertEq(account.spentToday(), 0, "a queued payment does not use the daily limit");
        assertEq(account.openPendingCount(), 1);
    }

    function test_aPaymentOverTheDailyLimitIsQueued() public {
        for (uint256 i = 0; i < 4; i++) {
            pay(shopA, 5e6, bytes32(i));
        }
        assertEq(account.availableToday(), 0);

        PackedUserOperation memory op = payOp(shopA, 1, "one more");
        vm.expectEmit(address(account));
        emit BrakeAccount.PaymentQueued("one more", 1, shopA, 1, BrakeAccount.QueueReason.OverDailyLimit);
        handle(op);

        assertEq(token.balanceOf(shopA), 20e6);
        assertEq(account.spentToday(), 20e6);
    }

    function test_theDailyLimitFreesUpAsPaymentsLeaveTheWindow() public {
        for (uint256 i = 0; i < 4; i++) {
            pay(shopA, 5e6, bytes32(i));
        }

        vm.warp(T0 + 25 hours);
        assertEq(account.availableToday(), 20e6);
        pay(shopA, 5e6, "next day");
        assertEq(token.balanceOf(shopA), 25e6);
    }

    function test_aLowerDailyCapAppliesToWhatWasAlreadySpent() public {
        pay(shopA, 5e6, "r1");
        pay(shopA, 5e6, "r2");

        BrakeAccount.Allowance memory a = defaultAllowance();
        a.dailyCap = 8e6;
        setAllowance(a);
        assertEq(account.spentToday(), 10e6, "the spend counter survives a new allowance");
        assertEq(account.availableToday(), 0);

        PackedUserOperation memory op = payOp(shopA, 1e6, "r3");
        vm.expectEmit(address(account));
        emit BrakeAccount.PaymentQueued("r3", 1, shopA, 1e6, BrakeAccount.QueueReason.OverDailyLimit);
        handle(op);

        a.dailyCap = 12e6;
        setAllowance(a);
        assertEq(account.availableToday(), 2e6);
        pay(shopA, 2e6, "r4");
        assertEq(token.balanceOf(shopA), 12e6);
    }

    function test_aRefIsUsedOnceWhateverTheOutcome() public {
        pay(shopA, 1e6, "paid");
        pay(stranger, 1e6, "blocked");
        pay(shopA, 6e6, "queued");

        bytes32[3] memory refs = [bytes32("paid"), "blocked", "queued"];
        for (uint256 i = 0; i < refs.length; i++) {
            PackedUserOperation memory op = payOp(shopA, 1e6, refs[i]);
            expectExecutionRevert(op, abi.encodeWithSelector(BrakeAccount.RefUsed.selector, refs[i]));
            handle(op);
        }

        assertEq(token.balanceOf(shopA), 1e6, "no retry paid again");
        assertReceipt("paid", BrakeAccount.Outcome.Paid, 0);
        assertReceipt("blocked", BrakeAccount.Outcome.Blocked, 0);
        assertReceipt("queued", BrakeAccount.Outcome.Queued, 1);
        assertEq(account.openPendingCount(), 1);
    }

    function test_anUnusedRefHasNoReceipt() public view {
        assertReceipt("never", BrakeAccount.Outcome.None, 0);
    }

    function test_aFailedTokenTransferRevertsAndLeavesTheRefUnused() public {
        mockToken.setPaused(true);
        PackedUserOperation memory op = payOp(shopA, 2e6, "r1");
        expectExecutionRevert(op, abi.encodeWithSelector(ExitAgent.TransferFailed.selector, address(token), shopA, 2e6));
        handle(op);
        assertReceipt("r1", BrakeAccount.Outcome.None, 0);
        assertEq(account.spentToday(), 0, "the reverted payment gave its daily limit back");

        mockToken.setPaused(false);
        pay(shopA, 2e6, "r1");
        assertEq(token.balanceOf(shopA), 2e6);
        assertReceipt("r1", BrakeAccount.Outcome.Paid, 0);
    }

    function test_aBlacklistedShopOrAnEmptyAccountRevertsThePayment() public {
        mockToken.setBlacklisted(shopA, true);
        PackedUserOperation memory op = payOp(shopA, 2e6, "r1");
        expectExecutionRevert(op, abi.encodeWithSelector(ExitAgent.TransferFailed.selector, address(token), shopA, 2e6));
        handle(op);

        vm.prank(address(account));
        mockToken.transfer(safe, FUNDING);
        op = payOp(shopB, 2e6, "r2");
        expectExecutionRevert(op, abi.encodeWithSelector(ExitAgent.TransferFailed.selector, address(token), shopB, 2e6));
        handle(op);
        assertReceipt("r2", BrakeAccount.Outcome.None, 0);
    }

    function test_theCircuitBreakerFreezesTheAgentOnceTheBlockedLimitIsUsedUp() public {
        blockOnce("b1");
        blockOnce("b2");
        blockOnce("b3");
        assertEq(account.guardian().frozenUntil, 0, "three blocked payments are within maxBlockedPerDay = 3");

        PackedUserOperation memory op = payOp(stranger, 1e6, "b4");
        vm.expectEmit(address(account));
        emit BrakeAccount.PaymentBlocked("b4", stranger, 1e6, BrakeAccount.BlockReason.NotAllowlisted);
        vm.expectEmit(address(account));
        emit BoundedGuardian.Frozen(address(account), uint64(T0 + 24 hours));
        handle(op);
        assertEq(account.guardian().frozenUntil, T0 + 24 hours);

        op = payOp(shopA, 1e6, "while frozen");
        expectFailedOp("AA22 expired or not due");
        handle(op);

        vm.warp(T0 + 24 hours - 1);
        op = payOp(shopA, 1e6, "while frozen");
        expectFailedOp("AA22 expired or not due");
        handle(op);

        vm.warp(T0 + 24 hours);
        pay(shopA, 1e6, "thawed");
        assertEq(token.balanceOf(shopA), 1e6);
    }

    function test_aZeroBlockedLimitFreezesOnTheFirstBlockedPayment() public {
        BrakeAccount.Allowance memory a = defaultAllowance();
        a.maxBlockedPerDay = 0;
        setAllowance(a);

        PackedUserOperation memory op = payOp(shopA, 0, "b1");
        vm.expectEmit(address(account));
        emit BoundedGuardian.Frozen(address(account), uint64(T0 + 24 hours));
        handle(op);
    }

    function test_blockedPaymentsLeaveTheCountAfterADay() public {
        blockOnce("b1");
        blockOnce("b2");
        blockOnce("b3");

        vm.warp(T0 + 25 hours);
        blockOnce("b4");
        blockOnce("b5");
        blockOnce("b6");
        assertEq(account.guardian().frozenUntil, 0);
    }

    function test_aPaymentThatExecutesAfterAFreezeInTheSameBundleIsBlocked() public {
        BrakeAccount.Allowance memory a = defaultAllowance();
        a.maxBlockedPerDay = 0;
        setAllowance(a);
        uint256 nonce = nextNonce(BrakeAccount.Lane.Agent);
        PackedUserOperation memory trip = agentOpAt(payCall(stranger, 1e6, "trip"), nonce);
        PackedUserOperation memory good = agentOpAt(payCall(shopA, 1e6, "good"), nonce + 1);

        vm.expectEmit(address(account));
        emit BrakeAccount.PaymentBlocked("good", shopA, 1e6, BrakeAccount.BlockReason.Frozen);
        handleBundle(trip, good);

        assertEq(token.balanceOf(shopA), 0, "both ops passed validation before the first one froze the agent");
        assertReceipt("good", BrakeAccount.Outcome.Blocked, 0);
    }
}
