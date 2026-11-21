// SPDX-License-Identifier: GPL-3.0
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {EntryPoint} from "account-abstraction/core/EntryPoint.sol";
import {IEntryPoint} from "account-abstraction/interfaces/IEntryPoint.sol";
import {PackedUserOperation} from "account-abstraction/interfaces/PackedUserOperation.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {BrakeAccount} from "../src/BrakeAccount.sol";
import {BrakeAccountFactory} from "../src/BrakeAccountFactory.sol";
import {IPqVerifier} from "../src/IPqVerifier.sol";

/// Deploys a real EntryPoint v0.7, the factory and one account, and builds and submits UserOps the way a bundler would.
abstract contract BrakeAccountTestBase is Test {
    uint192 constant OWNER_NONCE_KEY = 3;
    uint128 constant VERIFICATION_GAS_LIMIT = 500_000;
    uint128 constant CALL_GAS_LIMIT = 200_000;
    uint256 constant PRE_VERIFICATION_GAS = 60_000;
    uint128 constant GAS_PRICE = 1 gwei;

    EntryPoint entryPoint;
    BrakeAccountFactory factory;
    BrakeAccount account;
    address payable bundler = payable(makeAddr("bundler"));
    address safe = makeAddr("safe");
    IERC20 token = IERC20(makeAddr("tUSD8"));
    address shopA = makeAddr("coffee shop");
    address shopB = makeAddr("bookshop");

    function deployAccount(IPqVerifier verifier, bytes memory ownerPublicKey) internal {
        vm.deal(bundler, 1 ether);
        entryPoint = new EntryPoint();
        factory = new BrakeAccountFactory(entryPoint, token, verifier);
        account = factory.createAccount(keccak256(ownerPublicKey), safe, bytes32(0));
        entryPoint.depositTo{value: 10 ether}(address(account));
    }

    function ownerNonce(uint64 sequence) internal pure returns (uint256) {
        return uint256(OWNER_NONCE_KEY) << 64 | sequence;
    }

    function unsignedOp(bytes memory callData, uint256 nonce) internal view returns (PackedUserOperation memory) {
        return PackedUserOperation({
            sender: address(account),
            nonce: nonce,
            initCode: "",
            callData: callData,
            accountGasLimits: bytes32(uint256(VERIFICATION_GAS_LIMIT) << 128 | CALL_GAS_LIMIT),
            preVerificationGas: PRE_VERIFICATION_GAS,
            gasFees: bytes32(uint256(GAS_PRICE) << 128 | GAS_PRICE),
            paymasterAndData: "",
            signature: ""
        });
    }

    function ownerSignature(bytes memory publicKey, bytes memory pqSignature) internal pure returns (bytes memory) {
        return abi.encodePacked(uint8(BrakeAccount.Lane.Owner), uint16(publicKey.length), publicKey, pqSignature);
    }

    function defaultAllowance() internal pure returns (BrakeAccount.Allowance memory) {
        return BrakeAccount.Allowance({
            sessionKey: address(0xA9E47),
            validUntil: 1_800_000_000,
            perPaymentCap: 5e6,
            dailyCap: 20e6,
            maxBlockedPerDay: 3
        });
    }

    function setAllowanceCall(BrakeAccount.Allowance memory a, address[] memory add, address[] memory remove)
        internal
        pure
        returns (bytes memory)
    {
        return abi.encodeCall(BrakeAccount.setAllowance, (a, add, remove));
    }

    function addBothShops() internal view returns (bytes memory) {
        address[] memory add = new address[](2);
        add[0] = shopA;
        add[1] = shopB;
        return setAllowanceCall(defaultAllowance(), add, new address[](0));
    }

    function handle(PackedUserOperation memory op) internal {
        PackedUserOperation[] memory ops = new PackedUserOperation[](1);
        ops[0] = op;
        entryPoint.handleOps(ops, bundler);
    }

    function expectFailedOp(string memory reason) internal {
        vm.expectRevert(abi.encodeWithSelector(IEntryPoint.FailedOp.selector, 0, reason));
    }

    function expectLeafUsed(uint256 q) internal {
        vm.expectRevert(
            abi.encodeWithSelector(
                IEntryPoint.FailedOpWithRevert.selector,
                0,
                "AA23 reverted",
                abi.encodeWithSelector(BrakeAccount.LeafUsed.selector, q)
            )
        );
    }
}
