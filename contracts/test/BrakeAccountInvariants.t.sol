// SPDX-License-Identifier: GPL-3.0
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {Vm} from "forge-std/Vm.sol";
import {IEntryPoint} from "account-abstraction/interfaces/IEntryPoint.sol";
import {PackedUserOperation} from "account-abstraction/interfaces/PackedUserOperation.sol";
import {BrakeAccount} from "../src/BrakeAccount.sol";
import {BoundedGuardian} from "../src/controls/BoundedGuardian.sol";
import {ExitAgent} from "../src/controls/ExitAgent.sol";
import {MockERC20} from "./mocks/MockERC20.sol";
import {ToyOwnerTestBase} from "./ToyOwnerTestBase.sol";

/// Drives one account through the real EntryPoint with random agent, guardian and owner actions and random waits.
/// It keeps a ghost ledger built only from the logs of calls that did not revert, and records the first rule that
/// an observed token transfer, payment or freeze breaks.
contract AccountHandler is ToyOwnerTestBase {
    struct Spend {
        uint256 at;
        uint256 amount;
        uint256 dailyCap;
    }

    struct GhostPending {
        address payee;
        uint256 amount;
        uint256 createdAt;
        bool open;
    }

    address public stranger = makeAddr("stranger");
    address public shopC = makeAddr("third shop");
    address[4] payees;

    uint256 public nowTs = T0;
    string public violation;

    Spend[] public spends;
    mapping(uint256 id => GhostPending) public pendings;
    uint256 public lastPendingId;
    mapping(address => bool) public ghostShop;
    uint256 public ghostPerPaymentCap;
    uint256 public ghostDailyCap;
    uint256 public funded;
    uint256 public transferredOut;
    uint256 public sweptToSafe;
    uint256 refs;

    uint256 public paid;
    uint256 public queued;
    uint256 public blocked;
    uint256 public blockedWhileFrozen;
    uint256 public approved;
    uint256 public freezes;
    uint256 public ghostOpenPending;

    constructor() {
        vm.deal(address(this), 100 ether);
        setUp();
        funded = FUNDING;
        payees = [shopA, shopB, shopC, stranger];
        _run(ownerOp(addBothShops()), false);
    }

    function agentPay(uint256 payeeSeed, uint256 amount) external {
        _run(payOp(payees[payeeSeed % 4], bound(amount, 0, 8e6), bytes32(++refs)), false);
    }

    /// A payment the policy should let through, so that runs reach the daily limit instead of mostly blocking.
    function agentPayAShop(uint256 payeeSeed, uint256 amount) external {
        for (uint256 i = 0; i < 3; i++) {
            address payee = payees[(payeeSeed + i) % 3];
            if (!ghostShop[payee]) continue;
            amount = bound(amount, ghostPerPaymentCap / 2, ghostPerPaymentCap);
            return _run(payOp(payee, amount, bytes32(++refs)), false);
        }
    }

    function agentPayWithAUsedRef(uint256 payeeSeed, uint256 amount, uint256 refSeed) external {
        if (refs == 0) return;
        _run(payOp(payees[payeeSeed % 4], bound(amount, 1, 5e6), bytes32(1 + refSeed % refs)), false);
    }

    function guardianFreezeThenPay(uint32 duration, uint256 payeeSeed, uint256 amount) external {
        vm.warp(nowTs);
        PackedUserOperation[] memory ops = new PackedUserOperation[](2);
        ops[0] = guardianOp(freezeCall(uint32(bound(duration, 1, 6 hours))));
        ops[1] = payOp(payees[payeeSeed % 2], bound(amount, 1, 5e6), bytes32(++refs));
        _runOps(ops, false);
    }

    function guardianFreeze(uint32 duration, bool direct) external {
        duration = duration % 16 == 0 ? GUARDIAN_MAX_FREEZE + 1 : uint32(bound(duration, 0, 12 hours));
        if (!direct) return _run(guardianOp(freezeCall(duration)), false);
        vm.warp(nowTs);
        uint64 frozenBefore = account.guardian().frozenUntil;
        vm.recordLogs();
        vm.prank(guardian);
        try account.freeze(duration) {
            _audit(vm.getRecordedLogs(), frozenBefore);
        } catch {
            vm.getRecordedLogs();
        }
        _checkFreezeNotShortened(frozenBefore);
    }

    function sweepOrFund(uint256 seed) external {
        if (seed % 8 == 0) _run(guardianOp(sweepCall(address(token))), false);
        if (seed % 8 == 1) _run(ownerOp(abi.encodeCall(BrakeAccount.ownerSweep, (address(token)))), false);
        uint256 amount = bound(seed, 50e6, 200e6);
        mockToken.mint(address(account), amount);
        funded += amount;
    }

    function ownerSetAllowance(uint96 perPaymentCap, uint96 dailyCap, uint8 maxBlockedPerDay, uint8 shopMask) external {
        BrakeAccount.Allowance memory a = defaultAllowance();
        a.perPaymentCap = uint96(bound(perPaymentCap, 1, 6e6));
        a.dailyCap = uint96(bound(dailyCap, a.perPaymentCap, 4 * uint256(a.perPaymentCap)));
        a.maxBlockedPerDay = uint8(bound(maxBlockedPerDay, 0, 40));

        uint256 adds = 0;
        for (uint256 i = 0; i < 3; i++) {
            if (shopMask >> i & 1 == 1) adds++;
        }
        address[] memory add = new address[](adds);
        address[] memory remove = new address[](3 - adds);
        (uint256 added, uint256 removed) = (0, 0);
        for (uint256 i = 0; i < 3; i++) {
            if (shopMask >> i & 1 == 1) add[added++] = payees[i];
            else remove[removed++] = payees[i];
        }
        _run(ownerOp(setAllowanceCall(a, add, remove)), false);
    }

    function ownerApprove(uint256 idSeed, bool tamper) external {
        if (lastPendingId == 0) return;
        uint256 id = 1 + idSeed % lastPendingId;
        GhostPending memory pending = pendings[id];
        uint256 amount = tamper ? pending.amount + 1 : pending.amount;
        _run(ownerOp(abi.encodeCall(BrakeAccount.approvePending, (id, pending.payee, amount))), false);
    }

    function ownerDecline(uint256 idSeed) external {
        if (lastPendingId == 0) return;
        _run(ownerOp(abi.encodeCall(BrakeAccount.declinePending, (1 + idSeed % lastPendingId))), false);
    }

    function ownerUnfreeze() external {
        _run(ownerOp(abi.encodeCall(BrakeAccount.unfreeze, ())), true);
    }

    function wait(uint256 secs) external {
        nowTs += bound(secs, 0, 1 hours);
    }

    /// Lands near the edge of the rolling window, where yesterday's payments are about to stop counting.
    function waitAlmostADay(uint256 secs) external {
        nowTs += bound(secs, 23 hours, 24 hours);
    }

    function waitLong(uint256 secs) external {
        nowTs += bound(secs, 1 days, 3 days);
    }

    function spendCount() external view returns (uint256) {
        return spends.length;
    }

    function balanceOf(address who) external view returns (uint256) {
        return token.balanceOf(who);
    }

    function accountAddress() external view returns (address) {
        return address(account);
    }

    function safeAddress() external view returns (address) {
        return safe;
    }

    function openPendingCount() external view returns (uint256) {
        return account.openPendingCount();
    }

    function _run(PackedUserOperation memory op, bool mayShortenFreeze) internal {
        PackedUserOperation[] memory ops = new PackedUserOperation[](1);
        ops[0] = op;
        _runOps(ops, mayShortenFreeze);
    }

    function _runOps(PackedUserOperation[] memory ops, bool mayShortenFreeze) internal {
        vm.warp(nowTs);
        uint64 frozenBefore = account.guardian().frozenUntil;
        vm.recordLogs();
        try entryPoint.handleOps(ops, bundler) {
            _audit(vm.getRecordedLogs(), frozenBefore);
        } catch {
            vm.getRecordedLogs();
        }
        if (!mayShortenFreeze) _checkFreezeNotShortened(frozenBefore);
    }

    function _checkFreezeNotShortened(uint64 frozenBefore) internal {
        if (account.guardian().frozenUntil < frozenBefore) _violate("INV6: a freeze was shortened without unfreeze");
    }

    function _violate(string memory what) internal {
        if (bytes(violation).length == 0) violation = what;
    }

    /// A UserOp whose execution reverted leaves its logs behind in the recording, so the logs between two
    /// UserOperationEvents are dropped when the second one reports failure.
    function _audit(Vm.Log[] memory logs, uint64 frozenBefore) internal {
        bool[] memory reverted = new bool[](logs.length);
        uint256 segmentStart = 0;
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].emitter != address(entryPoint)) continue;
            if (logs[i].topics[0] == IEntryPoint.BeforeExecution.selector) segmentStart = i + 1;
            if (logs[i].topics[0] != IEntryPoint.UserOperationEvent.selector) continue;
            (, bool success,,) = abi.decode(logs[i].data, (uint256, bool, uint256, uint256));
            for (uint256 j = segmentStart; !success && j < i; j++) {
                reverted[j] = true;
            }
            segmentStart = i + 1;
        }

        bool frozen = nowTs < frozenBefore;
        bool transferDue = false;
        address dueTo;
        uint256 dueAmount;
        uint256 approvedId = 0;

        for (uint256 i = 0; i < logs.length; i++) {
            if (reverted[i]) continue;
            Vm.Log memory log = logs[i];
            bytes32 topic = log.topics[0];

            if (log.emitter == address(token)) {
                if (
                    topic != MockERC20.Transfer.selector || address(uint160(uint256(log.topics[1]))) != address(account)
                ) {
                    continue;
                }
                address to = address(uint160(uint256(log.topics[2])));
                uint256 value = abi.decode(log.data, (uint256));
                if (!transferDue || to != dueTo || value != dueAmount) {
                    _violate("INV5: tokens left the account without a payment, an approval or a sweep");
                }
                transferDue = false;
                transferredOut += value;
                if (to == safe) sweptToSafe += value;
                continue;
            }
            if (log.emitter != address(account)) continue;

            if (topic == BrakeAccount.PaymentPaid.selector) {
                address payee = address(uint160(uint256(log.topics[2])));
                (uint256 amount, bool byOwner) = abi.decode(log.data, (uint256, bool));
                if (byOwner) {
                    GhostPending memory pending = pendings[approvedId];
                    if (approvedId == 0 || pending.payee != payee || pending.amount != amount) {
                        _violate("INV5: an owner payment does not match the queued entry it approved");
                    }
                    approvedId = 0;
                    approved++;
                } else {
                    if (frozen) _violate("INV4: the agent paid while frozen");
                    if (!ghostShop[payee]) _violate("INV2: the agent paid an address off the shop list");
                    if (amount > ghostPerPaymentCap) _violate("INV2: the agent paid more than the per-payment cap");
                    spends.push(Spend({at: nowTs, amount: amount, dailyCap: ghostDailyCap}));
                    paid++;
                }
                (transferDue, dueTo, dueAmount) = (true, payee, amount);
            } else if (topic == BrakeAccount.PaymentQueued.selector) {
                (uint256 amount,) = abi.decode(log.data, (uint256, uint8));
                lastPendingId = uint256(log.topics[2]);
                pendings[lastPendingId] = GhostPending({
                    payee: address(uint160(uint256(log.topics[3]))), amount: amount, createdAt: nowTs, open: true
                });
                queued++;
                ghostOpenPending++;
            } else if (topic == BrakeAccount.PaymentBlocked.selector) {
                (, uint8 reason) = abi.decode(log.data, (uint256, uint8));
                blocked++;
                if (reason == uint8(BrakeAccount.BlockReason.Frozen)) blockedWhileFrozen++;
            } else if (topic == BrakeAccount.PendingApproved.selector) {
                approvedId = uint256(log.topics[1]);
                GhostPending storage pending = pendings[approvedId];
                if (!pending.open || nowTs - pending.createdAt >= 7 days) {
                    _violate("INV5: an entry that was not open, or was expired, got approved");
                }
                pending.open = false;
                ghostOpenPending--;
            } else if (topic == BrakeAccount.PendingDeclined.selector) {
                pendings[uint256(log.topics[1])].open = false;
                ghostOpenPending--;
            } else if (topic == ExitAgent.SweptHome.selector) {
                address home = address(uint160(uint256(log.topics[2])));
                uint256 amount = abi.decode(log.data, (uint256));
                if (home != safe) _violate("INV5: a sweep went somewhere other than the safe");
                if (address(uint160(uint256(log.topics[1]))) == address(token) && amount != 0) {
                    (transferDue, dueTo, dueAmount) = (true, home, amount);
                }
            } else if (topic == BoundedGuardian.Frozen.selector) {
                frozen = nowTs < abi.decode(log.data, (uint64));
                freezes++;
            } else if (topic == BoundedGuardian.Unfrozen.selector) {
                frozen = false;
            } else if (topic == BrakeAccount.AllowanceSet.selector) {
                BrakeAccount.Allowance memory a = abi.decode(log.data, (BrakeAccount.Allowance));
                (ghostPerPaymentCap, ghostDailyCap) = (a.perPaymentCap, a.dailyCap);
            } else if (topic == BrakeAccount.ShopSet.selector) {
                ghostShop[address(uint160(uint256(log.topics[1])))] = abi.decode(log.data, (bool));
            }
        }
        if (transferDue) _violate("a payment or sweep was reported but no tokens moved");
    }
}

