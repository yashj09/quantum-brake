// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @notice A post-quantum signature verifier that an account calls during ERC-4337 validation.
interface IPqVerifier {
    /// @param publicKey The scheme's encoded public key.
    /// @param message The signed bytes.
    /// @param signature The scheme's encoded signature.
    /// @return valid True only if `signature` is a valid signature of `message` under `publicKey`.
    /// @return oneTimeIndex For a stateful scheme, the leaf that signed when `valid`. `type(uint256).max` when
    ///         invalid, and always for a stateless scheme.
    function verify(bytes calldata publicKey, bytes calldata message, bytes calldata signature)
        external
        view
        returns (bool valid, uint256 oneTimeIndex);

    /// @return The number of signatures `publicKey` can make, or `type(uint256).max` for a stateless scheme.
    function capacity(bytes calldata publicKey) external pure returns (uint256);

    /// @return A fixed tag naming the scheme and its parameter set.
    function scheme() external pure returns (bytes32);
}
