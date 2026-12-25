// @ts-check
'use strict';

/**
 * Parses a semantic version string like '0.9.0', 'v0.8.39+commit.xyz', or '0.8'.
 * @param {string} raw
 * @returns {{ major: number, minor: number, patch: number, parts: number } | null}
 */
function PARSE_VERSION(raw)
{
    const match = (raw || '').trim().match(/^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?/);
    if (!match)
    {
        return null;
    }
    const major = Number(match[1]);
    let minor = 0;
    let patch = 0;
    let parts = 1;
    if (match[2] !== undefined)
    {
        minor = Number(match[2]);
        parts = 2;
    }
    if (match[3] !== undefined)
    {
        patch = Number(match[3]);
        parts = 3;
    }
    return { major: major, minor: minor, patch: patch, parts: parts };
}

/**
 * Compares two parsed versions. Returns -1, 0, or 1.
 * @param {{ major: number, minor: number, patch: number }} a
 * @param {{ major: number, minor: number, patch: number }} b
 * @returns {number}
 */
function COMPARE_VERSIONS(a, b)
{
    if (a.major !== b.major)
    {
        if (a.major < b.major)
        {
            return -1;
        }
        return 1;
    }
    if (a.minor !== b.minor)
    {
        if (a.minor < b.minor)
        {
            return -1;
        }
        return 1;
    }
    if (a.patch !== b.patch)
    {
        if (a.patch < b.patch)
        {
            return -1;
        }
        return 1;
    }
    return 0;
}

/**
 * Evaluates a single comparator token such as '^0.8.24', '>=0.8.0', '<0.10.0', '=0.9.0', '~0.8.30', '0.9.0'.
 * @param {{ major: number, minor: number, patch: number }} version
 * @param {string} comparator
 * @returns {boolean}
 */
function SATISFIES_COMPARATOR(version, comparator)
{
    const trimmed = comparator.trim();
    if (!trimmed || trimmed === '*')
    {
        return true;
    }
    const match = trimmed.match(/^(\^|~|>=|<=|>|<|=)?\s*(.+)$/);
    if (!match)
    {
        return false;
    }
    const op = match[1] || '=';
    const target = PARSE_VERSION(match[2]);
    if (!target)
    {
        return false;
    }
    const cmp = COMPARE_VERSIONS(version, target);

    if (op === '=')
    {
        if (target.parts === 1)
        {
            return version.major === target.major;
        }
        if (target.parts === 2)
        {
            return version.major === target.major && version.minor === target.minor;
        }
        return cmp === 0;
    }
    if (op === '>')
    {
        return cmp > 0;
    }
    if (op === '>=')
    {
        return cmp >= 0;
    }
    if (op === '<')
    {
        return cmp < 0;
    }
    if (op === '<=')
    {
        return cmp <= 0;
    }
    if (op === '^')
    {
        if (cmp < 0)
        {
            return false;
        }
        if (target.major > 0)
        {
            return version.major === target.major;
        }
        if (target.minor > 0)
        {
            return version.major === 0 && version.minor === target.minor;
        }
        return version.major === 0 && version.minor === 0 && version.patch === target.patch;
    }
    if (op === '~')
    {
        if (cmp < 0)
        {
            return false;
        }
        if (target.parts === 1)
        {
            return version.major === target.major;
        }
        return version.major === target.major && version.minor === target.minor;
    }
    return false;
}

/**
 * Evaluates a Solidity pragma version expression (supports '||', space AND, caret, tilde, comparisons).
 * @param {string} versionStr
 * @param {string} pragmaExpr
 * @returns {boolean}
 */
function MATCHES_PRAGMA(versionStr, pragmaExpr)
{
    const parsed = PARSE_VERSION(versionStr);
    if (!parsed)
    {
        return false;
    }
    if (!pragmaExpr || !pragmaExpr.trim())
    {
        return true;
    }
    const normalized = pragmaExpr
        .replace(/(\^|~|>=|<=|>|<|=)\s+/g, '$1')
        .trim();
    const orGroups = normalized.split('||');
    for (let i = 0; i < orGroups.length; i = i + 1)
    {
        const group = orGroups[i].trim();
        if (!group)
        {
            continue;
        }
        const tokens = group.split(/\s+/);
        let allMatch = true;
        for (let j = 0; j < tokens.length; j = j + 1)
        {
            if (!SATISFIES_COMPARATOR(parsed, tokens[j]))
            {
                allMatch = false;
                break;
            }
        }
        if (allMatch)
        {
            return true;
        }
    }
    return false;
}

/**
 * Picks the highest non-nightly compiler build matching all supplied pragma expressions.
 * @param {Array<{ version: string, longVersion: string, path: string }>} builds
 * @param {Array<string>} pragmas
 * @returns {{ version: string, longVersion: string, path: string } | null}
 */
function PICK_BEST_COMPILER_BUILD(builds, pragmas)
{
    if (!builds || builds.length === 0)
    {
        return null;
    }
    const matching = [];
    for (let i = 0; i < builds.length; i = i + 1)
    {
        const build = builds[i];
        let ok = true;
        for (let j = 0; j < pragmas.length; j = j + 1)
        {
            if (!MATCHES_PRAGMA(build.version, pragmas[j]))
            {
                ok = false;
                break;
            }
        }
        if (ok)
        {
            matching.push(build);
        }
    }
    if (matching.length === 0)
    {
        return null;
    }
    matching.sort(function (a, b)
    {
        const pa = PARSE_VERSION(a.version);
        const pb = PARSE_VERSION(b.version);
        if (!pa || !pb)
        {
            return 0;
        }
        return COMPARE_VERSIONS(pb, pa);
    });
    return matching[0];
}

/**
 * Returns true if version is >= 0.9.0.
 * @param {string} versionStr
 * @returns {boolean}
 */
function IS_SOLIDITY_09_OR_LATER(versionStr)
{
    const parsed = PARSE_VERSION(versionStr);
    if (!parsed)
    {
        return false;
    }
    return COMPARE_VERSIONS(parsed, { major: 0, minor: 9, patch: 0 }) >= 0;
}

module.exports = {
    PARSE_VERSION,
    COMPARE_VERSIONS,
    SATISFIES_COMPARATOR,
    MATCHES_PRAGMA,
    PICK_BEST_COMPILER_BUILD,
    IS_SOLIDITY_09_OR_LATER
};
