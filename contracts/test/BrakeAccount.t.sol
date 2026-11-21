// SPDX-License-Identifier: GPL-3.0
pragma solidity 0.8.28;

import {Vm} from "forge-std/Vm.sol";
import {IEntryPoint} from "account-abstraction/interfaces/IEntryPoint.sol";
import {PackedUserOperation} from "account-abstraction/interfaces/PackedUserOperation.sol";
import {BrakeAccount} from "../src/BrakeAccount.sol";
import {IPqVerifier} from "../src/IPqVerifier.sol";
import {BrakeAccountTestBase} from "./BrakeAccountTestBase.sol";

/// A stateful one-time scheme reduced to its interface: a signature names its leaf q and is valid only for the exact
/// (publicKey, message) pair it was made for. Lets a test sign from any leaf without an LMS key.
contract ToyPqVerifier is IPqVerifier {
    function toySign(bytes memory publicKey, bytes memory message, uint256 q) public pure returns (bytes memory) {
        return abi.encode(keccak256(abi.encode(publicKey, message, q)), q);
    }

    function verify(bytes calldata publicKey, bytes calldata message, bytes calldata signature)
        external
        pure
        returns (bool valid, uint256 oneTimeIndex)
    {
        if (signature.length != 64) return (false, type(uint256).max);
        (, uint256 q) = abi.decode(signature, (bytes32, uint256));
        if (keccak256(signature) != keccak256(toySign(publicKey, message, q))) return (false, type(uint256).max);
        return (true, q);
    }

    function capacity(bytes calldata) external pure returns (uint256) {
        return 1024;
    }

    function scheme() external pure returns (bytes32) {
        return "toy";
    }
}

