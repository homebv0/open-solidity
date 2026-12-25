// @ts-check
'use strict';

/**
 * Normalizes a POSIX-style path (resolves '.' and '..', collapses duplicate slashes).
 * Zero Node 'path' dependency so it runs identically in Desktop Node and Browser Web Workers.
 * @param {string} inputPath
 * @returns {string}
 */
function NORMALIZE_POSIX_PATH(inputPath)
{
    if (!inputPath)
    {
        return '.';
    }
    const clean = inputPath.replace(/\\/g, '/');
    const isAbsolute = clean.startsWith('/');
    const rawParts = clean.split('/');
    const stack = [];
    for (let i = 0; i < rawParts.length; i = i + 1)
    {
        const part = rawParts[i];
        if (!part || part === '.')
        {
            continue;
        }
        if (part === '..')
        {
            if (stack.length > 0 && stack[stack.length - 1] !== '..')
            {
                stack.pop();
            }
            else if (!isAbsolute)
            {
                stack.push('..');
            }
        }
        else
        {
            stack.push(part);
        }
    }
    const joined = stack.join('/');
    if (isAbsolute)
    {
        return '/' + joined;
    }
    if (!joined)
    {
        return '.';
    }
    return joined;
}

/**
 * @param {string} inputPath
 * @returns {string}
 */
function DIRNAME_POSIX_PATH(inputPath)
{
    const clean = (inputPath || '').replace(/\\/g, '/');
    const idx = clean.lastIndexOf('/');
    if (idx === -1)
    {
        return '.';
    }
    if (idx === 0)
    {
        return '/';
    }
    return clean.slice(0, idx);
}

/**
 * @param {string} inputPath
 * @returns {string}
 */
function BASENAME_POSIX_PATH(inputPath)
{
    const clean = (inputPath || '').replace(/\\/g, '/');
    const idx = clean.lastIndexOf('/');
    if (idx === -1)
    {
        return clean;
    }
    return clean.slice(idx + 1);
}

/**
 * @param {...string} segments
 * @returns {string}
 */
function JOIN_POSIX_PATH()
{
    const parts = [];
    for (let i = 0; i < arguments.length; i = i + 1)
    {
        const seg = arguments[i];
        if (seg && seg.length > 0)
        {
            parts.push(seg);
        }
    }
    return NORMALIZE_POSIX_PATH(parts.join('/'));
}

/**
 * Resolves relativePath against baseDir (POSIX semantics).
 * @param {string} baseDir
 * @param {string} relativePath
 * @returns {string}
 */
function RESOLVE_POSIX_PATH(baseDir, relativePath)
{
    if (!relativePath)
    {
        return NORMALIZE_POSIX_PATH(baseDir);
    }
    const cleanRel = relativePath.replace(/\\/g, '/');
    if (cleanRel.startsWith('/'))
    {
        return NORMALIZE_POSIX_PATH(cleanRel);
    }
    return JOIN_POSIX_PATH(baseDir, cleanRel);
}

/**
 * Computes relative POSIX path from fromDir to toFile.
 * @param {string} fromDir
 * @param {string} toFile
 * @returns {string}
 */
function RELATIVE_POSIX_PATH(fromDir, toFile)
{
    const normFrom = NORMALIZE_POSIX_PATH(fromDir).split('/').filter(Boolean);
    const normTo = NORMALIZE_POSIX_PATH(toFile).split('/').filter(Boolean);
    let common = 0;
    const minLen = Math.min(normFrom.length, normTo.length);
    while (common < minLen && normFrom[common] === normTo[common])
    {
        common = common + 1;
    }
    const resultParts = [];
    for (let i = common; i < normFrom.length; i = i + 1)
    {
        resultParts.push('..');
    }
    for (let i = common; i < normTo.length; i = i + 1)
    {
        resultParts.push(normTo[i]);
    }
    if (resultParts.length === 0)
    {
        return '.';
    }
    const joined = resultParts.join('/');
    if (!joined.startsWith('.') && !joined.startsWith('/'))
    {
        return './' + joined;
    }
    return joined;
}

/**
 * Checks whether a path is a remote URL (HTTP/HTTPS/IPFS).
 * @param {string} importPath
 * @returns {boolean}
 */
function IS_REMOTE_IMPORT(importPath)
{
    return (
        importPath.startsWith('https://') ||
        importPath.startsWith('http://') ||
        importPath.startsWith('ipfs://')
    );
}

/**
 * Normalizes a solc source key so './A.sol' and 'A.sol' never duplicate.
 * @param {string} key
 * @returns {string}
 */
function CANONICAL_SOURCE_KEY(key)
{
    if (!key)
    {
        return '';
    }
    if (IS_REMOTE_IMPORT(key))
    {
        return key;
    }
    const normalized = NORMALIZE_POSIX_PATH(key);
    if (normalized.startsWith('./'))
    {
        return normalized.slice(2);
    }
    return normalized;
}

module.exports = {
    NORMALIZE_POSIX_PATH,
    DIRNAME_POSIX_PATH,
    BASENAME_POSIX_PATH,
    JOIN_POSIX_PATH,
    RESOLVE_POSIX_PATH,
    RELATIVE_POSIX_PATH,
    IS_REMOTE_IMPORT,
    CANONICAL_SOURCE_KEY
};