contract BrakeAccountInvariantTest is Test {
    AccountHandler handler;

    function setUp() public {
        handler = new AccountHandler();
        // The handler inherits the test base, whose public setUp must stay out of the fuzzer's reach.
        bytes4[] memory actions = new bytes4[](13);
        actions[0] = AccountHandler.agentPay.selector;
        actions[1] = AccountHandler.agentPayAShop.selector;
        actions[2] = AccountHandler.agentPayWithAUsedRef.selector;
        actions[3] = AccountHandler.guardianFreezeThenPay.selector;
        actions[4] = AccountHandler.guardianFreeze.selector;
        actions[5] = AccountHandler.sweepOrFund.selector;
        actions[6] = AccountHandler.ownerSetAllowance.selector;
        actions[7] = AccountHandler.ownerApprove.selector;
        actions[8] = AccountHandler.ownerDecline.selector;
        actions[9] = AccountHandler.ownerUnfreeze.selector;
        actions[10] = AccountHandler.wait.selector;
        actions[11] = AccountHandler.waitAlmostADay.selector;
        actions[12] = AccountHandler.waitLong.selector;
        targetContract(address(handler));
        targetSelector(FuzzSelector({addr: address(handler), selectors: actions}));
    }

    /// The invariants mean nothing if the handler's ledger sees no payments, so this drives one of each outcome
    /// through it and checks that the ledger counted them.
    function test_theHandlersLedgerSeesEveryOutcome() public {
        handler.agentPay(0, 1e6);
        handler.agentPay(3, 1e6);
        handler.agentPay(1, 7e6);
        handler.ownerApprove(0, true);
        assertEq(handler.approved(), 0, "a tampered approval pays nothing");
        handler.ownerApprove(0, false);
        handler.guardianFreezeThenPay(1 days, 0, 1e6);
        handler.agentPay(0, 1e6);
        handler.sweepOrFund(8);

        assertEq(handler.paid(), 1);
        assertEq(handler.blocked(), 2);
        assertEq(handler.blockedWhileFrozen(), 1);
        assertEq(handler.queued(), 1);
        assertEq(handler.approved(), 1);
        assertEq(handler.freezes(), 1);
        assertEq(handler.spendCount(), 1);
        assertEq(handler.transferredOut(), 1_000e6, "1 paid, 7 approved, the rest swept");
        assertEq(handler.sweptToSafe(), 992e6);
        assertGe(handler.balanceOf(handler.accountAddress()), 50e6, "the handler refunds the account after a sweep");
        assertEq(handler.violation(), "");
    }

    /// INV2, INV4, INV5 and INV6 are judged at the moment of each payment, transfer and freeze, where the handler
    /// still knows the shop list, the caps and the freeze in force.
    function invariant_everyObservedPaymentTransferAndFreezeFollowedTheRules() public view {
        assertEq(handler.violation(), "");
    }

    /// INV1. A window's sum peaks at a payment, so checking the window that ends at each payment covers them all.
    function invariant_agentPaymentsInAny24HoursStayWithinTheDailyCap() public view {
        uint256 n = handler.spendCount();
        for (uint256 end = 0; end < n; end++) {
            (uint256 endAt,, uint256 dailyCap) = handler.spends(end);
            uint256 inWindow = 0;
            for (uint256 j = 0; j <= end; j++) {
                (uint256 at, uint256 amount,) = handler.spends(j);
                if (endAt - at <= 24 hours) inWindow += amount;
            }
            assertLe(inWindow, dailyCap);
        }
    }

    /// INV5 from the balances: everything that left is accounted for, and the one address that is never a shop,
    /// a queued payee or the safe holds nothing.
    function invariant_tokensOnlyLeaveThroughPaymentsApprovalsAndSweeps() public view {
        assertEq(handler.balanceOf(handler.accountAddress()), handler.funded() - handler.transferredOut());
        assertEq(handler.balanceOf(handler.stranger()), 0);
        assertEq(handler.balanceOf(handler.safeAddress()), handler.sweptToSafe());
    }

    function invariant_theLedgerAndTheAccountAgreeOnTheOpenQueue() public view {
        assertEq(handler.openPendingCount(), handler.ghostOpenPending());
    }
}
