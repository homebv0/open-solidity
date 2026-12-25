// @ts-check
'use strict';

const SOLIDITY_KEYWORDS = [
    'abstract', 'anonymous', 'as', 'assembly', 'at', 'break', 'calldata',
    'catch', 'constant', 'constructor', 'continue', 'contract', 'delete',
    'do', 'else', 'emit', 'enum', 'error', 'event', 'external', 'fallback',
    'false', 'for', 'from', 'function', 'global', 'if', 'immutable', 'import',
    'indexed', 'interface', 'internal', 'is', 'layout', 'library', 'mapping',
    'memory', 'modifier', 'new', 'override', 'payable', 'pragma', 'private',
    'public', 'pure', 'receive', 'return', 'returns', 'revert', 'storage',
    'struct', 'transient', 'true', 'try', 'type', 'unchecked', 'using',
    'view', 'virtual', 'while'
];

const SOLIDITY_TYPES = [
    'address', 'bool', 'string', 'bytes', 'uint', 'int',
    'uint8', 'uint16', 'uint24', 'uint32', 'uint40', 'uint48', 'uint56', 'uint64',
    'uint72', 'uint80', 'uint88', 'uint96', 'uint104', 'uint112', 'uint120', 'uint128',
    'uint136', 'uint144', 'uint152', 'uint160', 'uint168', 'uint176', 'uint184', 'uint192',
    'uint200', 'uint208', 'uint216', 'uint224', 'uint232', 'uint240', 'uint248', 'uint256',
    'int8', 'int16', 'int24', 'int32', 'int40', 'int48', 'int56', 'int64',
    'int72', 'int80', 'int88', 'int96', 'int104', 'int112', 'int120', 'int128',
    'int136', 'int144', 'int152', 'int160', 'int168', 'int176', 'int184', 'int192',
    'int200', 'int208', 'int216', 'int224', 'int232', 'int240', 'int248', 'int256',
    'bytes1', 'bytes2', 'bytes3', 'bytes4', 'bytes5', 'bytes6', 'bytes7', 'bytes8',
    'bytes9', 'bytes10', 'bytes11', 'bytes12', 'bytes13', 'bytes14', 'bytes15', 'bytes16',
    'bytes17', 'bytes18', 'bytes19', 'bytes20', 'bytes21', 'bytes22', 'bytes23', 'bytes24',
    'bytes25', 'bytes26', 'bytes27', 'bytes28', 'bytes29', 'bytes30', 'bytes31', 'bytes32'
];

const SOLIDITY_UNITS = [
    { name: 'wei', detail: '1 wei (base Ether unit)' },
    { name: 'gwei', detail: '1e9 wei' },
    { name: 'ether', detail: '1e18 wei' },
    { name: 'seconds', detail: '1 second' },
    { name: 'minutes', detail: '60 seconds' },
    { name: 'hours', detail: '3600 seconds' },
    { name: 'days', detail: '86400 seconds' },
    { name: 'weeks', detail: '604800 seconds' }
];

const GLOBAL_MEMBERS = {
    msg: [
        { name: 'sender', type: 'address', doc: 'Sender of the message (current call).' },
        { name: 'value', type: 'uint256', doc: 'Number of wei sent with the message.' },
        { name: 'data', type: 'bytes calldata', doc: 'Complete calldata.' },
        { name: 'sig', type: 'bytes4', doc: 'First four bytes of the calldata (function selector).' }
    ],
    block: [
        { name: 'basefee', type: 'uint256', doc: 'Current block base fee (EIP-3198 / EIP-1559).' },
        { name: 'blobbasefee', type: 'uint256', doc: 'Current block blob base fee (EIP-7516).' },
        { name: 'chainid', type: 'uint256', doc: 'Current chain ID.' },
        { name: 'coinbase', type: 'address payable', doc: 'Current block miner/validator address.' },
        { name: 'gaslimit', type: 'uint256', doc: 'Current block gas limit.' },
        { name: 'number', type: 'uint256', doc: 'Current block number.' },
        { name: 'prevrandao', type: 'uint256', doc: 'Random number provided by the beacon chain (EIP-4399).' },
        { name: 'timestamp', type: 'uint256', doc: 'Current block timestamp as seconds since Unix epoch.' }
    ],
    tx: [
        { name: 'gasprice', type: 'uint256', doc: 'Gas price of the transaction.' },
        { name: 'origin', type: 'address', doc: 'Original external sender of the transaction.' }
    ],
    abi: [
        { name: 'encode', type: 'abi.encode(...) returns (bytes memory)', doc: 'ABI-encodes the given arguments.', params: ['...args'] },
        { name: 'encodePacked', type: 'abi.encodePacked(...) returns (bytes memory)', doc: 'Tightly packed non-standard encoding of arguments.', params: ['...args'] },
        { name: 'encodeWithSelector', type: 'abi.encodeWithSelector(bytes4 selector, ...) returns (bytes memory)', doc: 'ABI-encodes arguments prepended with a 4-byte selector.', params: ['bytes4 selector', '...args'] },
        { name: 'encodeWithSignature', type: 'abi.encodeWithSignature(string memory sig, ...) returns (bytes memory)', doc: 'Equivalent to encodeWithSelector(bytes4(keccak256(bytes(sig))), ...).', params: ['string memory signature', '...args'] },
        { name: 'encodeCall', type: 'abi.encodeCall(functionPointer, (args...)) returns (bytes memory)', doc: 'Type-checked ABI encoding for a function call.', params: ['functionPointer', 'tuple args'] },
        { name: 'decode', type: 'abi.decode(bytes memory encodedData, (...types)) returns (...)', doc: 'ABI-decodes the given data using the provided types.', params: ['bytes memory encodedData', 'tuple types'] }
    ]
};

