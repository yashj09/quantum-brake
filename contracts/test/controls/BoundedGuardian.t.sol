// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {BoundedGuardian} from "../../src/controls/BoundedGuardian.sol";

contract GuardianHarness {
    BoundedGuardian.State public state;

    function setGuardian(address guardian, uint32 maxFreeze) external {
        BoundedGuardian.setGuardian(state, guardian, maxFreeze);
    }

    function freeze(uint32 duration) external returns (uint64) {
        return BoundedGuardian.freeze(state, msg.sender, duration, uint64(block.timestamp));
    }

    function unfreeze() external {
        BoundedGuardian.unfreeze(state, msg.sender);
    }

    function isFrozen() external view returns (bool) {
        return BoundedGuardian.isFrozen(state, uint64(block.timestamp));
    }

    function frozenUntil() external view returns (uint64 until) {
        (,, until) = this.state();
    }
}

contract BoundedGuardianTest is Test {
    uint64 constant T0 = 1_700_000_000;
    uint32 constant MAX_FREEZE = 7 days;

    GuardianHarness guard;
    address guardian = makeAddr("guardian");

    function setUp() public {
        guard = new GuardianHarness();
        guard.setGuardian(guardian, MAX_FREEZE);
        vm.warp(T0);
    }

    function test_setGuardianStoresTheGuardianAndTheBound() public {
        address next = makeAddr("next guardian");
        vm.expectEmit(address(guard));
        emit BoundedGuardian.GuardianSet(next, 2 days);
        guard.setGuardian(next, 2 days);

        (address stored, uint32 maxFreeze, uint64 until) = guard.state();
        assertEq(stored, next);
        assertEq(maxFreeze, 2 days);
        assertEq(until, 0);
    }

    function test_freezeLastsForTheDurationAndEndsByItself() public {
        vm.expectEmit(address(guard));
        emit BoundedGuardian.Frozen(address(this), T0 + 1 days);
        assertEq(guard.freeze(1 days), T0 + 1 days);
        assertTrue(guard.isFrozen());

        vm.warp(T0 + 1 days - 1);
        assertTrue(guard.isFrozen());
        vm.warp(T0 + 1 days);
        assertFalse(guard.isFrozen(), "the freeze has ended at frozenUntil");
    }

    function test_freezeLongerThanTheBoundReverts() public {
        guard.freeze(MAX_FREEZE);
        vm.expectRevert(abi.encodeWithSelector(BoundedGuardian.FreezeTooLong.selector, MAX_FREEZE + 1, MAX_FREEZE));
        guard.freeze(MAX_FREEZE + 1);
    }

    function test_aShorterFreezeDoesNotShortenARunningOne() public {
        guard.freeze(3 days);

        vm.expectEmit(address(guard));
        emit BoundedGuardian.Frozen(address(this), T0 + 3 days);
        assertEq(guard.freeze(1 hours), T0 + 3 days);
        assertEq(guard.freeze(0), T0 + 3 days);
        assertEq(guard.frozenUntil(), T0 + 3 days);
    }

    function test_aLongerFreezeExtendsARunningOne() public {
        guard.freeze(1 days);
        vm.warp(T0 + 12 hours);
        assertEq(guard.freeze(1 days), T0 + 36 hours);
        assertEq(guard.frozenUntil(), T0 + 36 hours);
    }

    function test_unfreezeEndsTheFreeze() public {
        guard.freeze(1 days);
        vm.expectEmit(address(guard));
        emit BoundedGuardian.Unfrozen(address(this));
        guard.unfreeze();

        assertFalse(guard.isFrozen());
        assertEq(guard.frozenUntil(), 0);
    }

    function test_replacingTheGuardianKeepsARunningFreeze() public {
        guard.freeze(1 days);
        guard.setGuardian(makeAddr("next guardian"), 1 hours);
        assertEq(guard.frozenUntil(), T0 + 1 days);
        assertTrue(guard.isFrozen());
    }
}

contract GuardianHandler is Test {
    GuardianHarness public guard;
    uint256 public nowTs = 1_700_000_000;
    bool public shortened;
    bool public wrongEnd;
    bool public overBound;

    constructor() {
        guard = new GuardianHarness();
        guard.setGuardian(address(this), 7 days);
    }

    function freeze(uint32 duration) external {
        vm.warp(nowTs);
        (, uint32 maxFreeze, uint64 before) = guard.state();
        duration = uint32(bound(duration, 0, 2 * uint256(maxFreeze)));
        try guard.freeze(duration) returns (uint64 until) {
            uint256 requested = nowTs + duration;
            if (duration > maxFreeze) overBound = true;
            if (until != (requested > before ? requested : before)) wrongEnd = true;
        } catch {}
        if (guard.frozenUntil() < before) shortened = true;
    }

    function setGuardian(uint32 maxFreeze) external {
        uint64 before = guard.frozenUntil();
        guard.setGuardian(address(this), uint32(bound(maxFreeze, 0, 30 days)));
        if (guard.frozenUntil() < before) shortened = true;
    }

    function wait(uint256 secs) external {
        nowTs += bound(secs, 0, 10 days);
    }
}

contract BoundedGuardianInvariantTest is Test {
    GuardianHandler handler;

    function setUp() public {
        handler = new GuardianHandler();
        targetContract(address(handler));
    }

    function invariant_freezeNeverShortensAFreeze() public view {
        assertFalse(handler.shortened());
    }

    function invariant_freezeEndsAtTheLaterOfTheRunningEndAndNowPlusDuration() public view {
        assertFalse(handler.wrongEnd());
    }

    function invariant_freezeNeverAcceptsADurationAboveTheBound() public view {
        assertFalse(handler.overBound());
    }
}
