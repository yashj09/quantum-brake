// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {ExitAgent} from "../../src/controls/ExitAgent.sol";
import {MockERC20} from "../mocks/MockERC20.sol";

contract ExitHarness {
    receive() external payable {}

    function sweepERC20(address token, address home) external returns (uint256) {
        return ExitAgent.sweepERC20(token, home);
    }

    function sweepNative(address home) external returns (uint256) {
        return ExitAgent.sweepNative(home);
    }

    function safeTransfer(address token, address to, uint256 amount) external {
        ExitAgent.safeTransfer(token, to, amount);
    }
}

/// USDT-style: `transfer` returns nothing.
contract NoReturnToken {
    mapping(address account => uint256) public balanceOf;

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
    }

    function transfer(address to, uint256 amount) external {
        balanceOf[msg.sender] -= amount;
        balanceOf[to] += amount;
    }
}

contract FalseReturnToken {
    function balanceOf(address) external pure returns (uint256) {
        return 5;
    }

    function transfer(address, uint256) external pure returns (bool) {
        return false;
    }
}

contract RejectsEther {}

contract ExitAgentTest is Test {
    ExitHarness exit;
    MockERC20 token;
    address home = makeAddr("home");

    function setUp() public {
        exit = new ExitHarness();
        token = new MockERC20();
    }

    function test_sweepERC20SendsTheWholeBalanceHome() public {
        token.mint(address(exit), 12e6);

        vm.expectEmit(address(exit));
        emit ExitAgent.SweptHome(address(token), home, 12e6);
        assertEq(exit.sweepERC20(address(token), home), 12e6);

        assertEq(token.balanceOf(home), 12e6);
        assertEq(token.balanceOf(address(exit)), 0);
    }

    function test_sweepERC20OfAnEmptyBalanceMakesNoTransfer() public {
        token.setPaused(true);
        vm.expectEmit(address(exit));
        emit ExitAgent.SweptHome(address(token), home, 0);
        assertEq(exit.sweepERC20(address(token), home), 0, "a paused token would revert a transfer");
    }

    function test_sweepERC20AcceptsATokenThatReturnsNothing() public {
        NoReturnToken usdt = new NoReturnToken();
        usdt.mint(address(exit), 9);
        assertEq(exit.sweepERC20(address(usdt), home), 9);
        assertEq(usdt.balanceOf(home), 9);
    }

    function test_sweepERC20RevertsWhenTheTransferReturnsFalseOrReverts() public {
        address falsy = address(new FalseReturnToken());
        vm.expectRevert(abi.encodeWithSelector(ExitAgent.TransferFailed.selector, falsy, home, 5));
        exit.sweepERC20(falsy, home);

        token.mint(address(exit), 12e6);
        token.setPaused(true);
        vm.expectRevert(abi.encodeWithSelector(ExitAgent.TransferFailed.selector, address(token), home, 12e6));
        exit.sweepERC20(address(token), home);
        assertEq(token.balanceOf(address(exit)), 12e6);
    }

    function test_sweepERC20RevertsWhenTheBalanceCannotBeRead() public {
        address noCode = makeAddr("no code");
        vm.expectRevert(abi.encodeWithSelector(ExitAgent.BalanceReadFailed.selector, noCode));
        exit.sweepERC20(noCode, home);

        vm.expectRevert(abi.encodeWithSelector(ExitAgent.BalanceReadFailed.selector, address(exit)));
        exit.sweepERC20(address(exit), home);
    }

    function test_safeTransferRejectsAnAddressWithNoCode() public {
        address noCode = makeAddr("no code");
        vm.expectRevert(abi.encodeWithSelector(ExitAgent.TransferFailed.selector, noCode, home, 1));
        exit.safeTransfer(noCode, home, 1);
    }

    function test_sweepNativeSendsTheWholeBalanceHome() public {
        vm.deal(address(exit), 3 ether);

        vm.expectEmit(address(exit));
        emit ExitAgent.SweptHome(address(0), home, 3 ether);
        assertEq(exit.sweepNative(home), 3 ether);

        assertEq(home.balance, 3 ether);
        assertEq(address(exit).balance, 0);
        assertEq(exit.sweepNative(home), 0);
    }

    function test_sweepNativeRevertsWhenHomeRejectsTheTransfer() public {
        address rejecting = address(new RejectsEther());
        vm.deal(address(exit), 1 ether);
        vm.expectRevert(abi.encodeWithSelector(ExitAgent.TransferFailed.selector, address(0), rejecting, 1 ether));
        exit.sweepNative(rejecting);
        assertEq(address(exit).balance, 1 ether);
    }
}
