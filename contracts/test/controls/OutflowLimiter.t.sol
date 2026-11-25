// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {OutflowLimiter} from "../../src/controls/OutflowLimiter.sol";

contract LimiterHarness {
    OutflowLimiter.State internal state;

    function configure(uint192 cap, uint32 bucketSeconds) external {
        OutflowLimiter.configure(state, cap, bucketSeconds);
    }

    function spent() external view returns (uint256) {
        return OutflowLimiter.spent(state, uint64(block.timestamp));
    }

    function available() external view returns (uint256) {
        return OutflowLimiter.available(state, uint64(block.timestamp));
    }

    function tryConsume(uint256 amount) external returns (bool) {
        return OutflowLimiter.tryConsume(state, amount, uint64(block.timestamp));
    }

    function consume(uint256 amount) external {
        OutflowLimiter.consume(state, amount, uint64(block.timestamp));
    }
}

contract OutflowLimiterTest is Test {
    uint192 constant CAP = 100e6;
    uint32 constant HOUR = 1 hours;
    /// The start of an hour bucket, so a test controls where in the bucket it stands.
    uint256 constant T0 = 1_700_000_000 - (1_700_000_000 % HOUR);

    LimiterHarness limiter;

    function setUp() public {
        limiter = new LimiterHarness();
        limiter.configure(CAP, HOUR);
        vm.warp(T0);
    }

    function test_anUnconfiguredLimiterAllowsNothing() public {
        LimiterHarness fresh = new LimiterHarness();
        assertEq(fresh.spent(), 0);
        assertEq(fresh.available(), 0);
        assertFalse(fresh.tryConsume(1));
        assertTrue(fresh.tryConsume(0), "consuming nothing always fits");
        vm.expectRevert(abi.encodeWithSelector(OutflowLimiter.OutflowCapExceeded.selector, 1, 0));
        fresh.consume(1);
    }

    function test_configureRejectsAZeroBucketSize() public {
        vm.expectRevert(OutflowLimiter.InvalidBucketSeconds.selector);
        limiter.configure(CAP, 0);
    }

    function test_consumeFillsTheCapExactlyAndThenRefuses() public {
        assertTrue(limiter.tryConsume(60e6));
        assertEq(limiter.spent(), 60e6);
        assertEq(limiter.available(), 40e6);

        assertFalse(limiter.tryConsume(40e6 + 1));
        assertEq(limiter.spent(), 60e6, "a refused amount consumes nothing");

        assertTrue(limiter.tryConsume(40e6));
        assertEq(limiter.available(), 0);
        assertFalse(limiter.tryConsume(1));
    }

    function test_consumeRevertsWithTheRequestedAndAvailableAmounts() public {
        limiter.consume(70e6);
        vm.expectRevert(abi.encodeWithSelector(OutflowLimiter.OutflowCapExceeded.selector, 31e6, 30e6));
        limiter.consume(31e6);
        limiter.consume(30e6);
    }

    function test_anAmountSpentAtTheStartOfABucketCountsForTwentyFiveBuckets() public {
        limiter.consume(CAP);

        vm.warp(T0 + 24 hours);
        assertEq(limiter.available(), 0, "exactly 24 h later is still inside a window that holds the spend");
        vm.warp(T0 + 25 hours - 1);
        assertEq(limiter.available(), 0);
        vm.warp(T0 + 25 hours);
        assertEq(limiter.available(), CAP);
    }

    function test_anAmountSpentAtTheEndOfABucketCountsForTwentyFourBuckets() public {
        vm.warp(T0 + HOUR - 1);
        limiter.consume(CAP);

        vm.warp(T0 + HOUR - 1 + 24 hours);
        assertEq(limiter.available(), 0, "the last second of the true 24 h window");
        vm.warp(T0 + 25 hours);
        assertEq(limiter.available(), CAP);
    }

    function test_spendingInLaterBucketsAddsUpAcrossTheWindow() public {
        limiter.consume(30e6);
        vm.warp(T0 + 5 hours);
        limiter.consume(30e6);
        vm.warp(T0 + 23 hours);
        limiter.consume(30e6);
        assertEq(limiter.spent(), 90e6);

        vm.warp(T0 + 25 hours);
        assertEq(limiter.spent(), 60e6, "only the first bucket has left the window");
        vm.warp(T0 + 30 hours);
        assertEq(limiter.spent(), 30e6);
    }

    function test_aRingSlotIsReusedOnceItsBucketHasLeftTheWindow() public {
        limiter.consume(CAP);
        vm.warp(T0 + 25 hours);
        limiter.consume(10e6);
        assertEq(limiter.spent(), 10e6, "the new bucket replaces the stale one in the same slot");
    }

    function test_changingTheCapKeepsWhatWasSpent() public {
        limiter.consume(60e6);

        limiter.configure(50e6, HOUR);
        assertEq(limiter.spent(), 60e6);
        assertEq(limiter.available(), 0, "a cap below the spend leaves nothing, and does not underflow");
        assertFalse(limiter.tryConsume(1));

        limiter.configure(80e6, HOUR);
        assertEq(limiter.available(), 20e6);
    }

    function test_changingTheBucketSizeClearsTheRing() public {
        limiter.consume(60e6);
        limiter.configure(CAP, 30 minutes);
        assertEq(limiter.spent(), 0);
        assertEq(limiter.available(), CAP);
    }

    /// Replays a random schedule and checks every window that ends at a spend, which is where a window's sum peaks.
    function testFuzz_noWindowOf24BucketsExceedsTheCap(
        uint32 bucketSeconds,
        uint64[24] calldata amounts,
        uint32[24] calldata gaps
    ) public {
        bucketSeconds = uint32(bound(bucketSeconds, 1, 2 days));
        limiter.configure(CAP, bucketSeconds);
        uint256 window = 24 * uint256(bucketSeconds);
        uint256[] memory at = new uint256[](24);
        uint256[] memory taken = new uint256[](24);

        uint256 nowTs = T0;
        for (uint256 i = 0; i < 24; i++) {
            nowTs += bound(gaps[i], 0, 3 * uint256(bucketSeconds));
            vm.warp(nowTs);
            uint256 amount = bound(amounts[i], 0, CAP);
            at[i] = nowTs;
            if (limiter.tryConsume(amount)) taken[i] = amount;

            uint256 inWindow = 0;
            for (uint256 j = 0; j <= i; j++) {
                if (nowTs - at[j] <= window) inWindow += taken[j];
            }
            assertLe(inWindow, CAP);
            assertGe(limiter.spent(), inWindow, "the limiter never counts less than the true window");
        }
    }
}

