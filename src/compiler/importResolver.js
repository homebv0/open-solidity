// @ts-check
'use strict';

const vscode = require('vscode');
const {
    DIRNAME_POSIX_PATH,
    RESOLVE_POSIX_PATH,
    JOIN_POSIX_PATH,
    IS_REMOTE_IMPORT,
    CANONICAL_SOURCE_KEY
} = require('../core/posixPath');
const { PARSE_IMPORTS } = require('../core/lexer');
const { KECCAK256_TEXT } = require('../core/hashUtils');

/**
 * Converts github.com blob/raw links and ipfs:// URIs into CORS-fetchable HTTP URLs.
 * @param {string} importPath
 * @param {Array<string>} ipfsGateways
 * @returns {Array<string>}
 */
function EXPAND_REMOTE_URLS(importPath, ipfsGateways)
{
    if (importPath.startsWith('https://') || importPath.startsWith('http://'))
    {
        const ghBlob = importPath.match(/^https:\/\/github\.com\/([^/]+)\/([^/]+)\/blob\/([^/]+)\/(.+)$/);
        if (ghBlob)
        {
            return ['https://raw.githubusercontent.com/' + ghBlob[1] + '/' + ghBlob[2] + '/' + ghBlob[3] + '/' + ghBlob[4]];
        }
        return [importPath];
    }
    if (importPath.startsWith('ipfs://'))
    {
        const cidPath = importPath.slice('ipfs://'.length);
        let gateways = ['https://ipfs.io/ipfs/'];
        if (ipfsGateways && ipfsGateways.length > 0)
        {
            gateways = ipfsGateways;
        }
        const urls = [];
        for (let i = 0; i < gateways.length; i = i + 1)
        {
            let base = gateways[i];
            if (!base.endsWith('/'))
            {
                base = base + '/';
            }
            urls.push(base + cidPath);
        }
        return urls;
    }
    // Open-source npm mirror fallback for @openzeppelin, @uniswap, etc.
    if (importPath.startsWith('@') || (!importPath.startsWith('./') && !importPath.startsWith('../') && !importPath.startsWith('/')))
    {
        return ['https://cdn.jsdelivr.net/npm/' + importPath];
    }
    return [];
}

/**
 * Parses remappings.txt content into sorted prefix mappings (longest prefix first).
 * @param {string} content
 * @returns {Array<{ prefix: string, target: string }>}
 */
function PARSE_REMAPPINGS_TEXT(content)
{
    const list = [];
    const lines = content.split(/\r?\n/);
    for (let i = 0; i < lines.length; i = i + 1)
    {
        const line = lines[i].trim();
        if (!line || line.startsWith('#'))
        {
            continue;
        }
        const eqIdx = line.indexOf('=');
        if (eqIdx === -1)
        {
            continue;
        }
        const prefix = line.slice(0, eqIdx).trim();
        const target = line.slice(eqIdx + 1).trim();
        if (prefix && target)
        {
            list.push({ prefix: prefix, target: target });
        }
    }
    return list;
}

/**
 * Extracts remappings array from foundry.toml if present.
 * @param {string} tomlText
 * @returns {Array<{ prefix: string, target: string }>}
 */
function PARSE_FOUNDRY_REMAPPINGS(tomlText)
{
    const match = tomlText.match(/remappings\s*=\s*\[([\s\S]*?)\]/);
    if (!match)
    {
        return [];
    }
    const items = [];
    const strRegex = /['"]([^'"]+)['"]/g;
    let m = strRegex.exec(match[1]);
    while (m !== null)
    {
        const eqIdx = m[1].indexOf('=');
        if (eqIdx !== -1)
        {
            items.push({
                prefix: m[1].slice(0, eqIdx).trim(),
                target: m[1].slice(eqIdx + 1).trim()
            });
        }
        m = strRegex.exec(match[1]);
    }
    return items;
}

