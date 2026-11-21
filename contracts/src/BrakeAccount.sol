// SPDX-License-Identifier: GPL-3.0
pragma solidity 0.8.28;

import {BaseAccount} from "account-abstraction/core/BaseAccount.sol";
import {SIG_VALIDATION_FAILED, SIG_VALIDATION_SUCCESS} from "account-abstraction/core/Helpers.sol";
import {IEntryPoint} from "account-abstraction/interfaces/IEntryPoint.sol";
import {PackedUserOperation} from "account-abstraction/interfaces/PackedUserOperation.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IPqVerifier} from "./IPqVerifier.sol";

/// @notice An ERC-4337 v0.7 account that holds an AI agent's spending allowance. Every UserOp calls one of the
///         account's own functions, and the function's selector decides which signer (lane) must authorize it.
/// @dev Signature: u8 lane ‖ lane payload. The lane byte and the EntryPoint nonce key must both equal the lane
///      that `laneOf` assigns to the callData selector, so each lane keeps its own nonce sequence.
///      Owner payload: u16 pkLen ‖ publicKey ‖ post-quantum signature over the 32-byte userOpHash.
contract BrakeAccount is BaseAccount {
    enum Lane {
        None,
        Agent,
        Guardian,
        Owner
    }

    struct Allowance {
        address sessionKey;
        uint48 validUntil;
        uint96 perPaymentCap;
        uint96 dailyCap;
        uint8 maxBlockedPerDay;
    }

    /// @dev One storage slot. A new epoch starts a fresh leaf bitmap, so `used` resets with it.
    struct OwnerKey {
        IPqVerifier verifier;
        uint64 epoch;
        uint32 used;
    }

    /// @notice Leaves the bitmap can track per epoch: one LMS H10 key.
    uint256 public constant LEAF_CAPACITY = 1024;
    /// @notice `RotateSoon` fires once this many leaves or fewer are left, about 10% of the key.
    uint256 public constant ROTATE_SOON_AT = 102;

    IEntryPoint private immutable ENTRY_POINT;
    IERC20 public immutable TOKEN;
    address public immutable SAFE;

    OwnerKey private _ownerKey;
    bytes32 private _ownerKeyHash;
    mapping(uint64 epoch => uint256[4]) private _leafBitmap;
    Allowance private _allowance;
    mapping(address shop => bool) public isShop;

    event OwnerKeySet(uint64 indexed epoch, IPqVerifier verifier, bytes32 keyHash);
    event OwnerKeyUsed(uint64 indexed epoch, uint256 q, uint256 remaining);
    event RotateSoon(uint256 remaining);
    event AllowanceSet(Allowance allowance);
    event ShopSet(address indexed shop, bool allowed);

    error NotEntryPoint();
    error LeafUsed(uint256 q);
    error InvalidAllowance();
    error InvalidOwnerKey();
    error InvalidSafe();

    modifier onlyEntryPoint() {
        _requireFromEntryPoint();
        _;
    }

    constructor(IEntryPoint entryPoint_, IERC20 token, address safe, IPqVerifier verifier, bytes32 ownerKeyHash) {
        if (safe == address(0)) revert InvalidSafe();
        ENTRY_POINT = entryPoint_;
        TOKEN = token;
        SAFE = safe;
        _setOwnerKey(verifier, ownerKeyHash, 0);
    }

    receive() external payable {}

    /// @notice The lane that must sign a UserOp whose callData starts with `selector`. `None` means no lane may.
    function laneOf(bytes4 selector) public pure returns (Lane) {
        if (selector == this.setAllowance.selector || selector == this.setOwnerKey.selector) return Lane.Owner;
        return Lane.None;
    }

    function setAllowance(Allowance calldata allowance_, address[] calldata addShops, address[] calldata removeShops)
        external
        onlyEntryPoint
    {
        if (allowance_.perPaymentCap > allowance_.dailyCap) revert InvalidAllowance();
        _allowance = allowance_;
        emit AllowanceSet(allowance_);
        for (uint256 i = 0; i < addShops.length; i++) {
            _setShop(addShops[i], true);
        }
        for (uint256 i = 0; i < removeShops.length; i++) {
            _setShop(removeShops[i], false);
        }
    }

    /// @notice Replaces the owner key and starts a new epoch with no leaves used.
    function setOwnerKey(IPqVerifier verifier, bytes32 keyHash) external onlyEntryPoint {
        _setOwnerKey(verifier, keyHash, _ownerKey.epoch + 1);
    }

    function entryPoint() public view override returns (IEntryPoint) {
        return ENTRY_POINT;
    }

    function allowance() external view returns (Allowance memory) {
        return _allowance;
    }

    function ownerKey()
        external
        view
        returns (IPqVerifier verifier, bytes32 keyHash, uint64 epoch, uint32 used, uint256 capacity)
    {
        OwnerKey memory key = _ownerKey;
        return (key.verifier, _ownerKeyHash, key.epoch, key.used, LEAF_CAPACITY);
    }

    /// @notice Bit `q % 256` of word `q / 256` is set once leaf `q` has signed in the current epoch.
    function leafBitmap() external view returns (uint256[4] memory) {
        return _leafBitmap[_ownerKey.epoch];
    }

    function isLeafUsed(uint256 q) external view returns (bool) {
        return _leafBitmap[_ownerKey.epoch][q >> 8] & (1 << (q & 255)) != 0;
    }

    function _validateSignature(PackedUserOperation calldata userOp, bytes32 userOpHash)
        internal
        override
        returns (uint256)
    {
        // Truncation is the point: callData shorter than 4 bytes pads with zeros and maps to Lane.None.
        // forge-lint: disable-next-line(unsafe-typecast)
        Lane lane = laneOf(bytes4(userOp.callData));
        bytes calldata signature = userOp.signature;
        if (
            lane == Lane.None || signature.length == 0 || uint8(signature[0]) != uint8(lane)
                || userOp.nonce >> 64 != uint8(lane)
        ) return SIG_VALIDATION_FAILED;

        if (lane == Lane.Owner) return _validateOwner(signature[1:], userOpHash);
        return SIG_VALIDATION_FAILED;
    }

    /// @dev Malformed bytes and invalid signatures return SIG_VALIDATION_FAILED rather than revert, so a bundler can
    ///      still estimate gas with a placeholder signature. Only a valid signature from a spent leaf reverts.
    function _validateOwner(bytes calldata payload, bytes32 userOpHash) private returns (uint256) {
        if (payload.length < 2) return SIG_VALIDATION_FAILED;
        uint256 keyEnd = 2 + uint256(uint16(bytes2(payload[0:2])));
        if (payload.length < keyEnd) return SIG_VALIDATION_FAILED;
        bytes calldata publicKey = payload[2:keyEnd];
        if (keccak256(publicKey) != _ownerKeyHash) return SIG_VALIDATION_FAILED;

        (bool valid, uint256 q) = _ownerKey.verifier.verify(publicKey, abi.encodePacked(userOpHash), payload[keyEnd:]);
        if (!valid || q >= LEAF_CAPACITY) return SIG_VALIDATION_FAILED;
        _useLeaf(q);
        return SIG_VALIDATION_SUCCESS;
    }

    /// @dev Runs inside validation. ERC-7562 lets the sender write its own storage there and does not ban LOG, but
    ///      a bundler whose tracer rejects either would need the events, or the whole mark, moved to execution.
    function _useLeaf(uint256 q) private {
        OwnerKey storage key = _ownerKey;
        uint256[4] storage bitmap = _leafBitmap[key.epoch];
        uint256 bit = 1 << (q & 255);
        uint256 word = bitmap[q >> 8];
        if (word & bit != 0) revert LeafUsed(q);
        bitmap[q >> 8] = word | bit;
        key.used += 1;

        uint256 remaining = LEAF_CAPACITY - key.used;
        emit OwnerKeyUsed(key.epoch, q, remaining);
        if (remaining <= ROTATE_SOON_AT) emit RotateSoon(remaining);
    }

    function _setOwnerKey(IPqVerifier verifier, bytes32 keyHash, uint64 epoch) private {
        if (address(verifier).code.length == 0 || keyHash == 0) revert InvalidOwnerKey();
        _ownerKey = OwnerKey({verifier: verifier, epoch: epoch, used: 0});
        _ownerKeyHash = keyHash;
        emit OwnerKeySet(epoch, verifier, keyHash);
    }

    function _setShop(address shop, bool allowed) private {
        isShop[shop] = allowed;
        emit ShopSet(shop, allowed);
    }

    function _requireFromEntryPoint() internal view override {
        if (msg.sender != address(ENTRY_POINT)) revert NotEntryPoint();
    }
}
