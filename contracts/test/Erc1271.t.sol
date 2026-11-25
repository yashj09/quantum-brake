// SPDX-License-Identifier: GPL-3.0
pragma solidity 0.8.28;

import {PackedUserOperation} from "account-abstraction/interfaces/PackedUserOperation.sol";
import {IERC1271} from "@openzeppelin/contracts/interfaces/IERC1271.sol";
import {BrakeAccount} from "../src/BrakeAccount.sol";
import {ToyOwnerTestBase} from "./ToyOwnerTestBase.sol";

contract Erc1271Test is ToyOwnerTestBase {
    bytes4 constant MAGIC = 0x1626ba7e;
    bytes4 constant INVALID = 0xffffffff;
    bytes32 constant HASH = keccak256("a transfer authorization");
    uint48 constant UNTIL = uint48(T0 + 1 hours);

    function setUp() public override {
        super.setUp();
        asOwner(addBothShops());
    }

    /// tUSD8 checks a contract's signature with STATICCALL, so the check itself must write nothing.
    function check(bytes32 hash, bytes memory signature) internal view returns (bytes4) {
        (bool ok, bytes memory returned) =
            address(account).staticcall(abi.encodeCall(IERC1271.isValidSignature, (hash, signature)));
        assertTrue(ok, "isValidSignature works under STATICCALL");
        return abi.decode(returned, (bytes4));
    }

    function approve(bytes32 hash, uint48 validUntil) internal {
        asOwner(abi.encodeCall(BrakeAccount.approveHash, (hash, validUntil)));
    }

    function ecdsa(uint256 privateKey, bytes32 hash) internal pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(privateKey, hash);
        return abi.encodePacked(r, s, v);
    }

    function test_aHashTheOwnerNeverApprovedIsInvalid() public view {
        assertEq(check(HASH, ""), INVALID);
    }

    function test_anApprovedHashIsValidUntilItsApprovalRunsOut() public {
        PackedUserOperation memory op = ownerOp(abi.encodeCall(BrakeAccount.approveHash, (HASH, UNTIL)));
        vm.expectEmit(address(account));
        emit BrakeAccount.HashApproved(HASH, UNTIL);
        handle(op);

        assertEq(check(HASH, ""), MAGIC);
        assertEq(check(HASH, "any bytes at all"), MAGIC);
        assertEq(check(keccak256("another hash"), ""), INVALID);

        vm.warp(UNTIL);
        assertEq(check(HASH, ""), MAGIC);
        vm.warp(uint256(UNTIL) + 1);
        assertEq(check(HASH, ""), INVALID);
    }

    function test_aRevokedHashIsInvalid() public {
        approve(HASH, UNTIL);
        PackedUserOperation memory op = ownerOp(abi.encodeCall(BrakeAccount.revokeHash, (HASH)));
        vm.expectEmit(address(account));
        emit BrakeAccount.HashRevoked(HASH);
        handle(op);
        assertEq(check(HASH, ""), INVALID);
    }

    function test_anApprovalThatHasAlreadyRunOutIsInvalid() public {
        approve(HASH, 0);
        assertEq(check(HASH, ""), INVALID);
        approve(HASH, uint48(T0 - 1));
        assertEq(check(HASH, ""), INVALID);
    }

    function test_noSessionKeyOrGuardianSignatureMakesAHashValid() public view {
        bytes32 eip191 = keccak256(abi.encodePacked("\x19Ethereum Signed Message:\n32", HASH));
        uint256[2] memory keys = [SESSION_PRIVATE_KEY, GUARDIAN_PRIVATE_KEY];
        for (uint256 i = 0; i < keys.length; i++) {
            assertEq(check(HASH, ecdsa(keys[i], HASH)), INVALID);
            assertEq(check(HASH, ecdsa(keys[i], eip191)), INVALID);
            assertEq(check(HASH, abi.encodePacked(uint8(i + 1), ecdsa(keys[i], eip191))), INVALID);
        }
    }

    function test_onlyTheOwnerLaneApprovesAndRevokesHashes() public {
        bytes memory approveCall = abi.encodeCall(BrakeAccount.approveHash, (HASH, UNTIL));
        bytes memory revokeCall = abi.encodeCall(BrakeAccount.revokeHash, (HASH));

        PackedUserOperation memory op = agentOp(approveCall);
        expectFailedOp("AA24 signature error");
        handle(op);
        op = guardianOp(approveCall);
        expectFailedOp("AA24 signature error");
        handle(op);
        vm.expectRevert(BrakeAccount.NotEntryPoint.selector);
        account.approveHash(HASH, UNTIL);
        assertEq(check(HASH, ""), INVALID);

        approve(HASH, UNTIL);
        op = agentOp(revokeCall);
        expectFailedOp("AA24 signature error");
        handle(op);
        op = guardianOp(revokeCall);
        expectFailedOp("AA24 signature error");
        handle(op);
        vm.expectRevert(BrakeAccount.NotEntryPoint.selector);
        account.revokeHash(HASH);
        assertEq(check(HASH, ""), MAGIC);
    }
}
