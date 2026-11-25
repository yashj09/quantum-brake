// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @notice A rolling cap on outflow. In every window of 24 × `bucketSeconds`, the total consumed is at most `cap`.
/// @dev Time is cut into buckets of `bucketSeconds`. A window of 24 buckets can straddle 25 of them, so `spent` sums
///      the current bucket and the 24 before it. An amount therefore counts for 24 to 25 buckets, never fewer.
///      Bucket `id` lives in ring slot `id % 25`; a slot that still holds an older id is outside the window.
library OutflowLimiter {
    struct Bucket {
        uint64 id;
        uint192 amount;
    }

    struct State {
        uint192 cap;
        uint32 bucketSeconds;
        Bucket[25] ring;
    }

    uint256 internal constant WINDOW_BUCKETS = 24;
    uint256 internal constant RING_SLOTS = 25;

    error OutflowCapExceeded(uint256 requested, uint256 available);
    error InvalidBucketSeconds();

    /// @notice Sets the cap and the bucket size. A new cap applies to what the ring already holds. A new bucket size
    ///         clears the ring, because the stored ids are counted in the old size.
    function configure(State storage s, uint192 cap, uint32 bucketSeconds) internal {
        if (bucketSeconds == 0) revert InvalidBucketSeconds();
        uint32 previous = s.bucketSeconds;
        if (previous != bucketSeconds) {
            // An unconfigured limiter never wrote a bucket, so there is nothing to clear.
            if (previous != 0) delete s.ring;
            s.bucketSeconds = bucketSeconds;
        }
        s.cap = cap;
    }

    function spent(State storage s, uint64 nowTs) internal view returns (uint256 total) {
        uint256 bucketSeconds = s.bucketSeconds;
        if (bucketSeconds == 0) return 0;
        uint256 current = nowTs / bucketSeconds;
        for (uint256 i = 0; i < RING_SLOTS; i++) {
            Bucket memory bucket = s.ring[i];
            if (bucket.id + WINDOW_BUCKETS >= current) total += bucket.amount;
        }
    }

    function available(State storage s, uint64 nowTs) internal view returns (uint256) {
        uint256 cap = s.cap;
        uint256 used = spent(s, nowTs);
        return used < cap ? cap - used : 0;
    }

    /// @notice Consumes `amount` if it fits under the cap. Returns false, and changes nothing, if it does not.
    function tryConsume(State storage s, uint256 amount, uint64 nowTs) internal returns (bool) {
        if (amount == 0) return true;
        if (amount > available(s, nowTs)) return false;
        // A nonzero amount fits only under a nonzero cap, which only `configure` sets, so bucketSeconds is nonzero.
        uint64 current = nowTs / s.bucketSeconds;
        Bucket storage bucket = s.ring[current % RING_SLOTS];
        // amount <= available <= cap, and cap is a uint192.
        // forge-lint: disable-next-line(unsafe-typecast)
        uint192 added = uint192(amount);
        if (bucket.id == current) bucket.amount += added;
        else s.ring[current % RING_SLOTS] = Bucket({id: current, amount: added});
        return true;
    }

    function consume(State storage s, uint256 amount, uint64 nowTs) internal {
        if (!tryConsume(s, amount, nowTs)) revert OutflowCapExceeded(amount, available(s, nowTs));
    }
}