/**
 * Reads a VS Code URI safely as UTF-8 text via vscode.workspace.fs (100% Web compatible).
 * @param {vscode.Uri} uri
 * @returns {Promise<string | null>}
 */
async function READ_URI_TEXT(uri)
{
    try
    {
        const bytes = await vscode.workspace.fs.readFile(uri);
        return new TextDecoder('utf-8').decode(bytes);
    }
    catch (_err)
    {
        return null;
    }
}

/**
 * Writes UTF-8 text to a VS Code URI, creating parent directories first.
 * @param {vscode.Uri} uri
 * @param {string} text
 * @returns {Promise<boolean>}
 */
async function WRITE_URI_TEXT(uri, text)
{
    try
    {
        const parentPath = DIRNAME_POSIX_PATH(uri.path);
        const parentUri = uri.with({ path: parentPath });
        await vscode.workspace.fs.createDirectory(parentUri);
        const bytes = new TextEncoder().encode(text);
        await vscode.workspace.fs.writeFile(uri, bytes);
        return true;
    }
    catch (_err)
    {
        return false;
    }
}

/**
 * Dual-mode Desktop + Web recursive async Solidity import pre-loader.
 * Pre-populates the entire `sources` map before calling synchronous `solc.compile`.
 */
class ImportResolver
{
    /**
     * @param {vscode.ExtensionContext} context
     * @param {vscode.OutputChannel} output
     */
    constructor(context, output)
    {
        this.context = context;
        this.output = output;
        /** @type {Map<string, string>} */
        this.memoryCache = new Map();
        /** @type {Map<string, Promise<string | null>>} */
        this.inflightFetches = new Map();
        /** @type {Map<string, vscode.Uri>} */
        this.keyToUri = new Map();
    }

    /**
     * Clears in-memory and globalStorage import cache.
     */
    async clearCache()
    {
        this.memoryCache.clear();
        this.inflightFetches.clear();
        try
        {
            const cacheDir = vscode.Uri.joinPath(this.context.globalStorageUri, 'imports-cache');
            await vscode.workspace.fs.delete(cacheDir, { recursive: true });
        }
        catch (_err)
        {
            // Cache folder may not exist yet.
        }
    }

    /**
     * Loads remappings from VS Code settings, remappings.txt, and foundry.toml.
     * @param {vscode.WorkspaceFolder | undefined} folder
     * @returns {Promise<Array<{ prefix: string, target: string }>>}
     */
    async loadRemappings(folder)
    {
        const config = vscode.workspace.getConfiguration('openSolidity');
        const configured = config.get('remappings', []);
        const combined = [];
        for (let i = 0; i < configured.length; i = i + 1)
        {
            const parsed = PARSE_REMAPPINGS_TEXT(configured[i]);
            for (let j = 0; j < parsed.length; j = j + 1)
            {
                combined.push(parsed[j]);
            }
        }
        if (folder)
        {
            const remapText = await READ_URI_TEXT(vscode.Uri.joinPath(folder.uri, 'remappings.txt'));
            if (remapText)
            {
                const parsed = PARSE_REMAPPINGS_TEXT(remapText);
                for (let j = 0; j < parsed.length; j = j + 1)
                {
                    combined.push(parsed[j]);
                }
            }
            const foundryText = await READ_URI_TEXT(vscode.Uri.joinPath(folder.uri, 'foundry.toml'));
            if (foundryText)
            {
                const parsed = PARSE_FOUNDRY_REMAPPINGS(foundryText);
                for (let j = 0; j < parsed.length; j = j + 1)
                {
                    combined.push(parsed[j]);
                }
            }
        }
        combined.sort(function (a, b)
        {
            return b.prefix.length - a.prefix.length;
        });
        return combined;
    }

