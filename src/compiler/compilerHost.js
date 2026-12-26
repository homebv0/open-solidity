// @ts-check
'use strict';

const vscode = require('vscode');
const { REMOVED_EVM_VERSIONS_09 } = require('../core/constants');
const { IS_SOLIDITY_09_OR_LATER } = require('../core/semverUtils');
const { PARSE_PRAGMAS } = require('../core/lexer');
const { GET_SOLC_WORKER_SOURCE } = require('../worker/solcWorkerSource');
const { WRAP_SOLC_MODULE } = require('./solcWrapper');

/**
 * Dynamically accesses Node worker_threads only when running in Desktop Node host.
 * Invisible to esbuild browser target bundling.
 * @returns {any | null}
 */
function TRY_GET_NODE_WORKER_THREADS()
{
    try
    {
        if (typeof globalThis.process === 'object' && globalThis.process && globalThis.process.versions && globalThis.process.versions.node)
        {
            if (typeof require === 'function')
            {
                return require('node:worker_threads');
            }
        }
    }
    catch (_err)
    {
        return null;
    }
    return null;
}

/**
 * Builds solc Standard JSON input respecting Solidity 0.9.0 breaking changes.
 * @param {Record<string, { content: string }>} sources
 * @param {string} compilerVersion
 * @returns {string}
 */
function BUILD_STANDARD_JSON_INPUT(sources, compilerVersion)
{
    const config = vscode.workspace.getConfiguration('openSolidity');
    const optimizerEnabled = Boolean(config.get('optimizerEnabled', false));
    const optimizerRuns = Number(config.get('optimizerRuns', 200));
    const viaIR = Boolean(config.get('viaIR', false));
    const evmVersion = String(config.get('evmVersion', 'auto'));
    const appendCBOR = Boolean(config.get('appendCBORMetadata', true));
    const bytecodeHash = appendCBOR ? String(config.get('bytecodeHash', 'ipfs')) : 'none';

    /** @type {any} */
    const settings = {
        optimizer: {
            enabled: optimizerEnabled,
            runs: optimizerRuns
        },
        metadata: {
            appendCBOR: appendCBOR,
            bytecodeHash: bytecodeHash
        },
        outputSelection: {
            '*': {
                '*': [
                    'abi',
                    'metadata',
                    'devdoc',
                    'userdoc',
                    'storageLayout',
                    'evm.bytecode.object',
                    'evm.bytecode.sourceMap',
                    'evm.deployedBytecode.object',
                    'evm.gasEstimates',
                    'evm.methodIdentifiers'
                ],
                '': ['ast']
            }
        }
    };

    if (viaIR)
    {
        settings.viaIR = true;
    }

    if (evmVersion && evmVersion !== 'auto')
    {
        const is09 = IS_SOLIDITY_09_OR_LATER(compilerVersion);
        if (is09 && REMOVED_EVM_VERSIONS_09.includes(evmVersion))
        {
            settings.evmVersion = 'osaka';
        }
        else
        {
            settings.evmVersion = evmVersion;
        }
    }

    return JSON.stringify({
        language: 'Solidity',
        sources: sources,
        settings: settings
    });
}

/**
 * Dual Desktop (Node worker_threads) + Web (Blob Web Worker) Solidity compiler runner.
 */
class CompilerHost
{
    /**
     * @param {import('./solcRegistry').SolcRegistry} registry
     * @param {import('./importResolver').ImportResolver} importResolver
     * @param {vscode.OutputChannel} output
     */
    constructor(registry, importResolver, output)
    {
        this.registry = registry;
        this.importResolver = importResolver;
        this.output = output;
        this.requestCounter = 1;
        /** @type {any | null} */
        this.nodeWorker = null;
        /** @type {any | null} */
        this.webWorker = null;
        /** @type {string | null} */
        this.webWorkerBlobUrl = null;
        /** @type {Map<number, { resolve: Function, reject: Function }>} */
        this.pending = new Map();
        /** @type {Map<string, any>} */
        this.inHostSolcCache = new Map();
    }

