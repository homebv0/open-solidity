'use strict';

const { BrowserProvider, ContractFactory } = require('ethers');

function PARSE_CONSTRUCTOR_ARGS(rawArgs)
{
    if (!String(rawArgs || '').trim())
    {
        return [];
    }
    const args = JSON.parse(rawArgs);
    if (!Array.isArray(args))
    {
        throw new Error('Constructor arguments must be a JSON array.');
    }
    return args;
}

function NORMALIZE_BYTECODE(rawBytecode)
{
    const cleaned = String(rawBytecode || '').trim().replace(/^0x/i, '').replace(/\s+/g, '');
    if (!cleaned)
    {
        throw new Error('The selected contract has no creation bytecode.');
    }
    if (!/^[0-9a-fA-F]+$/.test(cleaned) || cleaned.length % 2 !== 0)
    {
        throw new Error('Creation bytecode is unlinked or is not valid even-length hexadecimal.');
    }
    return '0x' + cleaned;
}

async function BUILD_DEPLOYMENT_TRANSACTION(abi, bytecode, args)
{
    const factory = new ContractFactory(abi, NORMALIZE_BYTECODE(bytecode));
    return await factory.getDeployTransaction(...args);
}

async function DEPLOY_COMPILED_CONTRACT(abi, bytecode, args, onStatus)
{
    const transaction = await BUILD_DEPLOYMENT_TRANSACTION(abi, bytecode, args);
    const injectedProvider = typeof window === 'undefined' ? null : window.ethereum;
    if (!injectedProvider || typeof injectedProvider.request !== 'function')
    {
        throw new Error('No injected wallet provider is available in this VS Code webview. Open the panel in a wallet-enabled VS Code Web host.');
    }

    onStatus('Requesting wallet connection…');
    const provider = new BrowserProvider(injectedProvider);
    await provider.send('eth_requestAccounts', []);
    const signer = await provider.getSigner();
    const network = await provider.getNetwork();
    const deployer = await signer.getAddress();

    onStatus('Confirm deployment in your wallet…');
    const txResponse = await signer.sendTransaction(transaction);
    onStatus('Waiting for deployment confirmation…');
    const receipt = await txResponse.wait();
    if (!receipt || !receipt.contractAddress)
    {
        throw new Error('Transaction was mined, but no contract address was returned.');
    }

    return {
        contractAddress: receipt.contractAddress,
        deployer: deployer,
        transactionHash: txResponse.hash,
        blockNumber: receipt.blockNumber,
        chainId: network.chainId.toString()
    };
}

module.exports = {
    PARSE_CONSTRUCTOR_ARGS,
    NORMALIZE_BYTECODE,
    BUILD_DEPLOYMENT_TRANSACTION,
    DEPLOY_COMPILED_CONTRACT
};
