// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IPqVerifier} from "./IPqVerifier.sol";

/// @notice Adapts an ML-DSA-65 verification precompile to IPqVerifier. Stub: not deployed, tested against a mock.
/// @dev The precompile takes abi.encode(publicKey, message, signature) and returns an ABI-encoded bool.
contract MlDsa65PrecompileAdapter is IPqVerifier {
    address public immutable PRECOMPILE;

    constructor(address precompile) {
        PRECOMPILE = precompile;
    }

    /// @dev A failed call, or return data that is not exactly an ABI-encoded true, counts as invalid.
    function verify(bytes calldata publicKey, bytes calldata message, bytes calldata signature)
        external
        view
        returns (bool valid, uint256 oneTimeIndex)
    {
        (bool ok, bytes memory result) = PRECOMPILE.staticcall(abi.encode(publicKey, message, signature));
        valid = ok && result.length == 32 && abi.decode(result, (uint256)) == 1;
        return (valid, type(uint256).max);
    }

    function capacity(bytes calldata) external pure returns (uint256) {
        return type(uint256).max;
    }

    function scheme() external pure returns (bytes32) {
        return "ML-DSA-65";
    }
}
