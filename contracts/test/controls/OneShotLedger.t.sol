// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {OneShotLedger} from "../../src/controls/OneShotLedger.sol";

contract LedgerHarness {
    OneShotLedger.State internal state;

    function record(bytes32 key, uint256 value) external {
        OneShotLedger.record(state, key, value);
    }

    function get(bytes32 key) external view returns (uint256) {
        return OneShotLedger.get(state, key);
    }
}

contract OneShotLedgerTest is Test {
    LedgerHarness ledger;

    function setUp() public {
        ledger = new LedgerHarness();
    }

    function test_aRecordIsReadBack() public {
        assertEq(ledger.get("a"), 0);
        ledger.record("a", 7);
        assertEq(ledger.get("a"), 7);
        assertEq(ledger.get("b"), 0);
    }

    function test_aKeyCannotBeRecordedTwice() public {
        ledger.record("a", 7);

        vm.expectRevert(abi.encodeWithSelector(OneShotLedger.AlreadyRecorded.selector, bytes32("a"), 7));
        ledger.record("a", 8);
        vm.expectRevert(abi.encodeWithSelector(OneShotLedger.AlreadyRecorded.selector, bytes32("a"), 7));
        ledger.record("a", 7);
        assertEq(ledger.get("a"), 7);
    }

    function test_aZeroRecordIsRejected() public {
        vm.expectRevert(OneShotLedger.ZeroRecord.selector);
        ledger.record("a", 0);
        ledger.record("a", 1);
    }

    function testFuzz_keysAreIndependent(bytes32 first, bytes32 second, uint256 a, uint256 b) public {
        vm.assume(first != second && a != 0 && b != 0);
        ledger.record(first, a);
        ledger.record(second, b);
        assertEq(ledger.get(first), a);
        assertEq(ledger.get(second), b);
    }
}
