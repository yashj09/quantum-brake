// SPDX-License-Identifier: GPL-3.0
pragma solidity 0.8.28;

import {PackedUserOperation} from "account-abstraction/interfaces/PackedUserOperation.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {BrakeAccount} from "../src/BrakeAccount.sol";
import {BoundedGuardian} from "../src/controls/BoundedGuardian.sol";
import {ExitAgent} from "../src/controls/ExitAgent.sol";
import {MockERC20} from "./mocks/MockERC20.sol";
import {ToyOwnerTestBase} from "./ToyOwnerTestBase.sol";

/// A guardian that is also a token: when the account sweeps it, its `transfer` calls back into `sweep`.
contract ReenteringGuardianToken {
    BrakeAccount account;
    address target;
    bytes public reentryError;

    function arm(BrakeAccount account_, address target_) external {
        account = account_;
        target = target_;
    }

    function balanceOf(address) external pure returns (uint256) {
        return 1;
    }

    function transfer(address, uint256) external returns (bool) {
        try account.sweep(target) {}
        catch (bytes memory reason) {
            reentryError = reason;
        }
        return true;
    }
}

contract GuardianLaneTest is ToyOwnerTestBase {
    address stranger = makeAddr("stranger");

    function setUp() public override {
        super.setUp();
        asOwner(addBothShops());
    }

    function assertFrozenUntil(uint256 until) internal view {
        assertEq(account.guardian().frozenUntil, until);
    }

    function test_theGuardianFreezesTheAgentThroughItsLane() public {
        PackedUserOperation memory op = guardianOp(freezeCall(1 days));
        vm.expectEmit(address(account));
        emit BoundedGuardian.Frozen(guardian, uint64(T0 + 1 days));
        handle(op);
        assertFrozenUntil(T0 + 1 days);

        op = payOp(shopA, 1e6, "frozen");
        expectFailedOp("AA22 expired or not due");
        handle(op);

        vm.warp(T0 + 1 days);
        pay(shopA, 1e6, "thawed");
        assertEq(token.balanceOf(shopA), 1e6);
    }

    function test_theGuardianFreezesByCallingTheAccountDirectly() public {
        vm.expectEmit(address(account));
        emit BoundedGuardian.Frozen(guardian, uint64(T0 + 2 days));
        vm.prank(guardian);
        account.freeze(2 days);
        assertFrozenUntil(T0 + 2 days);
    }

    function test_noOneElseCanCallFreezeOrSweepDirectly() public {
        address[3] memory callers = [stranger, sessionKey, safe];
        for (uint256 i = 0; i < callers.length; i++) {
            vm.startPrank(callers[i]);
            vm.expectRevert(BrakeAccount.NotEntryPointOrGuardian.selector);
            account.freeze(1 days);
            vm.expectRevert(BrakeAccount.NotEntryPointOrGuardian.selector);
            account.sweep(address(token));
            vm.expectRevert(BrakeAccount.NotEntryPointOrGuardian.selector);
            account.sweep(address(0));
            vm.stopPrank();
        }
        assertFrozenUntil(0);
        assertEq(token.balanceOf(address(account)), FUNDING);
    }

    function test_aSignatureFromAnotherKeyFailsValidation() public {
        PackedUserOperation memory op = unsignedOp(freezeCall(1 days), nextNonce(BrakeAccount.Lane.Guardian));
        op.signature = ecdsaSignature(BrakeAccount.Lane.Guardian, SESSION_PRIVATE_KEY, op);
        expectFailedOp("AA24 signature error");
        handle(op);
    }

    function testFuzz_anyLanePrefixOtherThanGuardianFailsValidation(uint8 prefix) public {
        vm.assume(prefix != uint8(BrakeAccount.Lane.Guardian));
        PackedUserOperation memory op = guardianOp(freezeCall(1 days));
        op.signature[0] = bytes1(prefix);
        expectFailedOp("AA24 signature error");
        handle(op);
    }

    function testFuzz_anyNonceKeyOtherThanTheGuardianLaneFailsValidation(uint192 key) public {
        vm.assume(key != uint8(BrakeAccount.Lane.Guardian));
        PackedUserOperation memory op = unsignedOp(freezeCall(1 days), entryPoint.getNonce(address(account), key));
        op.signature = ecdsaSignature(BrakeAccount.Lane.Guardian, GUARDIAN_PRIVATE_KEY, op);
        expectFailedOp("AA24 signature error");
        handle(op);
    }

    function testFuzz_aMalformedGuardianPayloadFailsValidationWithoutReverting(bytes calldata payload) public {
        PackedUserOperation memory op = unsignedOp(freezeCall(1 days), nextNonce(BrakeAccount.Lane.Guardian));
        op.signature = abi.encodePacked(uint8(BrakeAccount.Lane.Guardian), payload);
        expectFailedOp("AA24 signature error");
        handle(op);
    }

    function test_aSignatureThatRecoversNoSignerDoesNotMatchAZeroGuardian() public {
        asOwner(abi.encodeCall(BrakeAccount.setGuardian, (address(0), 1 days)));

        PackedUserOperation memory op = unsignedOp(sweepCall(address(token)), nextNonce(BrakeAccount.Lane.Guardian));
        op.signature = abi.encodePacked(uint8(BrakeAccount.Lane.Guardian), new bytes(65));
        expectFailedOp("AA24 signature error");
        handle(op);
    }

    function test_aShorterFreezeNeverShortensARunningOne() public {
        asGuardian(freezeCall(3 days));

        PackedUserOperation memory op = guardianOp(freezeCall(1 hours));
        vm.expectEmit(address(account));
        emit BoundedGuardian.Frozen(guardian, uint64(T0 + 3 days));
        handle(op);
        assertFrozenUntil(T0 + 3 days);

        vm.prank(guardian);
        account.freeze(0);
        assertFrozenUntil(T0 + 3 days);

        vm.warp(T0 + 1 days);
        asGuardian(freezeCall(3 days));
        assertFrozenUntil(T0 + 4 days);
    }

    function test_aFreezeLongerThanTheGuardiansBoundReverts() public {
        PackedUserOperation memory op = guardianOp(freezeCall(GUARDIAN_MAX_FREEZE + 1));
        expectExecutionRevert(
            op,
            abi.encodeWithSelector(BoundedGuardian.FreezeTooLong.selector, GUARDIAN_MAX_FREEZE + 1, GUARDIAN_MAX_FREEZE)
        );
        handle(op);
        assertFrozenUntil(0);

        asGuardian(freezeCall(GUARDIAN_MAX_FREEZE));
        assertFrozenUntil(T0 + GUARDIAN_MAX_FREEZE);
    }

    function test_aPaymentThatExecutesAfterAGuardianFreezeInTheSameBundleIsBlocked() public {
        PackedUserOperation memory freezeOp = guardianOp(freezeCall(1 days));
        PackedUserOperation memory payment = payOp(shopA, 1e6, "raced");

        vm.expectEmit(address(account));
        emit BrakeAccount.PaymentBlocked("raced", shopA, 1e6, BrakeAccount.BlockReason.Frozen);
        handleBundle(freezeOp, payment);
        assertEq(token.balanceOf(shopA), 0);
    }

    function test_onlyTheOwnerUnfreezes() public {
        asGuardian(freezeCall(3 days));
        bytes memory unfreezeCall = abi.encodeCall(BrakeAccount.unfreeze, ());

        PackedUserOperation memory op = guardianOp(unfreezeCall);
        expectFailedOp("AA24 signature error");
        handle(op);
        op = unsignedOp(unfreezeCall, nextNonce(BrakeAccount.Lane.Owner));
        op.signature = ecdsaSignature(BrakeAccount.Lane.Owner, GUARDIAN_PRIVATE_KEY, op);
        expectFailedOp("AA24 signature error");
        handle(op);
        op = agentOp(unfreezeCall);
        expectFailedOp("AA24 signature error");
        handle(op);

        vm.prank(guardian);
        vm.expectRevert(BrakeAccount.NotEntryPoint.selector);
        account.unfreeze();
        assertFrozenUntil(T0 + 3 days);

        op = ownerOp(unfreezeCall);
        vm.expectEmit(address(account));
        emit BoundedGuardian.Unfrozen(address(account));
        handle(op);
        assertFrozenUntil(0);
        pay(shopA, 1e6, "thawed by the owner");
        assertEq(token.balanceOf(shopA), 1e6);
    }

    function test_theOwnerUnfreezesAfterTheCircuitBreaker() public {
        BrakeAccount.Allowance memory a = defaultAllowance();
        a.maxBlockedPerDay = 0;
        setAllowance(a);
        pay(stranger, 1e6, "trip");
        assertFrozenUntil(T0 + 24 hours);

        asOwner(abi.encodeCall(BrakeAccount.unfreeze, ()));
        pay(shopA, 1e6, "thawed");
        assertEq(token.balanceOf(shopA), 1e6);
    }

    function test_theGuardianSweepsTheTokenToTheSafeThroughItsLane() public {
        PackedUserOperation memory op = guardianOp(sweepCall(address(token)));
        vm.expectEmit(address(account));
        emit ExitAgent.SweptHome(address(token), safe, FUNDING);
        handle(op);

        assertEq(token.balanceOf(safe), FUNDING);
        assertEq(token.balanceOf(address(account)), 0);
        assertEq(token.balanceOf(guardian), 0);
    }

    function test_theGuardianSweepsNativeCurrencyToTheSafeThroughItsLane() public {
        vm.deal(address(account), 2 ether);
        PackedUserOperation memory op = guardianOp(sweepCall(address(0)));
        vm.expectEmit(address(account));
        emit ExitAgent.SweptHome(address(0), safe, 2 ether);
        handle(op);

        assertEq(safe.balance, 2 ether);
        assertEq(address(account).balance, 0);
        assertEq(guardian.balance, 0);
    }

    function test_theGuardianSweepsByCallingTheAccountDirectly() public {
        vm.deal(address(account), 2 ether);
        vm.startPrank(guardian);
        account.sweep(address(token));
        account.sweep(address(0));
        vm.stopPrank();

        assertEq(token.balanceOf(safe), FUNDING);
        assertEq(safe.balance, 2 ether);
        assertEq(token.balanceOf(guardian), 0);
        assertEq(guardian.balance, 0);
    }

    function test_theOwnerSweepsToTheSafeThroughOwnerSweep() public {
        vm.deal(address(account), 2 ether);
        PackedUserOperation memory op = ownerOp(abi.encodeCall(BrakeAccount.ownerSweep, (address(token))));
        vm.expectEmit(address(account));
        emit ExitAgent.SweptHome(address(token), safe, FUNDING);
        handle(op);
        asOwner(abi.encodeCall(BrakeAccount.ownerSweep, (address(0))));

        assertEq(token.balanceOf(safe), FUNDING);
        assertEq(safe.balance, 2 ether);
        assertEq(token.balanceOf(address(account)), 0);
    }

    function test_ownerSweepIsClosedToTheGuardianAndSweepIsClosedToTheOwnerLane() public {
        bytes memory ownerSweepCall = abi.encodeCall(BrakeAccount.ownerSweep, (address(token)));
        vm.prank(guardian);
        vm.expectRevert(BrakeAccount.NotEntryPoint.selector);
        account.ownerSweep(address(token));

        PackedUserOperation memory op = guardianOp(ownerSweepCall);
        expectFailedOp("AA24 signature error");
        handle(op);

        op = ownerOp(sweepCall(address(token)));
        expectFailedOp("AA24 signature error");
        handle(op);
        assertEq(token.balanceOf(address(account)), FUNDING);
    }

    function test_anyTokenTheAccountHoldsCanBeSweptToTheSafe() public {
        MockERC20 other = new MockERC20();
        other.mint(address(account), 77);
        asGuardian(sweepCall(address(other)));
        assertEq(other.balanceOf(safe), 77);
        assertEq(token.balanceOf(address(account)), FUNDING, "sweeping one token leaves the others");
    }

    function test_theGuardianCanSweepWhileTheAgentIsFrozen() public {
        asGuardian(freezeCall(1 days));
        asGuardian(sweepCall(address(token)));
        assertEq(token.balanceOf(safe), FUNDING);
    }

    function test_aSweepThatTheTokenRefusesReverts() public {
        mockToken.setPaused(true);
        PackedUserOperation memory op = guardianOp(sweepCall(address(token)));
        expectExecutionRevert(
            op, abi.encodeWithSelector(ExitAgent.TransferFailed.selector, address(token), safe, FUNDING)
        );
        handle(op);
        assertEq(token.balanceOf(address(account)), FUNDING);
    }

    function test_theGuardianCannotPayOrActAsTheOwner() public {
        bytes[5] memory calls = [
            payCall(guardian, 1e6, "r1"),
            addBothShops(),
            abi.encodeCall(BrakeAccount.setGuardian, (guardian, type(uint32).max)),
            abi.encodeCall(BrakeAccount.setOwnerKey, (verifier, keccak256("guardian's own key"))),
            abi.encodeCall(BrakeAccount.approveHash, (keccak256("anything"), type(uint48).max))
        ];
        for (uint256 i = 0; i < calls.length; i++) {
            PackedUserOperation memory op = guardianOp(calls[i]);
            expectFailedOp("AA24 signature error");
            handle(op);
        }
    }

    function test_theOwnerReplacesTheGuardian() public {
        uint256 newKey = uint256(keccak256("new guardian key"));
        address newGuardian = vm.addr(newKey);
        asGuardian(freezeCall(1 days));

        PackedUserOperation memory op = ownerOp(abi.encodeCall(BrakeAccount.setGuardian, (newGuardian, 2 days)));
        vm.expectEmit(address(account));
        emit BoundedGuardian.GuardianSet(newGuardian, 2 days);
        handle(op);
        assertEq(account.guardian().guardian, newGuardian);
        assertEq(account.guardian().maxFreeze, 2 days);
        assertFrozenUntil(T0 + 1 days);

        op = guardianOp(freezeCall(2 days));
        expectFailedOp("AA24 signature error");
        handle(op);
        vm.prank(guardian);
        vm.expectRevert(BrakeAccount.NotEntryPointOrGuardian.selector);
        account.sweep(address(token));

        op = unsignedOp(freezeCall(2 days), nextNonce(BrakeAccount.Lane.Guardian));
        op.signature = ecdsaSignature(BrakeAccount.Lane.Guardian, newKey, op);
        handle(op);
        assertFrozenUntil(T0 + 2 days);
    }

    function test_setGuardianRejectsABoundTooShortForTheCircuitBreaker() public {
        PackedUserOperation memory op = ownerOp(abi.encodeCall(BrakeAccount.setGuardian, (guardian, 24 hours - 1)));
        expectExecutionRevert(op, abi.encodeWithSelector(BrakeAccount.InvalidGuardian.selector));
        handle(op);
        assertEq(account.guardian().maxFreeze, GUARDIAN_MAX_FREEZE);
    }

    function test_onlyTheEntryPointCanCallTheOwnersGuardianFunctions() public {
        vm.startPrank(guardian);
        vm.expectRevert(BrakeAccount.NotEntryPoint.selector);
        account.setGuardian(guardian, type(uint32).max);
        vm.expectRevert(BrakeAccount.NotEntryPoint.selector);
        account.unfreeze();
        vm.stopPrank();
    }

    function test_aSweepCannotBeReenteredFromTheSweptToken() public {
        ReenteringGuardianToken evil = new ReenteringGuardianToken();
        evil.arm(account, address(token));
        asOwner(abi.encodeCall(BrakeAccount.setGuardian, (address(evil), 1 days)));

        vm.prank(address(evil));
        account.sweep(address(evil));

        assertEq(bytes4(evil.reentryError()), ReentrancyGuard.ReentrancyGuardReentrantCall.selector);
        assertEq(token.balanceOf(address(account)), FUNDING, "the nested sweep did not run");
    }
}
