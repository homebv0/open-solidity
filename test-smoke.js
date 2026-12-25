'use strict';
const assert = require('node:assert/strict');
const hash = require('./src/core/hashUtils');

assert.equal(hash.KECCAK256_TEXT(''), '0xc5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470');
assert.equal(hash.COMPUTE_SELECTOR_HEX('transfer(address,uint256)'), '0xa9059cbb');
assert.equal(hash.COMPUTE_TOPIC0_HEX('Transfer(address,address,uint256)'), '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef');
assert.equal(hash.CHECK_EIP55_CHECKSUM('0x52908400098527886E0F7030069857D2E4169EE7').valid, true);
assert.equal(hash.CHECK_EIP55_CHECKSUM('0x52908400098527886e0f7030069857d2e4169ee7').valid, true);
assert.equal(hash.CHECK_EIP55_CHECKSUM('0x52908400098527886E0F7030069857D2E4169Ee7').valid, false);
console.log('Hash smoke tests passed.');
