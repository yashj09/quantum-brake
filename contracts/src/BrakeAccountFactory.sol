// SPDX-License-Identifier: GPL-3.0
pragma solidity 0.8.28;

import {IEntryPoint} from "account-abstraction/interfaces/IEntryPoint.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Create2} from "@openzeppelin/contracts/utils/Create2.sol";
import {BrakeAccount} from "./BrakeAccount.sol";
import {IPqVerifier} from "./IPqVerifier.sol";

/// @notice Deploys one BrakeAccount per (owner key, safe, guardian, guardian bound, salt) at a CREATE2 address known
///         before deployment.
contract BrakeAccountFactory {
    IEntryPoint public immutable ENTRY_POINT;
    IERC20 public immutable TOKEN;
    IPqVerifier public immutable VERIFIER;

    event AccountCreated(
        BrakeAccount indexed account,
        bytes32 indexed ownerKeyHash,
        address safe,
        address guardian,
        uint32 guardianMaxFreeze
    );

    constructor(IEntryPoint entryPoint, IERC20 token, IPqVerifier verifier) {
        ENTRY_POINT = entryPoint;
        TOKEN = token;
        VERIFIER = verifier;
    }

    /// @notice Returns the account, deploying it first if needed. A retry, or a call by anyone else with the same
    ///         arguments, returns the same account.
    function createAccount(bytes32 ownerKeyHash, address safe, address guardian, uint32 guardianMaxFreeze, bytes32 salt)
        external
        returns (BrakeAccount account)
    {
        account = BrakeAccount(payable(getAddress(ownerKeyHash, safe, guardian, guardianMaxFreeze, salt)));
        if (address(account).code.length > 0) return account;
        account =
            new BrakeAccount{salt: salt}(ENTRY_POINT, TOKEN, safe, VERIFIER, ownerKeyHash, guardian, guardianMaxFreeze);
        emit AccountCreated(account, ownerKeyHash, safe, guardian, guardianMaxFreeze);
    }

    function getAddress(bytes32 ownerKeyHash, address safe, address guardian, uint32 guardianMaxFreeze, bytes32 salt)
        public
        view
        returns (address)
    {
        bytes memory initCode = bytes.concat(
            type(BrakeAccount).creationCode,
            abi.encode(ENTRY_POINT, TOKEN, safe, VERIFIER, ownerKeyHash, guardian, guardianMaxFreeze)
        );
        return Create2.computeAddress(salt, keccak256(initCode));
    }
}