    /**
     * Converts a workspace URI into its canonical solc source key.
     * @param {vscode.Uri} uri
     * @param {vscode.WorkspaceFolder | undefined} folder
     * @returns {string}
     */
    uriToSourceKey(uri, folder)
    {
        if (folder)
        {
            let base = folder.uri.path;
            if (!base.endsWith('/'))
            {
                base = base + '/';
            }
            if (uri.path.startsWith(base))
            {
                return CANONICAL_SOURCE_KEY(uri.path.slice(base.length));
            }
        }
        return CANONICAL_SOURCE_KEY(uri.path);
    }

    /**
     * Fetches a remote URL safely with deduplication, size cap, and persistent caching.
     * @param {string} url
     * @param {number} maxBytes
     * @returns {Promise<string | null>}
     */
    async fetchRemoteWithCache(url, maxBytes)
    {
        if (this.memoryCache.has(url))
        {
            return this.memoryCache.get(url) || null;
        }
        if (this.inflightFetches.has(url))
        {
            return await this.inflightFetches.get(url);
        }
        const cacheKey = KECCAK256_TEXT(url).slice(2) + '.sol';
        const cacheUri = vscode.Uri.joinPath(this.context.globalStorageUri, 'imports-cache', cacheKey);
        const diskText = await READ_URI_TEXT(cacheUri);
        if (diskText !== null)
        {
            this.memoryCache.set(url, diskText);
            this.keyToUri.set(url, cacheUri);
            return diskText;
        }

        const promise = this.performRemoteFetch(url, maxBytes, cacheUri);
        this.inflightFetches.set(url, promise);
        try
        {
            return await promise;
        }
        finally
        {
            this.inflightFetches.delete(url);
        }
    }

    /**
     * @param {string} url
     * @param {number} maxBytes
     * @param {vscode.Uri} cacheUri
     * @returns {Promise<string | null>}
     */
    async performRemoteFetch(url, maxBytes, cacheUri)
    {
        try
        {
            const response = await fetch(url, { method: 'GET', mode: 'cors' });
            if (!response.ok)
            {
                return null;
            }
            const contentLengthHeader = response.headers.get('content-length');
            if (contentLengthHeader && Number(contentLengthHeader) > maxBytes)
            {
                this.output.appendLine('[imports] Blocked oversized remote import: ' + url);
                return null;
            }
            const text = await response.text();
            if (text.length > maxBytes)
            {
                this.output.appendLine('[imports] Blocked oversized remote import body: ' + url);
                return null;
            }
            this.memoryCache.set(url, text);
            this.keyToUri.set(url, cacheUri);
            await WRITE_URI_TEXT(cacheUri, text);
            return text;
        }
        catch (err)
        {
            this.output.appendLine('[imports] Fetch failed for ' + url + ': ' + String(err));
            return null;
        }
    }

