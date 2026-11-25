// SPDX-License-Identifier: GPL-3.0
pragma solidity 0.8.28;

import {Vm} from "forge-std/Vm.sol";
import {BrakeAccount} from "../src/BrakeAccount.sol";
import {BrakeAccountFactory} from "../src/BrakeAccountFactory.sol";
import {IPqVerifier} from "../src/IPqVerifier.sol";
import {LmsVerifier} from "../src/LmsVerifier.sol";
import {BrakeAccountTestBase} from "./BrakeAccountTestBase.sol";

contract BrakeAccountFactoryTest is BrakeAccountTestBase {
    bytes32 constant KEY_HASH = keccak256("owner public key");

    LmsVerifier verifier;

    function setUp() public {
        verifier = new LmsVerifier();
        deployAccount(verifier, "owner public key");
    }

    function test_createAccountDeploysAtTheAddressGetAddressPredicts() public {
        bytes32 salt = keccak256("second account");
        address predicted = factory.getAddress(KEY_HASH, safe, guardian, GUARDIAN_MAX_FREEZE, salt);
        assertEq(predicted.code.length, 0);

        vm.expectEmit(address(factory));
        emit BrakeAccountFactory.AccountCreated(
            BrakeAccount(payable(predicted)), KEY_HASH, safe, guardian, GUARDIAN_MAX_FREEZE
        );
        BrakeAccount created = factory.createAccount(KEY_HASH, safe, guardian, GUARDIAN_MAX_FREEZE, salt);

        assertEq(address(created), predicted);
        assertEq(address(created.entryPoint()), address(entryPoint));
        assertEq(address(created.TOKEN()), address(token));
        assertEq(created.SAFE(), safe);
        assertEq(created.guardian().guardian, guardian);
        assertEq(created.guardian().maxFreeze, GUARDIAN_MAX_FREEZE);
        (IPqVerifier v, bytes32 keyHash, uint64 epoch, uint32 used, uint256 capacity) = created.ownerKey();
        assertEq(address(v), address(verifier));
        assertEq(keyHash, KEY_HASH);
        assertEq(epoch, 0);
        assertEq(used, 0);
        assertEq(capacity, 1024);
    }

    function test_createAccountIsIdempotent() public {
        address existing = address(account);
        bytes32 codeHash = existing.codehash;

        vm.recordLogs();
        BrakeAccount again = factory.createAccount(KEY_HASH, safe, guardian, GUARDIAN_MAX_FREEZE, bytes32(0));
        Vm.Log[] memory logs = vm.getRecordedLogs();

        assertEq(address(again), existing);
        assertEq(existing.codehash, codeHash);
        assertEq(logs.length, 0, "a repeat call deploys nothing and emits nothing");
    }

    function test_eachArgumentSelectsADistinctAccount() public view {
        uint32 f = GUARDIAN_MAX_FREEZE;
        address base = factory.getAddress(KEY_HASH, safe, guardian, f, bytes32(0));
        assertEq(base, address(account));
        assertNotEq(factory.getAddress(keccak256("other key"), safe, guardian, f, bytes32(0)), base);
        assertNotEq(factory.getAddress(KEY_HASH, address(0x5AFE), guardian, f, bytes32(0)), base);
        assertNotEq(factory.getAddress(KEY_HASH, safe, address(0x6A4D), f, bytes32(0)), base);
        assertNotEq(factory.getAddress(KEY_HASH, safe, guardian, f + 1, bytes32(0)), base);
        assertNotEq(factory.getAddress(KEY_HASH, safe, guardian, f, bytes32(uint256(1))), base);
    }
}
