// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IPqVerifier} from "./IPqVerifier.sol";

/// @notice RFC 8554 LMS verification for exactly one parameter set: LMS_SHA256_M32_H10 with LMOTS_SHA256_N32_W4.
/// @dev Public key (56 bytes): u32 lmsType ‖ u32 otsType ‖ I[16] ‖ T1[32].
///      Signature (2,508 bytes): u32 q ‖ u32 otsType ‖ C[32] ‖ y[67][32] ‖ u32 lmsType ‖ path[10][32].
///      Safe inside ERC-4337 validation (ERC-7562): no storage, no environment opcodes, and `gas()` appears only as
///      the gas argument of a STATICCALL to the SHA-256 precompile. It never reverts on any input bytes.
contract LmsVerifier is IPqVerifier {
    uint256 private constant LMS_SHA256_M32_H10 = 0x00000006;
    uint256 private constant LMOTS_SHA256_N32_W4 = 0x00000003;
    uint256 private constant LEAVES = 1024;
    uint256 private constant PUBLIC_KEY_BYTES = 56;
    uint256 private constant SIGNATURE_BYTES = 2508;
    uint256 private constant INVALID = type(uint256).max;

    function verify(bytes calldata publicKey, bytes calldata message, bytes calldata signature)
        external
        view
        returns (bool valid, uint256 oneTimeIndex)
    {
        if (!_isPublicKey(publicKey) || signature.length != SIGNATURE_BYTES) return (false, INVALID);
        uint256 q = uint32(bytes4(signature[0:4]));
        if (
            q >= LEAVES || uint32(bytes4(signature[4:8])) != LMOTS_SHA256_N32_W4
                || uint32(bytes4(signature[2184:2188])) != LMS_SHA256_M32_H10
        ) return (false, INVALID);

        (bool ok, bytes32 root) = _candidateRoot(publicKey, message, signature, q);
        if (ok && root == bytes32(publicKey[24:56])) return (true, q);
        return (false, INVALID);
    }

    /// @return 1,024 for a well-formed H10 public key, 0 for bytes that are not one.
    function capacity(bytes calldata publicKey) external pure returns (uint256) {
        return _isPublicKey(publicKey) ? LEAVES : 0;
    }

    function scheme() external pure returns (bytes32) {
        return "LMS_SHA256_M32_H10/LMOTS_N32_W4";
    }

    function _isPublicKey(bytes calldata publicKey) private pure returns (bool) {
        return publicKey.length == PUBLIC_KEY_BYTES && uint32(bytes4(publicKey[0:4])) == LMS_SHA256_M32_H10
            && uint32(bytes4(publicKey[4:8])) == LMOTS_SHA256_N32_W4;
    }

    /// @dev RFC 8554 Algorithms 4b and 6a. Runs every hash regardless of the bytes, so gas depends only on the digits.
    ///      `ok` is false only if a precompile call failed.
    function _candidateRoot(bytes calldata publicKey, bytes calldata message, bytes calldata signature, uint256 q)
        private
        view
        returns (bool ok, bytes32 root)
    {
        assembly ("memory-safe") {
            // Every hash input starts with I ‖ u32 ‖ u16, so it is built as one left-aligned word.
            let iTop := shl(128, shr(128, calldataload(add(publicKey.offset, 8))))
            let iq := or(iTop, shl(96, q))
            // chainBuf: I ‖ q ‖ u16 i ‖ u8 j ‖ tmp[32], 55 bytes. The precompile writes each step back over tmp.
            let chainBuf := mload(0x40)
            // kBuf: I ‖ q ‖ D_PBLC ‖ z[0..66], 2,166 bytes. Reused for the leaf and interior node inputs.
            let kBuf := add(chainBuf, 0x40)
            // qBuf: I ‖ q ‖ D_MESG ‖ C ‖ message.
            let qBuf := add(kBuf, 0x880)
            ok := 1

            mstore(qBuf, or(iq, shl(80, 0x8181)))
            calldatacopy(add(qBuf, 22), add(signature.offset, 8), 32)
            calldatacopy(add(qBuf, 54), message.offset, message.length)
            ok := and(ok, staticcall(gas(), 0x02, qBuf, add(54, message.length), 0x00, 0x20))
            let digest := mload(0x00)

            let checksum := 0
            for { let shift := 0 } lt(shift, 256) { shift := add(shift, 4) } {
                checksum := add(checksum, sub(15, and(shr(shift, digest), 15)))
            }

            mstore(kBuf, or(iq, shl(80, 0x8080)))
            for { let i := 0 } lt(i, 67) { i := add(i, 1) } {
                let a := and(shr(sub(252, shl(2, i)), digest), 15)
                // Digits 64..66 are the nibbles of checksum << 4 read as a u16, i.e. the 12-bit checksum itself.
                if gt(i, 63) { a := and(shr(sub(264, shl(2, i)), checksum), 15) }

                mstore(chainBuf, or(iq, shl(80, i)))
                mstore(add(chainBuf, 23), calldataload(add(signature.offset, add(40, shl(5, i)))))
                for { let j := a } lt(j, 15) { j := add(j, 1) } {
                    mstore8(add(chainBuf, 22), j)
                    ok := and(ok, staticcall(gas(), 0x02, chainBuf, 55, add(chainBuf, 23), 0x20))
                }
                mstore(add(kBuf, add(22, shl(5, i))), mload(add(chainBuf, 23)))
            }
            ok := and(ok, staticcall(gas(), 0x02, kBuf, 2166, 0x00, 0x20))

            let r := add(1024, q)
            mstore(kBuf, or(iTop, or(shl(96, r), shl(80, 0x8282))))
            mstore(add(kBuf, 22), mload(0x00))
            ok := and(ok, staticcall(gas(), 0x02, kBuf, 54, 0x00, 0x20))

            let path := add(signature.offset, 2188)
            for { let level := 0 } lt(level, 10) { level := add(level, 1) } {
                let node := mload(0x00)
                let sibling := calldataload(add(path, shl(5, level)))
                mstore(kBuf, or(iTop, or(shl(96, shr(1, r)), shl(80, 0x8383))))
                switch and(r, 1)
                case 0 {
                    mstore(add(kBuf, 22), node)
                    mstore(add(kBuf, 54), sibling)
                }
                default {
                    mstore(add(kBuf, 22), sibling)
                    mstore(add(kBuf, 54), node)
                }
                ok := and(ok, staticcall(gas(), 0x02, kBuf, 86, 0x00, 0x20))
                r := shr(1, r)
            }
            root := mload(0x00)
        }
    }
}
