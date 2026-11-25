// SPDX-License-Identifier: GPL-3.0
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {EntryPoint} from "account-abstraction/core/EntryPoint.sol";
import {IEntryPoint} from "account-abstraction/interfaces/IEntryPoint.sol";
import {PackedUserOperation} from "account-abstraction/interfaces/PackedUserOperation.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {MessageHashUtils} from "@openzeppelin/contracts/utils/cryptography/MessageHashUtils.sol";
import {BrakeAccount} from "../src/BrakeAccount.sol";
import {BrakeAccountFactory} from "../src/BrakeAccountFactory.sol";
import {IPqVerifier} from "../src/IPqVerifier.sol";
import {MockERC20} from "./mocks/MockERC20.sol";

/// Deploys a real EntryPoint v0.7, the factory and one account, and builds and submits UserOps the way a bundler would.
abstract contract BrakeAccountTestBase is Test {
    uint192 constant OWNER_NONCE_KEY = 3;
    uint128 constant VERIFICATION_GAS_LIMIT = 500_000;
    uint128 constant CALL_GAS_LIMIT = 400_000;
    uint256 constant PRE_VERIFICATION_GAS = 60_000;
    uint128 constant GAS_PRICE = 1 gwei;
    uint32 constant GUARDIAN_MAX_FREEZE = 7 days;
    uint256 constant SESSION_PRIVATE_KEY = uint256(keccak256("session key"));
    uint256 constant GUARDIAN_PRIVATE_KEY = uint256(keccak256("guardian key"));

    EntryPoint entryPoint;
    BrakeAccountFactory factory;
    BrakeAccount account;
    MockERC20 mockToken = new MockERC20();
    IERC20 token = IERC20(address(mockToken));
    address payable bundler = payable(makeAddr("bundler"));
    address safe = makeAddr("safe");
    address sessionKey = vm.addr(SESSION_PRIVATE_KEY);
    address guardian = vm.addr(GUARDIAN_PRIVATE_KEY);
    address shopA = makeAddr("coffee shop");
    address shopB = makeAddr("bookshop");

    function deployAccount(IPqVerifier verifier, bytes memory ownerPublicKey) internal {
        vm.deal(bundler, 1 ether);
        entryPoint = new EntryPoint();
        factory = new BrakeAccountFactory(entryPoint, token, verifier);
        account = factory.createAccount(keccak256(ownerPublicKey), safe, guardian, GUARDIAN_MAX_FREEZE, bytes32(0));
        entryPoint.depositTo{value: 10 ether}(address(account));
    }

    function ownerNonce(uint64 sequence) internal pure returns (uint256) {
        return uint256(OWNER_NONCE_KEY) << 64 | sequence;
    }

    /// The next nonce in a lane's own sequence, which is the EntryPoint nonce key equal to the lane.
    function nextNonce(BrakeAccount.Lane lane) internal view returns (uint256) {
        return entryPoint.getNonce(address(account), uint8(lane));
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

    /// A lane byte followed by a 65-byte ECDSA signature over the EIP-191 hash of the op's userOpHash.
    function ecdsaSignature(BrakeAccount.Lane lane, uint256 privateKey, PackedUserOperation memory op)
        internal
        view
        returns (bytes memory)
    {
        bytes32 digest = MessageHashUtils.toEthSignedMessageHash(entryPoint.getUserOpHash(op));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(privateKey, digest);
        return abi.encodePacked(uint8(lane), r, s, v);
    }

    function agentOp(bytes memory callData) internal view returns (PackedUserOperation memory op) {
        op = unsignedOp(callData, nextNonce(BrakeAccount.Lane.Agent));
        op.signature = ecdsaSignature(BrakeAccount.Lane.Agent, SESSION_PRIVATE_KEY, op);
    }

    function guardianOp(bytes memory callData) internal view returns (PackedUserOperation memory op) {
        op = unsignedOp(callData, nextNonce(BrakeAccount.Lane.Guardian));
        op.signature = ecdsaSignature(BrakeAccount.Lane.Guardian, GUARDIAN_PRIVATE_KEY, op);
    }

    function payCall(address payee, uint256 amount, bytes32 ref) internal pure returns (bytes memory) {
        return abi.encodeCall(BrakeAccount.pay, (payee, amount, ref));
    }

    function defaultAllowance() internal view returns (BrakeAccount.Allowance memory) {
        return BrakeAccount.Allowance({
            sessionKey: sessionKey, validUntil: 1_800_000_000, perPaymentCap: 5e6, dailyCap: 20e6, maxBlockedPerDay: 3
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

    function handleBundle(PackedUserOperation memory first, PackedUserOperation memory second) internal {
        PackedUserOperation[] memory ops = new PackedUserOperation[](2);
        ops[0] = first;
        ops[1] = second;
        entryPoint.handleOps(ops, bundler);
    }

    function expectFailedOp(string memory reason) internal {
        vm.expectRevert(abi.encodeWithSelector(IEntryPoint.FailedOp.selector, 0, reason));
    }

    /// The EntryPoint catches a revert in the account's execution and reports it in this event.
    function expectExecutionRevert(PackedUserOperation memory op, bytes memory revertData) internal {
        vm.expectEmit(address(entryPoint));
        emit IEntryPoint.UserOperationRevertReason(entryPoint.getUserOpHash(op), address(account), op.nonce, revertData);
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
