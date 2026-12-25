pragma abicoder v1;
pragma experimental ABIEncoderV2;
pragma solidity ^0.8.24;

contract LegacyBase
{
    modifier onlySomething() virtual
    {
        _;
    }

    function ping(address target) public returns (uint256)
    {
        target;
        return 1;
    }
}
