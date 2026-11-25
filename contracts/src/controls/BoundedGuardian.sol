// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @notice A guardian who can freeze for a bounded time. A freeze ends by itself, and `freeze` can lengthen it but
///         never shorten it.
/// @dev The library does not authorize. The caller decides who may freeze or unfreeze and passes that actor as `by`.
library BoundedGuardian {
    struct State {
        address guardian;
        uint32 maxFreeze;
        uint64 frozenUntil;
    }

    event GuardianSet(address indexed guardian, uint32 maxFreeze);
    event Frozen(address indexed by, uint64 until);
    event Unfrozen(address indexed by);

    error FreezeTooLong(uint32 duration, uint32 maxFreeze);

    /// @notice Replaces the guardian and the bound. A freeze that is running keeps running.
    function setGuardian(State storage s, address guardian, uint32 maxFreeze) internal {
        s.guardian = guardian;
        s.maxFreeze = maxFreeze;
        emit GuardianSet(guardian, maxFreeze);
    }

    /// @return until The later of the running freeze's end and `nowTs + duration`.
    function freeze(State storage s, address by, uint32 duration, uint64 nowTs) internal returns (uint64 until) {
        uint32 maxFreeze = s.maxFreeze;
        if (duration > maxFreeze) revert FreezeTooLong(duration, maxFreeze);
        until = nowTs + duration;
        uint64 running = s.frozenUntil;
        if (until > running) s.frozenUntil = until;
        else until = running;
        emit Frozen(by, until);
    }

    function unfreeze(State storage s, address by) internal {
        s.frozenUntil = 0;
        emit Unfrozen(by);
    }

    function isFrozen(State storage s, uint64 nowTs) internal view returns (bool) {
        return nowTs < s.frozenUntil;
    }
}
