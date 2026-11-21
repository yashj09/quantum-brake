// SPDX-License-Identifier: GPL-3.0
pragma solidity 0.8.28;

import {Script, console} from "forge-std/Script.sol";
import {IEntryPoint} from "account-abstraction/interfaces/IEntryPoint.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {BrakeAccountFactory} from "../src/BrakeAccountFactory.sol";
import {IPqVerifier} from "../src/IPqVerifier.sol";
import {LmsVerifier} from "../src/LmsVerifier.sol";

/// @notice Deploys LmsVerifier and BrakeAccountFactory through the deterministic CREATE2 deployer, skipping any that
///         already exist. The addresses depend only on the salts, the bytecode and the EntryPoint and token addresses.
/// @dev Forge runs this Solidity before it sends any transaction, so the deployment record with transaction hashes
///      and blocks is written afterwards by packages/brake-sdk/scripts/deploy.ts.
contract Deploy is Script {
    address constant AEVUM_ENTRY_POINT = 0x0000000071727De22E5E9d8BAf0edAc6f37da032;
    address constant AEVUM_TUSD8 = 0x456569838f1d43009A91ebA4263147Afd7233483;
    bytes32 constant VERIFIER_SALT = keccak256("quantum-brake/LmsVerifier/v1");
    bytes32 constant FACTORY_SALT = keccak256("quantum-brake/BrakeAccountFactory/v1");

    function run() external returns (address verifier, bool verifierDeployed, address factory, bool factoryDeployed) {
        IEntryPoint entryPoint = IEntryPoint(vm.envOr("ENTRYPOINT", AEVUM_ENTRY_POINT));
        IERC20 token = IERC20(vm.envOr("TUSD8", AEVUM_TUSD8));
        require(address(entryPoint).code.length > 0, "Deploy: no EntryPoint code on this chain");
        require(address(token).code.length > 0, "Deploy: no token code on this chain");
        require(CREATE2_FACTORY.code.length > 0, "Deploy: no deterministic deployer on this chain");

        vm.startBroadcast();
        verifier = vm.computeCreate2Address(VERIFIER_SALT, keccak256(type(LmsVerifier).creationCode));
        verifierDeployed = verifier.code.length == 0;
        if (verifierDeployed) require(address(new LmsVerifier{salt: VERIFIER_SALT}()) == verifier);

        bytes memory factoryArgs = abi.encode(entryPoint, token, verifier);
        factory = vm.computeCreate2Address(
            FACTORY_SALT, keccak256(bytes.concat(type(BrakeAccountFactory).creationCode, factoryArgs))
        );
        factoryDeployed = factory.code.length == 0;
        if (factoryDeployed) {
            BrakeAccountFactory created =
                new BrakeAccountFactory{salt: FACTORY_SALT}(entryPoint, token, IPqVerifier(verifier));
            require(address(created) == factory);
        }
        vm.stopBroadcast();

        console.log(verifierDeployed ? "LmsVerifier deployed at" : "LmsVerifier already at", verifier);
        console.log(factoryDeployed ? "BrakeAccountFactory deployed at" : "BrakeAccountFactory already at", factory);
    }
}