contract BrakeAccountTest is BrakeAccountTestBase {
    bytes constant OWNER_KEY = "owner public key";
    bytes constant OTHER_KEY = "some other public key";

    ToyPqVerifier verifier;

    function setUp() public {
        verifier = new ToyPqVerifier();
        deployAccount(verifier, OWNER_KEY);
    }

    function signedOp(bytes memory callData, uint64 sequence, bytes memory publicKey, uint256 q)
        internal
        view
        returns (PackedUserOperation memory op)
    {
        op = unsignedOp(callData, ownerNonce(sequence));
        bytes memory message = abi.encodePacked(entryPoint.getUserOpHash(op));
        op.signature = ownerSignature(publicKey, verifier.toySign(publicKey, message, q));
    }

    function test_ownerLaneSetsTheAllowance() public {
        PackedUserOperation memory op = signedOp(addBothShops(), 0, OWNER_KEY, 7);

        vm.expectEmit(address(account));
        emit BrakeAccount.OwnerKeyUsed(0, 7, 1023);
        vm.expectEmit(address(account));
        emit BrakeAccount.AllowanceSet(defaultAllowance());
        vm.expectEmit(address(account));
        emit BrakeAccount.ShopSet(shopA, true);
        vm.expectEmit(address(account));
        emit BrakeAccount.ShopSet(shopB, true);
        handle(op);

        BrakeAccount.Allowance memory a = account.allowance();
        assertEq(a.sessionKey, address(0xA9E47));
        assertEq(a.validUntil, 1_800_000_000);
        assertEq(a.perPaymentCap, 5e6);
        assertEq(a.dailyCap, 20e6);
        assertEq(a.maxBlockedPerDay, 3);
        assertTrue(account.isShop(shopA));
        assertTrue(account.isShop(shopB));
        assertFalse(account.isShop(address(0xBAD)));
        assertTrue(account.isLeafUsed(7));
        assertFalse(account.isLeafUsed(6));
        (,,, uint32 used,) = account.ownerKey();
        assertEq(used, 1);
    }

    function test_removeShopsRevokesAShopAndWinsOverAddShops() public {
        handle(signedOp(addBothShops(), 0, OWNER_KEY, 0));

        address[] memory both = new address[](2);
        both[0] = shopA;
        both[1] = shopB;
        address[] memory onlyA = new address[](1);
        onlyA[0] = shopA;
        vm.expectEmit(address(account));
        emit BrakeAccount.ShopSet(shopA, false);
        handle(signedOp(setAllowanceCall(defaultAllowance(), both, onlyA), 1, OWNER_KEY, 1));

        assertFalse(account.isShop(shopA));
        assertTrue(account.isShop(shopB));
    }

    function test_replayingTheSameOpIsRejectedWithLeafUsed() public {
        PackedUserOperation memory op = signedOp(addBothShops(), 0, OWNER_KEY, 7);
        handle(op);

        expectLeafUsed(7);
        handle(op);
    }

    function test_aNewOpFromASpentLeafIsRejectedWithLeafUsed() public {
        handle(signedOp(addBothShops(), 0, OWNER_KEY, 7));

        PackedUserOperation memory op = signedOp(addBothShops(), 1, OWNER_KEY, 7);
        expectLeafUsed(7);
        handle(op);

        handle(signedOp(addBothShops(), 1, OWNER_KEY, 8));
        assertTrue(account.isLeafUsed(8));
    }

    function testFuzz_anyLanePrefixOtherThanOwnerFailsValidation(uint8 prefix) public {
        vm.assume(prefix != uint8(BrakeAccount.Lane.Owner));
        PackedUserOperation memory op = signedOp(addBothShops(), 0, OWNER_KEY, 0);
        op.signature[0] = bytes1(prefix);

        expectFailedOp("AA24 signature error");
        handle(op);
    }

    function testFuzz_anyNonceKeyOtherThanTheOwnerLaneFailsValidation(uint192 key) public {
        vm.assume(key != OWNER_NONCE_KEY);
        PackedUserOperation memory op = unsignedOp(addBothShops(), uint256(key) << 64);
        op.signature =
            ownerSignature(OWNER_KEY, verifier.toySign(OWNER_KEY, abi.encodePacked(entryPoint.getUserOpHash(op)), 0));

        expectFailedOp("AA24 signature error");
        handle(op);
    }

    function testFuzz_aSelectorOutsideTheOwnerSetFailsValidation(bytes4 selector, bytes calldata args) public {
        vm.assume(selector != BrakeAccount.setAllowance.selector && selector != BrakeAccount.setOwnerKey.selector);

        PackedUserOperation memory op = signedOp(abi.encodePacked(selector, args), 0, OWNER_KEY, 0);
        expectFailedOp("AA24 signature error");
        handle(op);
    }

    function test_callDataShorterThanASelectorFailsValidation() public {
        PackedUserOperation memory op = signedOp("", 0, OWNER_KEY, 0);
        expectFailedOp("AA24 signature error");
        handle(op);

        bytes memory truncated = abi.encodePacked(bytes3(BrakeAccount.setAllowance.selector));
        op = signedOp(truncated, 0, OWNER_KEY, 0);
        expectFailedOp("AA24 signature error");
        handle(op);
    }

    function test_aValidSignatureFromAnotherKeyFailsValidation() public {
        PackedUserOperation memory op = signedOp(addBothShops(), 0, OTHER_KEY, 0);
        expectFailedOp("AA24 signature error");
        handle(op);
    }

    function test_aTamperedSignatureFailsValidation() public {
        PackedUserOperation memory op = signedOp(addBothShops(), 0, OWNER_KEY, 0);
        op.signature[op.signature.length - 1] ^= 0x01;

        expectFailedOp("AA24 signature error");
        handle(op);
    }

    function test_aSignatureOverAnotherOpFailsValidation() public {
        PackedUserOperation memory op = signedOp(addBothShops(), 0, OWNER_KEY, 0);
        op.callData = setAllowanceCall(defaultAllowance(), new address[](0), new address[](0));

        expectFailedOp("AA24 signature error");
        handle(op);
    }

    function testFuzz_malformedOwnerPayloadFailsValidationWithoutReverting(bytes calldata payload) public {
        PackedUserOperation memory op = unsignedOp(addBothShops(), ownerNonce(0));
        op.signature = abi.encodePacked(uint8(BrakeAccount.Lane.Owner), payload);

        expectFailedOp("AA24 signature error");
        handle(op);
    }

    function test_aKeyLengthPastTheEndOfTheSignatureFailsValidation() public {
        PackedUserOperation memory op = unsignedOp(addBothShops(), ownerNonce(0));
        op.signature = abi.encodePacked(uint8(BrakeAccount.Lane.Owner), uint16(OWNER_KEY.length + 1), OWNER_KEY);

        expectFailedOp("AA24 signature error");
        handle(op);

        op.signature = abi.encodePacked(uint8(BrakeAccount.Lane.Owner), type(uint16).max, OWNER_KEY);
        expectFailedOp("AA24 signature error");
        handle(op);
    }

    function test_aLeafOutsideTheBitmapFailsValidation() public {
        PackedUserOperation memory op = signedOp(addBothShops(), 0, OWNER_KEY, 1024);
        expectFailedOp("AA24 signature error");
        handle(op);

        op = signedOp(addBothShops(), 0, OWNER_KEY, type(uint256).max);
        expectFailedOp("AA24 signature error");
        handle(op);
    }

    function test_onlyTheEntryPointCanCallTheAccount() public {
        vm.expectRevert(BrakeAccount.NotEntryPoint.selector);
        account.setAllowance(defaultAllowance(), new address[](0), new address[](0));

        vm.expectRevert(BrakeAccount.NotEntryPoint.selector);
        account.setOwnerKey(verifier, keccak256(OTHER_KEY));

        PackedUserOperation memory op = signedOp(addBothShops(), 0, OWNER_KEY, 0);
        bytes32 userOpHash = entryPoint.getUserOpHash(op);
        vm.expectRevert(BrakeAccount.NotEntryPoint.selector);
        account.validateUserOp(op, userOpHash, 0);
    }

    function test_aPerPaymentCapAboveTheDailyCapIsRejected() public {
        BrakeAccount.Allowance memory a = defaultAllowance();
        a.perPaymentCap = a.dailyCap + 1;
        PackedUserOperation memory op =
            signedOp(setAllowanceCall(a, new address[](0), new address[](0)), 0, OWNER_KEY, 0);

        vm.expectEmit(address(entryPoint));
        emit IEntryPoint.UserOperationRevertReason(
            entryPoint.getUserOpHash(op),
            address(account),
            op.nonce,
            abi.encodeWithSelector(BrakeAccount.InvalidAllowance.selector)
        );
        handle(op);
        assertEq(account.allowance().dailyCap, 0);

        vm.prank(address(entryPoint));
        vm.expectRevert(BrakeAccount.InvalidAllowance.selector);
        account.setAllowance(a, new address[](0), new address[](0));
    }

    function test_setOwnerKeyStartsANewEpochWithAFreshBitmap() public {
        handle(signedOp(addBothShops(), 0, OWNER_KEY, 5));
        bytes memory rotate = abi.encodeCall(BrakeAccount.setOwnerKey, (verifier, keccak256(OTHER_KEY)));

        vm.expectEmit(address(account));
        emit BrakeAccount.OwnerKeySet(1, verifier, keccak256(OTHER_KEY));
        handle(signedOp(rotate, 1, OWNER_KEY, 6));

        (IPqVerifier v, bytes32 keyHash, uint64 epoch, uint32 used, uint256 capacity) = account.ownerKey();
        assertEq(address(v), address(verifier));
        assertEq(keyHash, keccak256(OTHER_KEY));
        assertEq(epoch, 1);
        assertEq(used, 0);
        assertEq(capacity, 1024);
        uint256[4] memory bitmap = account.leafBitmap();
        for (uint256 i = 0; i < 4; i++) {
            assertEq(bitmap[i], 0);
        }
        assertFalse(account.isLeafUsed(5));

        PackedUserOperation memory op = signedOp(addBothShops(), 2, OWNER_KEY, 7);
        expectFailedOp("AA24 signature error");
        handle(op);

        vm.expectEmit(address(account));
        emit BrakeAccount.OwnerKeyUsed(1, 5, 1023);
        handle(signedOp(addBothShops(), 2, OTHER_KEY, 5));
    }

    function test_setOwnerKeyRejectsAKeyThatCouldNeverSign() public {
        vm.startPrank(address(entryPoint));
        vm.expectRevert(BrakeAccount.InvalidOwnerKey.selector);
        account.setOwnerKey(verifier, bytes32(0));
        vm.expectRevert(BrakeAccount.InvalidOwnerKey.selector);
        account.setOwnerKey(IPqVerifier(makeAddr("no code")), keccak256(OTHER_KEY));
        vm.stopPrank();
    }

    function test_rotateSoonFiresOnceAtMost102LeavesRemain() public {
        vm.recordLogs();
        for (uint64 q = 0; q < 921; q++) {
            handle(signedOp(addBothShops(), q, OWNER_KEY, q));
        }
        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertEq(countLogs(logs, BrakeAccount.RotateSoon.selector), 0, "103 leaves left is not yet rotate-soon");
        assertEq(countLogs(logs, BrakeAccount.OwnerKeyUsed.selector), 921);

        uint256[4] memory bitmap = account.leafBitmap();
        assertEq(bitmap[0], type(uint256).max);
        assertEq(bitmap[1], type(uint256).max);
        assertEq(bitmap[2], type(uint256).max);
        assertEq(bitmap[3], (uint256(1) << 153) - 1, "leaves 768..920");

        vm.expectEmit(address(account));
        emit BrakeAccount.OwnerKeyUsed(0, 921, 102);
        vm.expectEmit(address(account));
        emit BrakeAccount.RotateSoon(102);
        handle(signedOp(addBothShops(), 921, OWNER_KEY, 921));

        vm.expectEmit(address(account));
        emit BrakeAccount.RotateSoon(101);
        handle(signedOp(addBothShops(), 922, OWNER_KEY, 1023));
    }

    function countLogs(Vm.Log[] memory logs, bytes32 topic) internal view returns (uint256 n) {
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].emitter == address(account) && logs[i].topics[0] == topic) n++;
        }
    }

    function test_constructorRejectsAZeroSafeAndAnUnusableOwnerKey() public {
        vm.expectRevert(BrakeAccount.InvalidSafe.selector);
        new BrakeAccount(entryPoint, token, address(0), verifier, keccak256(OWNER_KEY));

        vm.expectRevert(BrakeAccount.InvalidOwnerKey.selector);
        new BrakeAccount(entryPoint, token, safe, verifier, bytes32(0));
    }
}
