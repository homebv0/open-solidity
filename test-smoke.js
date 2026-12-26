'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const hash = require('./src/core/hashUtils');
const deployment = require('./webview/deployment');
const { AbiCoder } = require('ethers');

assert.equal(hash.KECCAK256_TEXT(''), '0xc5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470');
assert.equal(hash.COMPUTE_SELECTOR_HEX('transfer(address,uint256)'), '0xa9059cbb');
assert.equal(hash.COMPUTE_TOPIC0_HEX('Transfer(address,address,uint256)'), '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef');
assert.equal(hash.CHECK_EIP55_CHECKSUM('0x52908400098527886E0F7030069857D2E4169EE7').valid, true);
assert.equal(hash.CHECK_EIP55_CHECKSUM('0x52908400098527886e0f7030069857d2e4169ee7').valid, true);
assert.equal(hash.CHECK_EIP55_CHECKSUM('0x52908400098527886E0F7030069857D2E4169Ee7').valid, false);

assert.deepEqual(deployment.PARSE_CONSTRUCTOR_ARGS(''), []);
assert.deepEqual(deployment.PARSE_CONSTRUCTOR_ARGS('["hello", "42"]'), ['hello', '42']);
assert.throws(() => deployment.PARSE_CONSTRUCTOR_ARGS('{"value":1}'), /JSON array/);
assert.throws(() => deployment.NORMALIZE_BYTECODE('0x123'), /even-length hexadecimal/);
assert.throws(() => deployment.NORMALIZE_BYTECODE('0x__$link$__'), /unlinked/);
assert.equal(deployment.NORMALIZE_BYTECODE('0x6000'), '0x6000');

const solidityGrammar = JSON.parse(fs.readFileSync('./syntaxes/solidity.tmLanguage.json', 'utf8'));
const controlKeyword = new RegExp(solidityGrammar.repository.keywords.patterns[0].match);
assert.equal(controlKeyword.test('return'), true);
assert.equal(controlKeyword.test('delete'), true);
assert.equal(controlKeyword.test('revert'), true);
assert.equal(controlKeyword.test('returnValue'), false);
const declarationKeyword = new RegExp(solidityGrammar.repository.keywords.patterns[1].match);
assert.equal(declarationKeyword.test('function'), true);
assert.equal(declarationKeyword.test('contract'), true);
assert.equal(declarationKeyword.test('pragma'), true);
const variableDeclaration = solidityGrammar.repository['variable-declarations'].patterns[0];
const memoryDeclaration = new RegExp(variableDeclaration.match).exec('uint256 memory balance;');
assert.ok(memoryDeclaration);
assert.equal(memoryDeclaration[3], 'memory');
assert.equal(variableDeclaration.captures['1'].name, 'support.type.primitive.solidity');
assert.equal(variableDeclaration.captures['3'].name, 'storage.modifier.data-location.solidity');
const customTypeDeclaration = solidityGrammar.repository['variable-declarations'].patterns[1];
const customDeclaration = new RegExp(customTypeDeclaration.match).exec('Counter calldata counter;');
assert.ok(customDeclaration);
assert.equal(customDeclaration[1], 'Counter');
assert.equal(customTypeDeclaration.captures['1'].name, 'support.type.solidity');
assert.equal(customTypeDeclaration.captures['3'].name, 'storage.modifier.data-location.solidity');
const castRule = solidityGrammar.repository['type-casts'];
for (const cast of ['address', 'bytes32', 'uint256', 'bool'])
{
    const castMatch = new RegExp(castRule.match).exec(cast + '(value)');
    assert.ok(castMatch, 'cast type should match: ' + cast);
    assert.equal(castRule.name, 'support.type.primitive.cast.solidity');
}
assert.equal(controlKeyword.test('throw'), false);
assert.equal(controlKeyword.test('nonpayable'), false);

async function TEST_DEPLOYMENT_ENCODING()
{
    const abi = [{ type: 'constructor', inputs: [{ type: 'uint256' }, { type: 'string' }] }];
    const tx = await deployment.BUILD_DEPLOYMENT_TRANSACTION(abi, '6000', ['42', 'hello']);
    const encodedArgs = AbiCoder.defaultAbiCoder().encode(['uint256', 'string'], ['42', 'hello']);
    assert.equal(tx.data, '0x6000' + encodedArgs.slice(2));
}

TEST_DEPLOYMENT_ENCODING().then(function ()
{
    console.log('Hash, colorization, and deployment smoke tests passed.');
}).catch(function (err)
{
    console.error(err);
    process.exitCode = 1;
});
