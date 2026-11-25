// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IPqVerifier} from "../../src/IPqVerifier.sol";

/// A stateful one-time scheme reduced to its interface: a signature names its leaf q and is valid only for the exact
/// (publicKey, message) pair it was made for. Lets a test sign from any leaf without an LMS key.
contract ToyPqVerifier is IPqVerifier {
    function toySign(bytes memory publicKey, bytes memory message, uint256 q) public pure returns (bytes memory) {
        return abi.encode(keccak256(abi.encode(publicKey, message, q)), q);
    }

    function verify(bytes calldata publicKey, bytes calldata message, bytes calldata signature)
        external
        pure
        returns (bool valid, uint256 oneTimeIndex)
    {
        if (signature.length != 64) return (false, type(uint256).max);
        (, uint256 q) = abi.decode(signature, (bytes32, uint256));
        if (keccak256(signature) != keccak256(toySign(publicKey, message, q))) return (false, type(uint256).max);
        return (true, q);
    }

    function capacity(bytes calldata) external pure returns (uint256) {
        return 1024;
    }

    function scheme() external pure returns (bytes32) {
        return "toy";
    }
}