const BUILTIN_FUNCTIONS = {
    require: {
        sig: 'require(bool condition, string memory message | CustomError(...))',
        doc: 'Reverts state changes if condition is false. Supports custom errors since Solidity 0.8.26 (and 0.9.0).',
        params: ['bool condition', 'string memory message | error']
    },
    assert: {
        sig: 'assert(bool condition)',
        doc: 'Panics (Panic(0x01)) if condition evaluates to false. Reserve for internal invariants.',
        params: ['bool condition']
    },
    revert: {
        sig: 'revert(string memory reason) | revert CustomError(...)',
        doc: 'Aborts execution and reverts state changes.',
        params: ['string memory reason']
    },
    keccak256: {
        sig: 'keccak256(bytes memory) returns (bytes32)',
        doc: 'Computes the original Ethereum Keccak-256 hash (padding 0x01, NOT NIST SHA3-256).',
        params: ['bytes memory data']
    },
    sha256: {
        sig: 'sha256(bytes memory) returns (bytes32)',
        doc: 'Computes the SHA-256 hash via EVM precompile 0x02.',
        params: ['bytes memory data']
    },
    ripemd160: {
        sig: 'ripemd160(bytes memory) returns (bytes20)',
        doc: 'Computes the RIPEMD-160 hash via EVM precompile 0x03.',
        params: ['bytes memory data']
    },
    ecrecover: {
        sig: 'ecrecover(bytes32 hash, uint8 v, bytes32 r, bytes32 s) returns (address)',
        doc: 'Recovers the signer address from an elliptic curve signature (returns address(0) on error).',
        params: ['bytes32 hash', 'uint8 v', 'bytes32 r', 'bytes32 s']
    },
    addmod: {
        sig: 'addmod(uint256 x, uint256 y, uint256 k) returns (uint256)',
        doc: 'Computes (x + y) % k with arbitrary precision addition.',
        params: ['uint256 x', 'uint256 y', 'uint256 k']
    },
    mulmod: {
        sig: 'mulmod(uint256 x, uint256 y, uint256 k) returns (uint256)',
        doc: 'Computes (x * y) % k with arbitrary precision multiplication.',
        params: ['uint256 x', 'uint256 y', 'uint256 k']
    },
    gasleft: {
        sig: 'gasleft() returns (uint256)',
        doc: 'Returns the remaining gas.',
        params: []
    },
    blockhash: {
        sig: 'blockhash(uint256 blockNumber) returns (bytes32)',
        doc: 'Hash of the given block (only works for the 256 most recent blocks).',
        params: ['uint256 blockNumber']
    },
    blobhash: {
        sig: 'blobhash(uint256 index) returns (bytes32)',
        doc: 'Versioned hash of the index-th blob associated with the current transaction (EIP-4844).',
        params: ['uint256 index']
    }
};

const NATSPEC_TAGS = [
    { tag: '@title', doc: 'A title describing the contract or interface.' },
    { tag: '@author', doc: 'The author name.' },
    { tag: '@notice', doc: 'User-facing explanation of what the function/event/state variable does.' },
    { tag: '@dev', doc: 'Developer-focused implementation details.' },
    { tag: '@param', doc: 'Documents a single parameter (name followed by description).' },
    { tag: '@return', doc: 'Documents a return value.' },
    { tag: '@inheritdoc', doc: 'Copies all missing tags from the base contract function.' },
    { tag: '@custom:security-contact', doc: 'Custom NatSpec tag for security contact.' }
];

