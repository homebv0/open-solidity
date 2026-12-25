// SPDX-License-Identifier: MIT
pragma solidity ^0.9.0;

/// @title Counter
/// @notice Minimal Remix-style Solidity 0.9.0 verification contract.
contract Counter
{
    uint256 public count;
    address public immutable owner;

    event CountChanged(address indexed caller, uint256 previousValue, uint256 newValue);
    error Unauthorized(address caller);

    modifier onlyOwner()
    {
        require(msg.sender == owner, Unauthorized(msg.sender));
        _;
    }

    constructor(uint256 initialValue)
    {
        owner = msg.sender;
        count = initialValue;
    }

    /// @notice Increments count by delta.
    /// @param delta Amount to add.
    /// @return updated The new counter value.
    function increment(uint256 delta) external returns (uint256 updated)
    {
        uint256 prev = count;
        updated = prev + delta;
        count = updated;
        emit CountChanged(msg.sender, prev, updated);
    }

    function reset() external onlyOwner
    {
        uint256 prev = count;
        count = 0;
        emit CountChanged(msg.sender, prev, 0);
    }
}