contract LimiterHandler is Test {
    uint192 public constant CAP = 100e6;
    uint32 public constant BUCKET_SECONDS = 1 hours;

    LimiterHarness public limiter;
    uint256 public nowTs = 1_700_000_000;
    uint256[] public at;
    uint256[] public taken;

    constructor() {
        limiter = new LimiterHarness();
        limiter.configure(CAP, BUCKET_SECONDS);
    }

    function consume(uint256 amount) external {
        vm.warp(nowTs);
        amount = bound(amount, 1, CAP / 2);
        if (limiter.tryConsume(amount)) {
            at.push(nowTs);
            taken.push(amount);
        }
    }

    function wait(uint256 secs) external {
        nowTs += bound(secs, 0, 6 hours);
    }

    function waitLong(uint256 secs) external {
        nowTs += bound(secs, 6 hours, 3 days);
    }

    function spends() external view returns (uint256) {
        return at.length;
    }
}

contract OutflowLimiterInvariantTest is Test {
    LimiterHandler handler;

    function setUp() public {
        handler = new LimiterHandler();
        targetContract(address(handler));
    }

    function invariant_noWindowOf24BucketsExceedsTheCap() public view {
        uint256 window = 24 * uint256(handler.BUCKET_SECONDS());
        uint256 n = handler.spends();
        for (uint256 end = 0; end < n; end++) {
            uint256 inWindow = 0;
            for (uint256 j = 0; j <= end; j++) {
                if (handler.at(end) - handler.at(j) <= window) inWindow += handler.taken(j);
            }
            assertLe(inWindow, handler.CAP());
        }
    }
}