    /**
     * Resolves a single import path relative to importing source key.
     * @param {string} importPath
     * @param {string} importerKey
     * @param {vscode.WorkspaceFolder | undefined} folder
     * @param {Array<{ prefix: string, target: string }>} remappings
     * @returns {Promise<{ resolvedKey: string, content: string, uri: vscode.Uri | null } | null>}
     */
    async resolveSingleImport(importPath, importerKey, folder, remappings)
    {
        const config = vscode.workspace.getConfiguration('openSolidity');
        const allowRemote = Boolean(config.get('enableRemoteImports', true)) && vscode.workspace.isTrusted;
        const writeDeps = Boolean(config.get('writeDepsToWorkspace', false));
        const ipfsGateways = config.get('ipfsGateways', ['https://ipfs.io/ipfs/', 'https://dweb.link/ipfs/']);
        const maxBytes = Number(config.get('maxRemoteFileBytes', 1048576));

        // 1. Direct remote URL import
        if (IS_REMOTE_IMPORT(importPath))
        {
            if (!allowRemote)
            {
                return null;
            }
            const urls = EXPAND_REMOTE_URLS(importPath, ipfsGateways);
            for (let i = 0; i < urls.length; i = i + 1)
            {
                const text = await this.fetchRemoteWithCache(urls[i], maxBytes);
                if (text !== null)
                {
                    let uri = this.keyToUri.get(urls[i]) || null;
                    if (folder && writeDeps)
                    {
                        const depsPath = JOIN_POSIX_PATH('.deps', KECCAK256_TEXT(importPath).slice(2, 18) + '.sol');
                        const depsUri = vscode.Uri.joinPath(folder.uri, depsPath);
                        await WRITE_URI_TEXT(depsUri, text);
                        uri = depsUri;
                    }
                    return { resolvedKey: importPath, content: text, uri: uri };
                }
            }
            return null;
        }

        // 2. Relative import from remote file
        if (IS_REMOTE_IMPORT(importerKey) && (importPath.startsWith('./') || importPath.startsWith('../')))
        {
            try
            {
                const resolvedUrl = new URL(importPath, importerKey).toString();
                if (!allowRemote)
                {
                    return null;
                }
                const text = await this.fetchRemoteWithCache(resolvedUrl, maxBytes);
                if (text !== null)
                {
                    return {
                        resolvedKey: resolvedUrl,
                        content: text,
                        uri: this.keyToUri.get(resolvedUrl) || null
                    };
                }
            }
            catch (_err)
            {
                return null;
            }
            return null;
        }

        // 3. Apply explicit / foundry remappings
        const candidates = [];
        for (let i = 0; i < remappings.length; i = i + 1)
        {
            if (importPath.startsWith(remappings[i].prefix))
            {
                candidates.push(remappings[i].target + importPath.slice(remappings[i].prefix.length));
            }
        }

        // 4. Relative resolution inside workspace
        if (importPath.startsWith('./') || importPath.startsWith('../'))
        {
            const baseDir = DIRNAME_POSIX_PATH(importerKey);
            candidates.push(RESOLVE_POSIX_PATH(baseDir, importPath));
        }
        else
        {
            candidates.push(CANONICAL_SOURCE_KEY(importPath));
            candidates.push(JOIN_POSIX_PATH('node_modules', importPath));
            candidates.push(JOIN_POSIX_PATH('lib', importPath));
            candidates.push(JOIN_POSIX_PATH('.deps', 'npm', importPath));
            const slashIdx = importPath.indexOf('/');
            if (slashIdx !== -1 && !importPath.startsWith('@'))
            {
                const pkg = importPath.slice(0, slashIdx);
                const rest = importPath.slice(slashIdx + 1);
                candidates.push(JOIN_POSIX_PATH('lib', pkg, 'src', rest));
                candidates.push(JOIN_POSIX_PATH('lib', pkg, 'contracts', rest));
            }
        }

        // Check local workspace FS & open editors
        for (let i = 0; i < candidates.length; i = i + 1)
        {
            const candKey = CANONICAL_SOURCE_KEY(candidates[i]);
            if (folder)
            {
                const fileUri = vscode.Uri.joinPath(folder.uri, candKey);
                const text = await READ_URI_TEXT(fileUri);
                if (text !== null)
                {
                    this.keyToUri.set(candKey, fileUri);
                    return { resolvedKey: candKey, content: text, uri: fileUri };
                }
            }
            else if (candKey.startsWith('/'))
            {
                const absUri = vscode.Uri.file(candKey);
                const text = await READ_URI_TEXT(absUri);
                if (text !== null)
                {
                    this.keyToUri.set(candKey, absUri);
                    return { resolvedKey: candKey, content: text, uri: absUri };
                }
            }
        }

        // 5. Remote npm / open-source fallback for bare imports (Remix-style @openzeppelin, @uniswap, etc.)
        if (allowRemote && !importPath.startsWith('./') && !importPath.startsWith('../'))
        {
            const urls = EXPAND_REMOTE_URLS(importPath, ipfsGateways);
            for (let i = 0; i < urls.length; i = i + 1)
            {
                const text = await this.fetchRemoteWithCache(urls[i], maxBytes);
                if (text !== null)
                {
                    let uri = this.keyToUri.get(urls[i]) || null;
                    if (folder && writeDeps)
                    {
                        const depsRel = JOIN_POSIX_PATH('.deps', 'npm', importPath);
                        const depsUri = vscode.Uri.joinPath(folder.uri, depsRel);
                        await WRITE_URI_TEXT(depsUri, text);
                        uri = depsUri;
                    }
                    this.keyToUri.set(CANONICAL_SOURCE_KEY(importPath), uri);
                    return { resolvedKey: CANONICAL_SOURCE_KEY(importPath), content: text, uri: uri };
                }
            }
        }

        return null;
    }

