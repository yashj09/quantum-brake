// SPDX-License-Identifier: GPL-3.0
pragma solidity 0.8.28;

import {BaseAccount} from "account-abstraction/core/BaseAccount.sol";
import {SIG_VALIDATION_FAILED, SIG_VALIDATION_SUCCESS, _packValidationData} from "account-abstraction/core/Helpers.sol";
import {IEntryPoint} from "account-abstraction/interfaces/IEntryPoint.sol";
import {PackedUserOperation} from "account-abstraction/interfaces/PackedUserOperation.sol";
import {IERC1271} from "@openzeppelin/contracts/interfaces/IERC1271.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {MessageHashUtils} from "@openzeppelin/contracts/utils/cryptography/MessageHashUtils.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {BoundedGuardian} from "./controls/BoundedGuardian.sol";
import {ExitAgent} from "./controls/ExitAgent.sol";
import {OneShotLedger} from "./controls/OneShotLedger.sol";
import {OutflowLimiter} from "./controls/OutflowLimiter.sol";
import {IPqVerifier} from "./IPqVerifier.sol";

/// @notice An ERC-4337 v0.7 account that holds an AI agent's spending allowance. Every UserOp calls one of the
///         account's own functions, and the function's selector decides which signer (lane) must authorize it.
/// @dev Signature: u8 lane ‖ lane payload. The lane byte and the EntryPoint nonce key must both equal the lane
///      that `laneOf` assigns to the callData selector, so each lane keeps its own nonce sequence.
///      Owner payload: u16 pkLen ‖ publicKey ‖ post-quantum signature over the 32-byte userOpHash.
///      Agent and guardian payload: a 65-byte ECDSA signature by the session key or the guardian over the EIP-191
///      hash of the userOpHash.
contract BrakeAccount is BaseAccount, ReentrancyGuard, IERC1271 {
    enum Lane {
        None,
        Agent,
        Guardian,
        Owner
    }

    /// @dev What `pay` did with a ref. `None` means the ref is unused.
    enum Outcome {
        None,
        Paid,
        Queued,
        Blocked
    }

    enum QueueReason {
        None,
        OverPerPayment,
        OverDailyLimit
    }

    enum BlockReason {
        None,
        Frozen,
        NotAllowlisted,
        ZeroAmount,
        AmountTooLarge,
        QueueFull
    }

    enum PendingStatus {
        None,
        Open,
        Approved,
        Declined
    }

    struct Allowance {
        address sessionKey;
        uint48 validUntil;
        uint96 perPaymentCap;
        uint96 dailyCap;
        uint8 maxBlockedPerDay;
    }

    struct Pending {
        address payee;
        uint96 amount;
        bytes32 ref;
        uint40 createdAt;
        PendingStatus status;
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
    /// @notice How long the agent stays frozen once it has used up `maxBlockedPerDay`.
    uint32 public constant AUTO_FREEZE = 24 hours;
    uint256 public constant MAX_OPEN_PENDING = 10;
    /// @notice A queued payment can be approved until it is this old.
    uint256 public constant PENDING_TTL = 7 days;
    /// @dev Both limiters roll over 24 buckets of one hour.
    uint32 private constant BUCKET_SECONDS = 1 hours;

    IEntryPoint private immutable ENTRY_POINT;
    IERC20 public immutable TOKEN;
    address public immutable SAFE;

    OwnerKey private _ownerKey;
    bytes32 private _ownerKeyHash;
    mapping(uint64 epoch => uint256[4]) private _leafBitmap;
    Allowance private _allowance;
    mapping(address shop => bool) public isShop;
    BoundedGuardian.State private _guard;
    OutflowLimiter.State private _dailySpend;
    OutflowLimiter.State private _dailyBlocked;
    /// @dev ref => Outcome in the low byte, the pending id above it.
    OneShotLedger.State private _receipts;
    mapping(uint256 id => Pending) private _pending;
    uint64 private _lastPendingId;
    uint64 private _openPending;
    mapping(bytes32 hash => uint48 validUntil) private _approvedHashUntil;

    event OwnerKeySet(uint64 indexed epoch, IPqVerifier verifier, bytes32 keyHash);
    event OwnerKeyUsed(uint64 indexed epoch, uint256 q, uint256 remaining);
    event RotateSoon(uint256 remaining);
    event AllowanceSet(Allowance allowance);
    event ShopSet(address indexed shop, bool allowed);
    event PaymentPaid(bytes32 indexed ref, address indexed payee, uint256 amount, bool byOwner);
    event PaymentQueued(
        bytes32 indexed ref, uint256 indexed id, address indexed payee, uint256 amount, QueueReason reason
    );
    event PaymentBlocked(bytes32 indexed ref, address indexed payee, uint256 amount, BlockReason reason);
    event PendingApproved(uint256 indexed id);
    event PendingDeclined(uint256 indexed id);
    event HashApproved(bytes32 indexed hash, uint48 validUntil);
    event HashRevoked(bytes32 indexed hash);

    error NotEntryPoint();
    error NotEntryPointOrGuardian();
    error LeafUsed(uint256 q);
    error InvalidAllowance();
    error InvalidOwnerKey();
    error InvalidSafe();
    error InvalidGuardian();
    error RefUsed(bytes32 ref);
    error PendingNotOpen(uint256 id);
    error PendingMismatch(uint256 id);
    error PendingExpired(uint256 id);

    modifier onlyEntryPoint() {
        _requireFromEntryPoint();
        _;
    }

    /// @dev The EntryPoint calls only after the guardian lane validated the UserOp. The guardian's own address may
    ///      also call directly, which still works when the account's gas deposit is empty.
    modifier onlyEntryPointOrGuardian() {
        if (msg.sender != address(ENTRY_POINT) && msg.sender != _guard.guardian) revert NotEntryPointOrGuardian();
        _;
    }

    /// @dev The account starts with no session key, so the agent lane stays closed until the owner's first
    ///      `setAllowance`.
    constructor(
        IEntryPoint entryPoint_,
        IERC20 token,
        address safe,
        IPqVerifier verifier,
        bytes32 ownerKeyHash,
        address guardian_,
        uint32 guardianMaxFreeze
    ) {
        if (safe == address(0)) revert InvalidSafe();
        ENTRY_POINT = entryPoint_;
        TOKEN = token;
        SAFE = safe;
        _setOwnerKey(verifier, ownerKeyHash, 0);
        _setGuardian(guardian_, guardianMaxFreeze);
    }

    receive() external payable {}

    /// @notice The lane that must sign a UserOp whose callData starts with `selector`. `None` means no lane may.
    function laneOf(bytes4 selector) public pure returns (Lane) {
        if (selector == this.pay.selector) return Lane.Agent;
        if (selector == this.freeze.selector || selector == this.sweep.selector) return Lane.Guardian;
        if (
            selector == this.setAllowance.selector || selector == this.setOwnerKey.selector
                || selector == this.approvePending.selector || selector == this.declinePending.selector
                || selector == this.unfreeze.selector || selector == this.setGuardian.selector
                || selector == this.ownerSweep.selector || selector == this.approveHash.selector
                || selector == this.revokeHash.selector
        ) return Lane.Owner;
        return Lane.None;
    }

    /// @notice Pays `payee` from the allowance, queues the payment for the owner, or blocks it. A policy outcome
    ///         never reverts: it is recorded under `ref` and emitted, so each ref gets exactly one outcome.
    /// @dev Reverts only for a used ref and for a token transfer that fails, which leaves the ref unused.
    function pay(address payee, uint256 amount, bytes32 ref) external nonReentrant onlyEntryPoint returns (Outcome) {
        if (OneShotLedger.get(_receipts, ref) != 0) revert RefUsed(ref);
        uint64 nowTs = _now();

        // Validation already keeps a frozen agent out through validAfter. This catches a freeze that lands between
        // validation and execution, such as a guardian freeze earlier in the same bundle.
        if (BoundedGuardian.isFrozen(_guard, nowTs)) return _block(ref, payee, amount, BlockReason.Frozen);
        if (!isShop[payee]) return _block(ref, payee, amount, BlockReason.NotAllowlisted);
        if (amount == 0) return _block(ref, payee, amount, BlockReason.ZeroAmount);
        if (amount > type(uint96).max) return _block(ref, payee, amount, BlockReason.AmountTooLarge);

        QueueReason reason = QueueReason.None;
        if (amount > _allowance.perPaymentCap) reason = QueueReason.OverPerPayment;
        else if (!OutflowLimiter.tryConsume(_dailySpend, amount, nowTs)) reason = QueueReason.OverDailyLimit;

        if (reason != QueueReason.None) {
            if (_openPending >= MAX_OPEN_PENDING) return _block(ref, payee, amount, BlockReason.QueueFull);
            // forge-lint: disable-next-line(unsafe-typecast)
            return _queue(ref, payee, uint96(amount), reason);
        }

        OneShotLedger.record(_receipts, ref, uint256(Outcome.Paid));
        emit PaymentPaid(ref, payee, amount, false);
        ExitAgent.safeTransfer(address(TOKEN), payee, amount);
        return Outcome.Paid;
    }

    /// @notice Pays a queued payment. `payee` and `amount` must repeat the stored entry, so the owner signs exactly
    ///         what the screen showed. The payment does not count against the agent's daily limit.
    function approvePending(uint256 id, address payee, uint256 amount) external nonReentrant onlyEntryPoint {
        Pending storage pending = _pending[id];
        if (pending.status != PendingStatus.Open) revert PendingNotOpen(id);
        if (pending.payee != payee || pending.amount != amount) revert PendingMismatch(id);
        // A validator can move the block time by seconds, which is nothing against a 7-day limit.
        // forge-lint: disable-next-line(block-timestamp)
        if (block.timestamp >= pending.createdAt + PENDING_TTL) revert PendingExpired(id);

        pending.status = PendingStatus.Approved;
        _openPending -= 1;
        emit PendingApproved(id);
        emit PaymentPaid(pending.ref, payee, amount, true);
        ExitAgent.safeTransfer(address(TOKEN), payee, amount);
    }

    function declinePending(uint256 id) external onlyEntryPoint {
        Pending storage pending = _pending[id];
        if (pending.status != PendingStatus.Open) revert PendingNotOpen(id);
        pending.status = PendingStatus.Declined;
        _openPending -= 1;
        emit PendingDeclined(id);
    }

    /// @notice Freezes the agent for `duration` seconds from now, at most the guardian's bound. A freeze that already
    ///         runs longer stays as it is.
    function freeze(uint32 duration) external onlyEntryPointOrGuardian {
        BoundedGuardian.freeze(_guard, _guard.guardian, duration, _now());
    }

    /// @notice Sends the account's whole balance of `token`, or of the native currency for address(0), to `SAFE`.
    function sweep(address token) external nonReentrant onlyEntryPointOrGuardian {
        _sweep(token);
    }

    /// @notice `sweep` for the owner. `laneOf` gives each selector one lane, so the owner's route has its own.
    function ownerSweep(address token) external nonReentrant onlyEntryPoint {
        _sweep(token);
    }

    function unfreeze() external onlyEntryPoint {
        BoundedGuardian.unfreeze(_guard, address(this));
    }

    function setGuardian(address guardian_, uint32 maxFreeze) external onlyEntryPoint {
        _setGuardian(guardian_, maxFreeze);
    }

    /// @notice Makes `isValidSignature(hash, …)` succeed until `validUntil`, inclusive.
    function approveHash(bytes32 hash, uint48 validUntil) external onlyEntryPoint {
        _approvedHashUntil[hash] = validUntil;
        emit HashApproved(hash, validUntil);
    }

    function revokeHash(bytes32 hash) external onlyEntryPoint {
        delete _approvedHashUntil[hash];
        emit HashRevoked(hash);
    }

    /// @notice ERC-1271. Valid only for a hash the owner approved and whose approval has not run out. The signature
    ///         bytes are ignored, so no session key or guardian signature can make a hash valid.
    function isValidSignature(bytes32 hash, bytes calldata) external view returns (bytes4) {
        // forge-lint: disable-next-line(block-timestamp)
        return block.timestamp <= _approvedHashUntil[hash] ? IERC1271.isValidSignature.selector : bytes4(0xffffffff);
    }

    /// @notice Replaces the allowance and edits the shop list. A new `dailyCap` or `maxBlockedPerDay` applies to
    ///         what the agent already spent or had blocked in the last 24 hours: the counters are kept.
    function setAllowance(Allowance calldata allowance_, address[] calldata addShops, address[] calldata removeShops)
        external
        onlyEntryPoint
    {
        if (allowance_.perPaymentCap > allowance_.dailyCap) revert InvalidAllowance();
        _allowance = allowance_;
        OutflowLimiter.configure(_dailySpend, allowance_.dailyCap, BUCKET_SECONDS);
        OutflowLimiter.configure(_dailyBlocked, allowance_.maxBlockedPerDay, BUCKET_SECONDS);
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

    function guardian() external view returns (BoundedGuardian.State memory) {
        return _guard;
    }

    function pendingOf(uint256 id) external view returns (Pending memory) {
        return _pending[id];
    }

    /// @return outcome `None` if `pay` never ran to an outcome with `ref`.
    /// @return pendingId The queue entry when `outcome` is `Queued`, else 0. `pendingOf` tells what became of it.
    function receiptOf(bytes32 ref) external view returns (Outcome outcome, uint64 pendingId) {
        uint256 receipt = OneShotLedger.get(_receipts, ref);
        // forge-lint: disable-next-line(unsafe-typecast)
        return (Outcome(uint8(receipt)), uint64(receipt >> 8));
    }

    /// @notice What the agent's payments count for in the rolling 24 hours. A payment counts for 24 to 25 hours.
    function spentToday() external view returns (uint256) {
        return OutflowLimiter.spent(_dailySpend, _now());
    }

    function availableToday() external view returns (uint256) {
        return OutflowLimiter.available(_dailySpend, _now());
    }

    function openPendingCount() external view returns (uint256) {
        return _openPending;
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
        if (lane == Lane.Guardian) return _validateGuardian(signature[1:], userOpHash);
        return _validateAgent(signature[1:], userOpHash);
    }

    function _validateGuardian(bytes calldata payload, bytes32 userOpHash) private view returns (uint256) {
        address guardian_ = _guard.guardian;
        if (guardian_ == address(0) || _recover(payload, userOpHash) != guardian_) return SIG_VALIDATION_FAILED;
        return SIG_VALIDATION_SUCCESS;
    }

    /// @dev Expiry and freeze travel in the return value, where the EntryPoint checks them against the block time,
    ///      so validation itself never reads TIMESTAMP. The EntryPoint reads validUntil 0 as "no expiry", so an
    ///      allowance that carries 0 is refused here instead.
    function _validateAgent(bytes calldata payload, bytes32 userOpHash) private view returns (uint256) {
        Allowance storage allowance_ = _allowance;
        address sessionKey = allowance_.sessionKey;
        uint48 validUntil = allowance_.validUntil;
        if (sessionKey == address(0) || validUntil == 0 || _recover(payload, userOpHash) != sessionKey) {
            return SIG_VALIDATION_FAILED;
        }
        // frozenUntil is at most a block time plus a uint32, far below 2^48.
        // forge-lint: disable-next-line(unsafe-typecast)
        return _packValidationData(false, validUntil, uint48(_guard.frozenUntil));
    }

    /// @return The signer of the EIP-191 hash of `userOpHash`, or address(0) for a malformed signature.
    function _recover(bytes calldata signature, bytes32 userOpHash) private pure returns (address) {
        (address signer,,) = ECDSA.tryRecover(MessageHashUtils.toEthSignedMessageHash(userOpHash), signature);
        return signer;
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

    /// @dev The circuit breaker freezes through the same bounded freeze as the guardian, so the bound has to leave
    ///      room for it.
    function _setGuardian(address guardian_, uint32 maxFreeze) private {
        if (maxFreeze < AUTO_FREEZE) revert InvalidGuardian();
        BoundedGuardian.setGuardian(_guard, guardian_, maxFreeze);
    }

    function _sweep(address token) private {
        if (token == address(0)) ExitAgent.sweepNative(SAFE);
        else ExitAgent.sweepERC20(token, SAFE);
    }

    /// @dev Every blocked attempt takes one unit from the blocked limiter. The attempt that no longer fits trips
    ///      the circuit breaker and freezes the agent.
    function _block(bytes32 ref, address payee, uint256 amount, BlockReason reason) private returns (Outcome) {
        OneShotLedger.record(_receipts, ref, uint256(Outcome.Blocked));
        emit PaymentBlocked(ref, payee, amount, reason);
        uint64 nowTs = _now();
        if (!OutflowLimiter.tryConsume(_dailyBlocked, 1, nowTs)) {
            BoundedGuardian.freeze(_guard, address(this), AUTO_FREEZE, nowTs);
        }
        return Outcome.Blocked;
    }

    function _queue(bytes32 ref, address payee, uint96 amount, QueueReason reason) private returns (Outcome) {
        uint64 id = ++_lastPendingId;
        _openPending += 1;
        // A uint40 holds block times for about 34,000 years.
        // forge-lint: disable-next-line(unsafe-typecast)
        uint40 createdAt = uint40(block.timestamp);
        _pending[id] =
            Pending({payee: payee, amount: amount, ref: ref, createdAt: createdAt, status: PendingStatus.Open});
        OneShotLedger.record(_receipts, ref, uint256(Outcome.Queued) | uint256(id) << 8);
        emit PaymentQueued(ref, id, payee, amount, reason);
        return Outcome.Queued;
    }

    function _now() private view returns (uint64) {
        // forge-lint: disable-next-line(unsafe-typecast)
        return uint64(block.timestamp);
    }

    function _setShop(address shop, bool allowed) private {
        isShop[shop] = allowed;
        emit ShopSet(shop, allowed);
    }

    function _requireFromEntryPoint() internal view override {
        if (msg.sender != address(ENTRY_POINT)) revert NotEntryPoint();
    }
}
