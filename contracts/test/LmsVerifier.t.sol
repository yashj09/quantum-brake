// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test, console} from "forge-std/Test.sol";
import {LmsVerifier} from "../src/LmsVerifier.sol";

struct Vector {
    bytes message;
    string name;
    bytes publicKey;
    uint256 q;
    bytes signature;
    bool valid;
}

contract LmsVerifierTest is Test {
    uint256 constant INVALID = type(uint256).max;
    string constant VECTOR_TYPE =
        "Vector(bytes message,string name,bytes publicKey,uint256 q,bytes signature,bool valid)";

    LmsVerifier verifier;
    Vector base;

    function setUp() public {
        verifier = new LmsVerifier();
        Vector[] memory ts = load("ts-signer.json");
        base = ts[ts.length - 1];
    }

    /// Typed parse, because untyped vm.parseJson turns a 32-byte hex message into bytes32.
    function load(string memory file) internal view returns (Vector[] memory) {
        string memory json = vm.readFile(string.concat(vm.projectRoot(), "/test/vectors/", file));
        return abi.decode(vm.parseJsonTypeArray(json, "$", VECTOR_TYPE), (Vector[]));
    }

    function assertVerifiesAll(string memory file) internal view {
        Vector[] memory vectors = load(file);
        assertGt(vectors.length, 0, file);
        for (uint256 k = 0; k < vectors.length; k++) {
            Vector memory v = vectors[k];
            assertTrue(v.valid, v.name);
            (bool valid, uint256 q) = verifier.verify(v.publicKey, v.message, v.signature);
            assertTrue(valid, v.name);
            assertEq(q, v.q, v.name);
        }
    }

    function test_rfc8554TestCase2Verifies() public view {
        assertVerifiesAll("rfc8554-tc2.json");
    }

    function test_pyhsslmsVectorsVerify() public view {
        assertVerifiesAll("pyhsslms.json");
    }

    function test_tsSignerVectorsVerify() public view {
        assertVerifiesAll("ts-signer.json");
    }

    function test_worstCaseVectorVerifies() public view {
        assertVerifiesAll("worst-case.json");
    }

    /// Spike A gate: the costliest signature found must verify in at most 400,000 gas of execution.
    function test_verifyGasStaysWithinTheSpikeABudget() public view {
        Vector[] memory pyhsslms = load("pyhsslms.json");
        Vector[] memory ts = load("ts-signer.json");
        uint256[] memory gas = new uint256[](pyhsslms.length + ts.length);
        for (uint256 k = 0; k < pyhsslms.length; k++) {
            gas[k] = verifyGas(pyhsslms[k]);
        }
        for (uint256 k = 0; k < ts.length; k++) {
            gas[pyhsslms.length + k] = verifyGas(ts[k]);
        }
        sort(gas);
        uint256 median = (gas[gas.length / 2 - 1] + gas[gas.length / 2]) / 2;

        Vector memory worst = load("worst-case.json")[0];
        uint256 worstGas = verifyGas(worst);
        bytes memory callData = abi.encodeCall(LmsVerifier.verify, (worst.publicKey, worst.message, worst.signature));

        console.log("valid vectors", gas.length);
        console.log("execution gas min", gas[0]);
        console.log("execution gas median", median);
        console.log("execution gas max", gas[gas.length - 1]);
        console.log("execution gas worst case", worstGas);
        console.log("calldata gas, public key + signature", calldataGas(bytes.concat(worst.publicKey, worst.signature)));
        console.log("calldata gas, verify() call", calldataGas(callData), callData.length);

        assertGe(worstGas, gas[gas.length - 1], "the worst-case vector should cost the most");
        assertLe(worstGas, 400_000, "Spike A gate");
    }

    function test_negativeVectorsAreRejected() public view {
        Vector[] memory vectors = load("negative.json");
        assertEq(vectors.length, 48);
        for (uint256 k = 0; k < vectors.length; k++) {
            Vector memory v = vectors[k];
            assertFalse(v.valid, v.name);
            (bool valid, uint256 q) = verifier.verify(v.publicKey, v.message, v.signature);
            assertFalse(valid, v.name);
            assertEq(q, INVALID, v.name);
        }
    }

    function testFuzz_arbitraryBytesAreRejected(bytes calldata publicKey, bytes calldata message, bytes calldata signature)
        public
        view
    {
        (bool valid, uint256 q) = verifier.verify(publicKey, message, signature);
        assertFalse(valid);
        assertEq(q, INVALID);
    }

    /// Random keys and signatures with valid headers reach the full hash computation instead of the length checks.
    function testFuzz_wellFormedRandomSignaturesAreRejected(bytes32 seed, uint256 leaf, bytes calldata message)
        public
        view
    {
        leaf = bound(leaf, 0, 1023);
        bytes memory publicKey = abi.encodePacked(uint32(6), uint32(3), bytes16(seed), keccak256(abi.encode(seed)));
        bytes memory signature = abi.encodePacked(uint32(leaf), uint32(3), randomBytes(seed, 2176));
        signature = abi.encodePacked(signature, uint32(6), randomBytes(keccak256(abi.encode(seed)), 320));
        assertEq(signature.length, 2508);

        (bool valid, uint256 q) = verifier.verify(publicKey, message, signature);
        assertFalse(valid);
        assertEq(q, INVALID);
    }

    function testFuzz_anySingleByteFlipInvalidates(uint256 index, uint8 mask) public view {
        index = bound(index, 0, base.signature.length - 1);
        mask = uint8(bound(mask, 1, 255));
        bytes memory signature = base.signature;
        signature[index] ^= bytes1(mask);

        (bool valid, uint256 q) = verifier.verify(base.publicKey, base.message, signature);
        assertFalse(valid);
        assertEq(q, INVALID);
    }

    function test_baseVectorVerifiesBeforeMutation() public view {
        (bool valid, uint256 q) = verifier.verify(base.publicKey, base.message, base.signature);
        assertTrue(valid);
        assertEq(q, 1023);
    }

    function test_capacityIs1024ForAnH10Key() public view {
        assertEq(verifier.capacity(base.publicKey), 1024);
        assertEq(verifier.capacity(hex"00"), 0);
    }

    function test_schemeIsAFixedTag() public view {
        assertEq(verifier.scheme(), bytes32("LMS_SHA256_M32_H10/LMOTS_N32_W4"));
    }

    function verifyGas(Vector memory v) internal view returns (uint256) {
        (bool valid,) = verifier.verify(v.publicKey, v.message, v.signature);
        assertTrue(valid, v.name);
        return vm.lastFrameGas().gasTotalUsed;
    }

    function calldataGas(bytes memory data) internal pure returns (uint256 total) {
        for (uint256 k = 0; k < data.length; k++) {
            total += data[k] == 0 ? 4 : 16;
        }
    }

    function sort(uint256[] memory xs) internal pure {
        for (uint256 k = 1; k < xs.length; k++) {
            for (uint256 m = k; m > 0 && xs[m - 1] > xs[m]; m--) {
                (xs[m - 1], xs[m]) = (xs[m], xs[m - 1]);
            }
        }
    }

    function randomBytes(bytes32 seed, uint256 length) internal pure returns (bytes memory out) {
        for (uint256 k = 0; out.length < length; k++) {
            out = abi.encodePacked(out, keccak256(abi.encode(seed, k)));
        }
        assembly ("memory-safe") {
            mstore(out, length)
        }
    }
}