    /**
     * Walks the full import graph starting from rootDocument asynchronously.
     * Returns normalized Standard JSON `sources` map plus missing import errors.
     * @param {vscode.TextDocument} rootDocument
     * @returns {Promise<{ rootKey: string, sources: Record<string, { content: string }>, keyToUri: Map<string, vscode.Uri>, missing: Array<{ importer: string, importPath: string }> }>}
     */
    async collectImportGraph(rootDocument)
    {
        const config = vscode.workspace.getConfiguration('openSolidity');
        const maxDepth = Number(config.get('maxImportDepth', 24));
        const folder = vscode.workspace.getWorkspaceFolder(rootDocument.uri);
        const remappings = await this.loadRemappings(folder);

        const rootKey = this.uriToSourceKey(rootDocument.uri, folder);
        /** @type {Record<string, { content: string }>} */
        const sources = {};
        /** @type {Map<string, vscode.Uri>} */
        const localKeyToUri = new Map();
        /** @type {Set<string>} */
        const visited = new Set();
        /** @type {Array<{ importer: string, importPath: string }>} */
        const missing = [];

        const rootContent = rootDocument.getText();
        sources[rootKey] = { content: rootContent };
        localKeyToUri.set(rootKey, rootDocument.uri);
        this.keyToUri.set(rootKey, rootDocument.uri);

        /** @type {Array<{ key: string, content: string, depth: number }>} */
        const queue = [{ key: rootKey, content: rootContent, depth: 0 }];
        visited.add(rootKey);

        while (queue.length > 0)
        {
            const item = queue.shift();
            if (!item || item.depth >= maxDepth)
            {
                continue;
            }
            const imports = PARSE_IMPORTS(item.content);
            for (let i = 0; i < imports.length; i = i + 1)
            {
                const imp = imports[i];
                const resolved = await this.resolveSingleImport(imp.path, item.key, folder, remappings);
                if (!resolved)
                {
                    missing.push({ importer: item.key, importPath: imp.path });
                    continue;
                }
                if (!sources[resolved.resolvedKey])
                {
                    sources[resolved.resolvedKey] = { content: resolved.content };
                }
                // Also register alias under original import string if different (helps solc match import verbatim)
                const cleanImp = CANONICAL_SOURCE_KEY(imp.path);
                if (cleanImp !== resolved.resolvedKey && !imp.path.startsWith('.'))
                {
                    if (!sources[cleanImp])
                    {
                        sources[cleanImp] = { content: resolved.content };
                    }
                }
                if (resolved.uri)
                {
                    localKeyToUri.set(resolved.resolvedKey, resolved.uri);
                    this.keyToUri.set(resolved.resolvedKey, resolved.uri);
                    if (cleanImp !== resolved.resolvedKey && !imp.path.startsWith('.'))
                    {
                        localKeyToUri.set(cleanImp, resolved.uri);
                    }
                }
                if (!visited.has(resolved.resolvedKey))
                {
                    visited.add(resolved.resolvedKey);
                    queue.push({ key: resolved.resolvedKey, content: resolved.content, depth: item.depth + 1 });
                }
            }
        }

        return {
            rootKey: rootKey,
            sources: sources,
            keyToUri: localKeyToUri,
            missing: missing
        };
    }
}

module.exports = {
    ImportResolver,
    EXPAND_REMOTE_URLS,
    PARSE_REMAPPINGS_TEXT,
    PARSE_FOUNDRY_REMAPPINGS
};
