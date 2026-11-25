// SPDX-License-Identifier: GPL-3.0
pragma solidity 0.8.28;

import {PackedUserOperation} from "account-abstraction/interfaces/PackedUserOperation.sol";
import {BrakeAccount} from "../src/BrakeAccount.sol";
import {BrakeAccountTestBase} from "./BrakeAccountTestBase.sol";
import {ToyPqVerifier} from "./mocks/ToyPqVerifier.sol";

/// An account whose owner signs with the toy verifier, funded with tokens, at a realistic block time. Owner ops take
/// the next unused leaf by themselves, so a test reads as a sequence of owner and agent actions.
abstract contract ToyOwnerTestBase is BrakeAccountTestBase {
    bytes constant OWNER_KEY = "owner public key";
    uint256 constant T0 = 1_700_000_000;
    uint256 constant FUNDING = 1_000e6;

    ToyPqVerifier verifier;
    uint256 nextLeaf;

    function setUp() public virtual {
        vm.warp(T0);
        verifier = new ToyPqVerifier();
        deployAccount(verifier, OWNER_KEY);
        mockToken.mint(address(account), FUNDING);
    }

    function ownerOp(bytes memory callData) internal returns (PackedUserOperation memory op) {
        op = unsignedOp(callData, nextNonce(BrakeAccount.Lane.Owner));
        bytes memory message = abi.encodePacked(entryPoint.getUserOpHash(op));
        op.signature = ownerSignature(OWNER_KEY, verifier.toySign(OWNER_KEY, message, nextLeaf++));
    }

    function asOwner(bytes memory callData) internal {
        handle(ownerOp(callData));
    }

    function setAllowance(BrakeAccount.Allowance memory a) internal {
        asOwner(setAllowanceCall(a, new address[](0), new address[](0)));
    }

    function freezeCall(uint32 duration) internal pure returns (bytes memory) {
        return abi.encodeCall(BrakeAccount.freeze, (duration));
    }

    function sweepCall(address asset) internal pure returns (bytes memory) {
        return abi.encodeCall(BrakeAccount.sweep, (asset));
    }

    function asGuardian(bytes memory callData) internal {
        handle(guardianOp(callData));
    }

    function payOp(address payee, uint256 amount, bytes32 ref) internal view returns (PackedUserOperation memory) {
        return agentOp(payCall(payee, amount, ref));
    }

    function pay(address payee, uint256 amount, bytes32 ref) internal {
        handle(payOp(payee, amount, ref));
    }

    function assertReceipt(bytes32 ref, BrakeAccount.Outcome outcome, uint64 pendingId) internal view {
        (BrakeAccount.Outcome got, uint64 id) = account.receiptOf(ref);
        assertEq(uint8(got), uint8(outcome), "receipt outcome");
        assertEq(id, pendingId, "receipt pending id");
    }
}