    /**
     * Terminates active workers cleanly.
     */
    dispose()
    {
        if (this.nodeWorker)
        {
            try
            {
                this.nodeWorker.terminate();
            }
            catch (_err)
            {
                // Ignore.
            }
            this.nodeWorker = null;
        }
        if (this.webWorker)
        {
            try
            {
                this.webWorker.terminate();
            }
            catch (_err)
            {
                // Ignore.
            }
            this.webWorker = null;
        }
        if (this.webWorkerBlobUrl && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function')
        {
            URL.revokeObjectURL(this.webWorkerBlobUrl);
            this.webWorkerBlobUrl = null;
        }
    }

    /**
     * Extracts all `pragma solidity` version expressions across the import graph.
     * @param {Record<string, { content: string }>} sources
     * @returns {Array<string>}
     */
    collectSolidityPragmas(sources)
    {
        const pragmas = [];
        const keys = Object.keys(sources);
        for (let i = 0; i < keys.length; i = i + 1)
        {
            const found = PARSE_PRAGMAS(sources[keys[i]].content);
            for (let j = 0; j < found.length; j = j + 1)
            {
                if (found[j].kind === 'solidity')
                {
                    pragmas.push(found[j].value);
                }
            }
        }
        return pragmas;
    }

    /**
     * Compiles using Node worker_threads on VS Code Desktop.
     * @param {string} version
     * @param {string} compilerCode
     * @param {string} inputJson
     * @returns {Promise<string>}
     */
    runInNodeWorker(version, compilerCode, inputJson)
    {
        const wt = TRY_GET_NODE_WORKER_THREADS();
        if (!wt || !wt.Worker)
        {
            return Promise.reject(new Error('worker_threads unavailable'));
        }
        const selfRef = this;
        if (!this.nodeWorker)
        {
            this.nodeWorker = new wt.Worker(GET_SOLC_WORKER_SOURCE(), { eval: true });
            this.nodeWorker.on('message', function (msg)
            {
                const entry = selfRef.pending.get(msg.id);
                if (!entry)
                {
                    return;
                }
                selfRef.pending.delete(msg.id);
                if (msg.error)
                {
                    entry.reject(new Error(msg.error));
                }
                else
                {
                    entry.resolve(msg.output);
                }
            });
            this.nodeWorker.on('error', function (err)
            {
                selfRef.nodeWorker = null;
                selfRef.rejectAllPending(err);
            });
        }
        const id = this.requestCounter;
        this.requestCounter = this.requestCounter + 1;
        return new Promise(function (resolve, reject)
        {
            selfRef.pending.set(id, { resolve: resolve, reject: reject });
            selfRef.nodeWorker.postMessage({
                type: 'compile',
                id: id,
                version: version,
                compilerCode: compilerCode,
                inputJson: inputJson
            });
        });
    }

    /**
     * Compiles using a Blob Web Worker on VS Code for the Web (vscode.dev / github.dev).
     * @param {string} version
     * @param {string} compilerCode
     * @param {string} inputJson
     * @returns {Promise<string>}
     */
    runInWebWorker(version, compilerCode, inputJson)
    {
        if (typeof Worker === 'undefined' || typeof Blob === 'undefined' || typeof URL === 'undefined')
        {
            return Promise.reject(new Error('Web Worker API unavailable'));
        }
        const selfRef = this;
        if (!this.webWorker)
        {
            const blob = new Blob([GET_SOLC_WORKER_SOURCE()], { type: 'text/javascript' });
            this.webWorkerBlobUrl = URL.createObjectURL(blob);
            this.webWorker = new Worker(this.webWorkerBlobUrl);
            this.webWorker.addEventListener('message', function (ev)
            {
                const msg = ev.data;
                const entry = selfRef.pending.get(msg.id);
                if (!entry)
                {
                    return;
                }
                selfRef.pending.delete(msg.id);
                if (msg.error)
                {
                    entry.reject(new Error(msg.error));
                }
                else
                {
                    entry.resolve(msg.output);
                }
            });
            this.webWorker.addEventListener('error', function (err)
            {
                selfRef.webWorker = null;
                selfRef.rejectAllPending(new Error(err.message || 'Web worker error'));
            });
        }
        const id = this.requestCounter;
        this.requestCounter = this.requestCounter + 1;
        return new Promise(function (resolve, reject)
        {
            selfRef.pending.set(id, { resolve: resolve, reject: reject });
            selfRef.webWorker.postMessage({
                type: 'compile',
                id: id,
                version: version,
                compilerCode: compilerCode,
                inputJson: inputJson
            });
        });
    }

    /**
     * Rejects all queued worker promises.
     * @param {Error} err
     */
    rejectAllPending(err)
    {
        this.pending.forEach(function (entry)
        {
            entry.reject(err);
        });
        this.pending.clear();
    }

    /**
     * Fallback in-host execution if Blob Workers are blocked by browser CSP.
     * @param {string} version
     * @param {string} compilerCode
     * @param {string} inputJson
     * @param {Record<string, { content: string }>} sources
     * @returns {string}
     */
    runInHostFallback(version, compilerCode, inputJson, sources)
    {
        let wrapped = this.inHostSolcCache.get(version);
        if (!wrapped)
        {
            const moduleObj = { exports: {} };
            const factory = new Function('module', 'exports', 'globalThis', compilerCode + '\n;return module.exports || globalThis.Module;');
            const loaded = factory(moduleObj, moduleObj.exports, globalThis);
            let rawModule = moduleObj.exports;
            if (loaded && loaded.cwrap)
            {
                rawModule = loaded;
            }
            wrapped = WRAP_SOLC_MODULE(rawModule);
            this.inHostSolcCache.set(version, wrapped);
        }
        return wrapped.compile(inputJson, sources);
    }

    /**
     * Full compilation pipeline for a VS Code Solidity document.
     * @param {vscode.TextDocument} document
     * @returns {Promise<{ output: any, rootKey: string, sources: Record<string, { content: string }>, keyToUri: Map<string, vscode.Uri>, compilerVersion: string, missingImports: Array<{ importer: string, importPath: string }> }>}
     */
    async compileDocument(document)
    {
        const graph = await this.importResolver.collectImportGraph(document);
        const pragmas = this.collectSolidityPragmas(graph.sources);
        const build = await this.registry.resolveTargetBuild(pragmas);

        if (!build)
        {
            return {
                output: {
                    errors: [{
                        severity: 'warning',
                        errorCode: '0000',
                        message: 'Could not reach binaries.soliditylang.org/emscripten-wasm32/list.json. Running offline syntax analysis only.'
                    }]
                },
                rootKey: graph.rootKey,
                sources: graph.sources,
                keyToUri: graph.keyToUri,
                compilerVersion: 'offline',
                missingImports: graph.missing
            };
        }

        const compilerCode = await this.registry.getCompilerSource(build);
        const inputJson = BUILD_STANDARD_JSON_INPUT(graph.sources, build.version);
        let rawOutput = '';

        const nodeWt = TRY_GET_NODE_WORKER_THREADS();
        if (nodeWt)
        {
            rawOutput = await this.runInNodeWorker(build.longVersion, compilerCode, inputJson);
        }
        else
        {
            try
            {
                rawOutput = await this.runInWebWorker(build.longVersion, compilerCode, inputJson);
            }
            catch (workerErr)
            {
                this.output.appendLine('[compiler-host] Web Worker fallback triggered: ' + String(workerErr));
                rawOutput = this.runInHostFallback(build.longVersion, compilerCode, inputJson, graph.sources);
            }
        }

        let parsed = {};
        try
        {
            parsed = JSON.parse(rawOutput);
        }
        catch (parseErr)
        {
            parsed = {
                errors: [{
                    severity: 'error',
                    message: 'Failed to parse solc JSON output: ' + String(parseErr)
                }]
            };
        }

        return {
            output: parsed,
            rootKey: graph.rootKey,
            sources: graph.sources,
            keyToUri: graph.keyToUri,
            compilerVersion: build.longVersion,
            missingImports: graph.missing
        };
    }
}

module.exports = {
    CompilerHost,
    BUILD_STANDARD_JSON_INPUT
};