const ERROR_CODE_DOCS = {
    '1878': 'SPDX license identifier missing. Add `// SPDX-License-Identifier: MIT` (or UNLICENSED) at the top of the file.',
    '3420': 'Source file does not specify a compiler version pragma. Add `pragma solidity ^0.9.0;` (or matching range).',
    '4937': 'No visibility specified for function (deprecated in older versions, required since 0.5.0). Add `public`, `external`, `internal`, or `private`.',
    '2018': 'Function state mutability can be restricted to `view` or `pure`.',
    '6651': 'Data location must be specified (`memory`, `calldata`, or `storage`) for reference type parameters/variables.',
    '4334': 'Trying to override non-virtual function. Add `virtual` to the base contract function.',
    '9456': 'Overriding function is missing `override` specifier.',
    '4327': 'Contract must be marked as `abstract` because it contains unimplemented functions.',
    '3656': 'Contract should be marked as `abstract` (missing implementations of inherited functions).',
    '2072': 'Unused local variable. Remove it or comment it out.',
    '5667': 'Unused function parameter. Remove or comment out the parameter name.',
    '2519': 'Declaration shadows an existing declaration in an outer scope.',
    '5753': 'Internal function pointer comparison (`==` / `!=`) is removed in Solidity 0.9.0.',
    '7576': 'Undeclared identifier. Check spelling, scope, or missing import.',
    '6275': 'Source file not found during import resolution. Verify path, remappings, or remote import settings.',
    '9553': 'Invalid type for argument in function call. Check parameter types and implicit conversions.',
    '5333': 'Source file requires a different compiler version. Switch compiler version or update the pragma (e.g. `^0.9.0` or `>=0.8.24 <0.10.0`).',
    '2443': 'Virtual modifiers are removed in Solidity 0.9.0. Remove `virtual` / `override` and delegate to a virtual internal helper function.',
    '7920': 'Identifier not found or not unique.'
};

const REMOVED_EVM_VERSIONS_09 = ['homestead', 'tangerineWhistle', 'spuriousDragon', 'byzantium'];

const POPULAR_IMPORTS = [
    '@openzeppelin/contracts/token/ERC20/ERC20.sol',
    '@openzeppelin/contracts/token/ERC20/IERC20.sol',
    '@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol',
    '@openzeppelin/contracts/token/ERC721/ERC721.sol',
    '@openzeppelin/contracts/token/ERC721/IERC721.sol',
    '@openzeppelin/contracts/token/ERC1155/ERC1155.sol',
    '@openzeppelin/contracts/access/Ownable.sol',
    '@openzeppelin/contracts/access/AccessControl.sol',
    '@openzeppelin/contracts/utils/ReentrancyGuard.sol',
    '@openzeppelin/contracts/utils/Pausable.sol',
    '@openzeppelin/contracts/utils/cryptography/ECDSA.sol',
    '@openzeppelin/contracts/utils/cryptography/EIP712.sol',
    '@uniswap/v3-core/contracts/interfaces/IUniswapV3Pool.sol',
    '@uniswap/v3-core/contracts/interfaces/IUniswapV3Factory.sol',
    'forge-std/Test.sol',
    'forge-std/Script.sol',
    'forge-std/console.sol'
];

const YUL_OPCODE_DOCS = {
    sload: 'sload(p) -> storage[p] (persistent storage read)',
    sstore: 'sstore(p, v) -> storage[p] := v (persistent storage write)',
    tload: 'tload(p) -> transient[p] (EIP-1153 transient storage read)',
    tstore: 'tstore(p, v) -> transient[p] := v (EIP-1153 transient storage write)',
    mload: 'mload(p) -> mem[p..(p+32))',
    mstore: 'mstore(p, v) -> mem[p..(p+32)) := v',
    mstore8: 'mstore8(p, v) -> mem[p] := v & 0xff',
    mcopy: 'mcopy(t, f, s) -> copy s bytes from mem[f] to mem[t] (EIP-5656)',
    keccak256: 'keccak256(p, n) -> keccak256(mem[p..(p+n)))',
    call: 'call(g, a, v, in, insize, out, outsize) -> success',
    staticcall: 'staticcall(g, a, in, insize, out, outsize) -> success',
    delegatecall: 'delegatecall(g, a, in, insize, out, outsize) -> success',
    revert: 'revert(p, s) -> halt and revert with mem[p..(p+s))',
    return: 'return(p, s) -> halt and return mem[p..(p+s))',
    caller: 'caller() -> msg.sender',
    callvalue: 'callvalue() -> msg.value',
    calldataload: 'calldataload(p) -> 32 bytes from calldata at p',
    calldatasize: 'calldatasize() -> calldata byte length',
    blobhash: 'blobhash(i) -> versioned blob hash at index i (EIP-4844)',
    blobbasefee: 'blobbasefee() -> current blob base fee (EIP-7516)'
};

const SPDX_LICENSES = [
    'MIT',
    'UNLICENSED',
    'GPL-3.0',
    'GPL-3.0-or-later',
    'Apache-2.0',
    'BSD-3-Clause',
    'MPL-2.0',
    'LGPL-3.0-only'
];

module.exports = {
    SOLIDITY_KEYWORDS,
    SOLIDITY_TYPES,
    SOLIDITY_UNITS,
    GLOBAL_MEMBERS,
    BUILTIN_FUNCTIONS,
    NATSPEC_TAGS,
    ERROR_CODE_DOCS,
    REMOVED_EVM_VERSIONS_09,
    POPULAR_IMPORTS,
    YUL_OPCODE_DOCS,
    SPDX_LICENSES
};
