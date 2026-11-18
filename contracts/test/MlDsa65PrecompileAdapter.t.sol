// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {MlDsa65PrecompileAdapter} from "../src/MlDsa65PrecompileAdapter.sol";

/// Accepts exactly one (publicKey, message, signature) triple, so a test can see what the adapter sends.
contract MockMlDsa65 {
    bytes32 immutable ACCEPTED_INPUT;

    constructor(bytes32 acceptedInput) {
        ACCEPTED_INPUT = acceptedInput;
    }

    fallback(bytes calldata input) external returns (bytes memory) {
        return abi.encode(keccak256(input) == ACCEPTED_INPUT);
    }
}

contract MlDsa65PrecompileAdapterTest is Test {
    address constant PRECOMPILE = address(0x0100);
    uint256 constant INVALID = type(uint256).max;

    bytes publicKey = hex"aa01";
    bytes message = hex"bb02";
    bytes signature = hex"cc03";

    MlDsa65PrecompileAdapter adapter;

    function setUp() public {
        adapter = new MlDsa65PrecompileAdapter(PRECOMPILE);
        bytes32 accepted = keccak256(abi.encode(publicKey, message, signature));
        vm.etch(PRECOMPILE, address(new MockMlDsa65(accepted)).code);
    }

    function test_returnsThePrecompileVerdict() public view {
        (bool valid, uint256 index) = adapter.verify(publicKey, message, signature);
        assertTrue(valid);
        assertEq(index, INVALID);

        (valid, index) = adapter.verify(publicKey, message, hex"cc04");
        assertFalse(valid);
        assertEq(index, INVALID);
    }

    function test_revertingPrecompileIsInvalid() public {
        vm.etch(PRECOMPILE, hex"5f5ffd"); // PUSH0 PUSH0 REVERT
        assertInvalid();
    }

    function test_nonBooleanResultIsInvalid() public {
        vm.etch(PRECOMPILE, hex"60025f5260205ff3"); // returns uint256(2)
        assertInvalid();
    }

    function test_shortResultIsInvalid() public {
        vm.etch(PRECOMPILE, hex"60015f52601f5ff3"); // returns 31 bytes
        assertInvalid();
    }

    function test_missingPrecompileIsInvalid() public {
        vm.etch(PRECOMPILE, "");
        assertInvalid();
    }

    function test_isStatelessWithUnboundedCapacity() public view {
        assertEq(adapter.capacity(publicKey), type(uint256).max);
        assertEq(adapter.scheme(), bytes32("ML-DSA-65"));
    }

    function assertInvalid() internal view {
        (bool valid, uint256 index) = adapter.verify(publicKey, message, signature);
        assertFalse(valid);
        assertEq(index, INVALID);
    }
}
