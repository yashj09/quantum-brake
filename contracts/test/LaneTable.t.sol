// SPDX-License-Identifier: GPL-3.0
pragma solidity 0.8.28;

import {PackedUserOperation} from "account-abstraction/interfaces/PackedUserOperation.sol";
import {BrakeAccount} from "../src/BrakeAccount.sol";
import {ToyOwnerTestBase} from "./ToyOwnerTestBase.sol";

/// Reads every function of BrakeAccount from its build artifact, so a function added later cannot slip past the
/// lane table: it fails here until it is given a lane or listed as lane-less.
contract LaneTableTest is ToyOwnerTestBase {
    struct Fn {
        string signature;
        bytes4 selector;
        bool changesState;
    }

    Fn[] fns;
    mapping(string name => BrakeAccount.Lane) expectedLane;
    mapping(string name => bool) laneless;
    uint256 constant EXPECTED_ENTRIES = 13;

    function setUp() public override {
        super.setUp();
        asOwner(addBothShops());

        expectedLane["pay"] = BrakeAccount.Lane.Agent;
        expectedLane["freeze"] = BrakeAccount.Lane.Guardian;
        expectedLane["sweep"] = BrakeAccount.Lane.Guardian;
        expectedLane["setAllowance"] = BrakeAccount.Lane.Owner;
        expectedLane["setOwnerKey"] = BrakeAccount.Lane.Owner;
        expectedLane["approvePending"] = BrakeAccount.Lane.Owner;
        expectedLane["declinePending"] = BrakeAccount.Lane.Owner;
        expectedLane["unfreeze"] = BrakeAccount.Lane.Owner;
        expectedLane["setGuardian"] = BrakeAccount.Lane.Owner;
        expectedLane["ownerSweep"] = BrakeAccount.Lane.Owner;
        expectedLane["approveHash"] = BrakeAccount.Lane.Owner;
        expectedLane["revokeHash"] = BrakeAccount.Lane.Owner;
        // The EntryPoint calls it to validate; it is never a UserOp's callData target.
        laneless["validateUserOp"] = true;

        loadFunctions();
    }

    function loadFunctions() internal {
        string memory json = vm.readFile(string.concat(vm.projectRoot(), "/out/BrakeAccount.sol/BrakeAccount.json"));
        for (uint256 i = 0; vm.keyExistsJson(json, entry(i, "")); i++) {
            if (keccak256(bytes(vm.parseJsonString(json, entry(i, ".type")))) != keccak256("function")) continue;
            string memory name = vm.parseJsonString(json, entry(i, ".name"));
            string memory signature = string.concat(name, "(");
            for (uint256 j = 0; vm.keyExistsJson(json, string.concat(entry(i, ".inputs["), vm.toString(j), "]")); j++) {
                string memory input = string.concat(entry(i, ".inputs["), vm.toString(j), "]");
                signature = string.concat(signature, j == 0 ? "" : ",", canonicalType(json, input));
            }
            signature = string.concat(signature, ")");
            bytes32 mutability = keccak256(bytes(vm.parseJsonString(json, entry(i, ".stateMutability"))));
            fns.push(
                Fn({
                    signature: signature,
                    selector: bytes4(keccak256(bytes(signature))),
                    changesState: mutability != keccak256("view") && mutability != keccak256("pure")
                })
            );
        }
    }

    function entry(uint256 i, string memory path) internal pure returns (string memory) {
        return string.concat(".abi[", vm.toString(i), "]", path);
    }

    /// The ABI spells a struct as "tuple" plus its components.
    function canonicalType(string memory json, string memory input) internal view returns (string memory) {
        string memory typeName = vm.parseJsonString(json, string.concat(input, ".type"));
        if (keccak256(bytes(typeName)) != keccak256("tuple")) return typeName;
        string memory tuple = "(";
        for (uint256 k = 0; vm.keyExistsJson(json, string.concat(input, ".components[", vm.toString(k), "]")); k++) {
            string memory component = string.concat(input, ".components[", vm.toString(k), "]");
            tuple = string.concat(tuple, k == 0 ? "" : ",", canonicalType(json, component));
        }
        return string.concat(tuple, ")");
    }

    function nameOf(string memory signature) internal pure returns (string memory) {
        bytes memory raw = bytes(signature);
        uint256 length = 0;
        while (raw[length] != "(") length++;
        bytes memory name = new bytes(length);
        for (uint256 i = 0; i < length; i++) {
            name[i] = raw[i];
        }
        return string(name);
    }

    function test_theArtifactListsTheFunctionsThisTestKnowsByName() public view {
        assertGt(fns.length, EXPECTED_ENTRIES, "the artifact was read");
        bool sawPay;
        bool sawSetAllowance;
        for (uint256 i = 0; i < fns.length; i++) {
            if (fns[i].selector == BrakeAccount.pay.selector) sawPay = true;
            if (fns[i].selector == BrakeAccount.setAllowance.selector) sawSetAllowance = true;
        }
        assertTrue(sawPay, "pay(address,uint256,bytes32) is rebuilt from the ABI");
        assertTrue(sawSetAllowance, "a struct argument is rebuilt as a tuple");
    }

    function test_everyStateChangingFunctionIsInExactlyOneLaneOrListedAsLaneless() public view {
        uint256 matched = 0;
        for (uint256 i = 0; i < fns.length; i++) {
            Fn memory fn = fns[i];
            string memory name = nameOf(fn.signature);
            BrakeAccount.Lane lane = account.laneOf(fn.selector);

            if (!fn.changesState) {
                assertEq(uint8(lane), uint8(BrakeAccount.Lane.None), string.concat("a view has no lane: ", name));
                continue;
            }
            matched++;
            if (laneless[name]) {
                assertEq(uint8(lane), uint8(BrakeAccount.Lane.None), string.concat("lane-less: ", name));
                continue;
            }
            assertTrue(
                expectedLane[name] != BrakeAccount.Lane.None,
                string.concat("give this function a lane or list it as lane-less: ", fn.signature)
            );
            assertEq(uint8(lane), uint8(expectedLane[name]), string.concat("lane of ", name));
        }
        assertEq(matched, EXPECTED_ENTRIES, "every expected entry names a function that exists");
    }

    /// Every function, signed by each lane's key under each lane's prefix and nonce key: validation passes only
    /// when the selector's lane, the claimed lane and the signer all agree.
    function test_aUserOpValidatesOnlyWhenTheSelectorThePrefixAndTheSignerAgree() public {
        BrakeAccount.Lane[3] memory lanes =
            [BrakeAccount.Lane.Agent, BrakeAccount.Lane.Guardian, BrakeAccount.Lane.Owner];
        uint256 accepted = 0;
        for (uint256 i = 0; i < fns.length; i++) {
            BrakeAccount.Lane lane = account.laneOf(fns[i].selector);
            bytes memory callData = abi.encodePacked(fns[i].selector, new bytes(32 * 8));
            for (uint256 signer = 0; signer < lanes.length; signer++) {
                for (uint256 claimed = 0; claimed < lanes.length; claimed++) {
                    uint256 snapshot = vm.snapshotState();
                    PackedUserOperation memory op = signedAs(lanes[signer], lanes[claimed], callData);
                    if (lane == lanes[claimed] && lanes[signer] == lane) accepted++;
                    else expectFailedOp("AA24 signature error");
                    handle(op);
                    vm.revertToState(snapshot);
                }
            }
        }
        assertEq(accepted, EXPECTED_ENTRIES - 1, "each lane function is accepted exactly once");
    }

    function signedAs(BrakeAccount.Lane signer, BrakeAccount.Lane claimed, bytes memory callData)
        internal
        view
        returns (PackedUserOperation memory op)
    {
        op = unsignedOp(callData, nextNonce(claimed));
        if (signer == BrakeAccount.Lane.Owner) {
            bytes memory message = abi.encodePacked(entryPoint.getUserOpHash(op));
            op.signature = abi.encodePacked(
                uint8(claimed), uint16(OWNER_KEY.length), OWNER_KEY, verifier.toySign(OWNER_KEY, message, nextLeaf)
            );
        } else {
            uint256 key = signer == BrakeAccount.Lane.Agent ? SESSION_PRIVATE_KEY : GUARDIAN_PRIVATE_KEY;
            op.signature = ecdsaSignature(claimed, key, op);
        }
    }
}
