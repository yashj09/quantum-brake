// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

interface IExitToken {
    function balanceOf(address account) external view returns (uint256);
    function transfer(address to, uint256 amount) external returns (bool);
}

/// @notice Sends the calling contract's whole balance of one asset to a home address.
/// @dev The caller picks `home` and guards against reentrancy. Native currency is reported as token `address(0)`.
library ExitAgent {
    event SweptHome(address indexed token, address indexed home, uint256 amount);

    error TransferFailed(address token, address to, uint256 amount);
    error BalanceReadFailed(address token);

    function sweepERC20(address token, address home) internal returns (uint256 amount) {
        (bool ok, bytes memory returned) = token.staticcall(abi.encodeCall(IExitToken.balanceOf, (address(this))));
        if (!ok || returned.length != 32) revert BalanceReadFailed(token);
        amount = abi.decode(returned, (uint256));
        emit SweptHome(token, home, amount);
        if (amount != 0) safeTransfer(token, home, amount);
    }

    function sweepNative(address home) internal returns (uint256 amount) {
        amount = address(this).balance;
        emit SweptHome(address(0), home, amount);
        if (amount == 0) return 0;
        (bool ok,) = home.call{value: amount}("");
        if (!ok) revert TransferFailed(address(0), home, amount);
    }

    /// @dev Accepts a token that returns true and a token that returns nothing. A call to an address with no code
    ///      also succeeds and returns nothing, so that case needs the code check.
    function safeTransfer(address token, address to, uint256 amount) internal {
        (bool ok, bytes memory returned) = token.call(abi.encodeCall(IExitToken.transfer, (to, amount)));
        bool transferred = ok
            && (returned.length == 0
                    ? token.code.length != 0
                    : returned.length == 32 && abi.decode(returned, (uint256)) == 1);
        if (!transferred) revert TransferFailed(token, to, amount);
    }
}
