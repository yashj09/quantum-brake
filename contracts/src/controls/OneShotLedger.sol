// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @notice A write-once record per key. Zero means "not recorded", so a record is never zero.
library OneShotLedger {
    struct State {
        mapping(bytes32 key => uint256) record;
    }

    error AlreadyRecorded(bytes32 key, uint256 existing);
    error ZeroRecord();

    function record(State storage s, bytes32 key, uint256 value) internal {
        if (value == 0) revert ZeroRecord();
        uint256 existing = s.record[key];
        if (existing != 0) revert AlreadyRecorded(key, existing);
        s.record[key] = value;
    }

    function get(State storage s, bytes32 key) internal view returns (uint256) {
        return s.record[key];
    }
}
