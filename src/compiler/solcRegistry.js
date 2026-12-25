// @ts-check
'use strict';

const vscode = require('vscode');
const { COMPUTE_SHA256_HEX, KECCAK256_BYTES, NORMALIZE_HEX_DIGEST } = require('../core/hashUtils');
const { PICK_BEST_COMPILER_BUILD } = require('../core/semverUtils');

/**
 * Fetches, caches, and cryptographically verifies official emscripten-wasm32 soljson builds from binaries.soliditylang.org.
 */
class SolcRegistry
{
    /**
     * @param {vscode.ExtensionContext} context
     * @param {vscode.OutputChannel} output
     */
    constructor(context, output)
    {
        this.context = context;
        this.output = output;
        /** @type {Array<{ version: string, longVersion: string, path: string, sha256: string, keccak256: string }>} */
        this.builds = [];
        /** @type {Map<string, string>} */
        this.sourceCache = new Map();
    }

    /**
     * @returns {string}
     */
    getBaseUrl()
    {
        const config = vscode.workspace.getConfiguration('openSolidity');
        let base = String(config.get('compilerBaseUrl', 'https://binaries.soliditylang.org/emscripten-wasm32'));
        if (base.endsWith('/'))
        {
            base = base.slice(0, -1);
        }
        return base;
    }

    /**
     * Downloads and parses list.json, caching locally in globalStorageUri.
     * @param {boolean} [forceRefresh]
     * @returns {Promise<Array<{ version: string, longVersion: string, path: string, sha256: string, keccak256: string }>>}
     */
    async fetchBuildList(forceRefresh)
    {
        if (!forceRefresh && this.builds.length > 0)
        {
            return this.builds;
        }
        const listCacheUri = vscode.Uri.joinPath(this.context.globalStorageUri, 'solc-cache', 'list.json');
        let listJson = null;

        if (!forceRefresh)
        {
            try
            {
                const bytes = await vscode.workspace.fs.readFile(listCacheUri);
                listJson = JSON.parse(new TextDecoder('utf-8').decode(bytes));
            }
            catch (_err)
            {
                listJson = null;
            }
        }

        if (!listJson)
        {
            const url = this.getBaseUrl() + '/list.json';
            try
            {
                const res = await fetch(url, { method: 'GET', mode: 'cors' });
                if (!res.ok)
                {
                    throw new Error('HTTP ' + String(res.status));
                }
                const text = await res.text();
                listJson = JSON.parse(text);
                await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(this.context.globalStorageUri, 'solc-cache'));
                await vscode.workspace.fs.writeFile(listCacheUri, new TextEncoder().encode(text));
            }
            catch (err)
            {
                this.output.appendLine('[solc-registry] Failed to fetch list.json: ' + String(err));
                return this.builds;
            }
        }

        const parsed = [];
        if (listJson && Array.isArray(listJson.builds))
        {
            for (let i = listJson.builds.length - 1; i >= 0; i = i - 1)
            {
                const b = listJson.builds[i];
                if (!b.path || !b.version)
                {
                    continue;
                }
                // Prefer stable releases in default dropdown (skip nightly unless explicitly pinned)
                if (b.prerelease)
                {
                    continue;
                }
                parsed.push({
                    version: b.version,
                    longVersion: b.longVersion || b.version,
                    path: b.path,
                    sha256: b.sha256 || '',
                    keccak256: b.keccak256 || ''
                });
            }
        }
        this.builds = parsed;
        return this.builds;
    }

    /**
     * Resolves configured compiler version ('auto' or pinned longVersion) against pragmas.
     * @param {Array<string>} pragmas
     * @returns {Promise<{ version: string, longVersion: string, path: string, sha256: string, keccak256: string } | null>}
     */
    async resolveTargetBuild(pragmas)
    {
        const config = vscode.workspace.getConfiguration('openSolidity');
        const configured = String(config.get('compilerVersion', 'auto')).trim();
        const builds = await this.fetchBuildList(false);
        if (builds.length === 0)
        {
            return null;
        }
        if (configured && configured !== 'auto')
        {
            for (let i = 0; i < builds.length; i = i + 1)
            {
                if (builds[i].longVersion === configured || builds[i].version === configured || ('v' + builds[i].longVersion) === configured)
                {
                    return builds[i];
                }
            }
        }
        if (pragmas && pragmas.length > 0)
        {
            const best = PICK_BEST_COMPILER_BUILD(builds, pragmas);
            if (best)
            {
                return best;
            }
        }
        return builds[0];
    }

    /**
     * Downloads, verifies SHA-256 and Keccak-256 hashes, and caches the soljson JS source text.
     * @param {{ version: string, longVersion: string, path: string, sha256: string, keccak256: string }} build
     * @returns {Promise<string>}
     */
    async getCompilerSource(build)
    {
        if (this.sourceCache.has(build.path))
        {
            return this.sourceCache.get(build.path) || '';
        }
        const config = vscode.workspace.getConfiguration('openSolidity');
        const verifyHashes = Boolean(config.get('verifyCompilerHashes', true));
        const cacheUri = vscode.Uri.joinPath(this.context.globalStorageUri, 'solc-cache', build.path);

        let bytes = null;
        try
        {
            bytes = await vscode.workspace.fs.readFile(cacheUri);
        }
        catch (_err)
        {
            bytes = null;
        }

        if (!bytes)
        {
            const url = this.getBaseUrl() + '/' + build.path;
            this.output.appendLine('[solc-registry] Downloading ' + url + ' ...');
            const res = await fetch(url, { method: 'GET', mode: 'cors' });
            if (!res.ok)
            {
                throw new Error('Failed to download soljson (' + String(res.status) + '): ' + url);
            }
            const buf = await res.arrayBuffer();
            bytes = new Uint8Array(buf);
        }

        if (verifyHashes)
        {
            if (build.sha256)
            {
                const actualSha = await COMPUTE_SHA256_HEX(bytes);
                const expectedSha = NORMALIZE_HEX_DIGEST(build.sha256);
                if (actualSha !== expectedSha)
                {
                    throw new Error('SHA-256 mismatch for ' + build.path + '! Expected ' + expectedSha + ', got ' + actualSha);
                }
            }
            if (build.keccak256)
            {
                const actualKeccak = KECCAK256_BYTES(bytes);
                const expectedKeccak = NORMALIZE_HEX_DIGEST(build.keccak256);
                if (actualKeccak !== expectedKeccak)
                {
                    throw new Error('Keccak-256 mismatch for ' + build.path + '! Expected ' + expectedKeccak + ', got ' + actualKeccak);
                }
            }
            this.output.appendLine('[solc-registry] Verified SHA-256 & Keccak-256 for ' + build.path);
        }

        await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(this.context.globalStorageUri, 'solc-cache'));
        await vscode.workspace.fs.writeFile(cacheUri, bytes);

        const text = new TextDecoder('utf-8').decode(bytes);
        this.sourceCache.set(build.path, text);
        return text;
    }

    /**
     * Clears cached compiler binaries and list.json.
     */
    async clearCache()
    {
        this.sourceCache.clear();
        this.builds = [];
        try
        {
            const dir = vscode.Uri.joinPath(this.context.globalStorageUri, 'solc-cache');
            await vscode.workspace.fs.delete(dir, { recursive: true });
        }
        catch (_err)
        {
            // Ignore if absent.
        }
    }
}

module.exports = {
    SolcRegistry
};
