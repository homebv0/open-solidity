// @ts-check
'use strict';

const { PARSE_IMPORTS, PARSE_PRAGMAS, FIND_SPDX_HEADER, STRIP_COMMENTS_KEEP_OFFSETS } = require('../core/lexer');
const { DIRNAME_POSIX_PATH, RESOLVE_POSIX_PATH, CANONICAL_SOURCE_KEY } = require('../core/posixPath');

/**
 * Recursive DFS helper ordering imports topologically before their dependents.
 * @param {string} sourceKey
 * @param {Record<string, { content: string }>} sources
 * @param {Set<string>} visited
 * @param {Array<string>} order
 */
function VISIT_IMPORT_NODE(sourceKey, sources, visited, order)
{
    if (visited.has(sourceKey) || !sources[sourceKey])
    {
        return;
    }
    visited.add(sourceKey);
    const content = sources[sourceKey].content;
    const imports = PARSE_IMPORTS(content);
    const baseDir = DIRNAME_POSIX_PATH(sourceKey);
    for (let i = 0; i < imports.length; i = i + 1)
    {
        const imp = imports[i].path;
        let resolvedKey = CANONICAL_SOURCE_KEY(imp);
        if (imp.startsWith('./') || imp.startsWith('../'))
        {
            resolvedKey = CANONICAL_SOURCE_KEY(RESOLVE_POSIX_PATH(baseDir, imp));
        }
        if (sources[resolvedKey])
        {
            VISIT_IMPORT_NODE(resolvedKey, sources, visited, order);
        }
        else if (sources[imp])
        {
            VISIT_IMPORT_NODE(imp, sources, visited, order);
        }
    }
    order.push(sourceKey);
}

/**
 * Strips import statements accurately using the comment-aware lexer spans.
 * @param {string} body
 * @returns {string}
 */
function REMOVE_IMPORT_STATEMENTS(body)
{
    const imports = PARSE_IMPORTS(body);
    if (imports.length === 0)
    {
        return body;
    }
    let out = '';
    let cursor = 0;
    for (let i = 0; i < imports.length; i = i + 1)
    {
        const imp = imports[i];
        out = out + body.slice(cursor, imp.start);
        cursor = imp.end;
    }
    out = out + body.slice(cursor);
    return out;
}

/**
 * Flattens a pre-resolved import graph into a single Solidity source file.
 * Deduplicates SPDX headers, pragma directives, and preserves topological import order.
 * @param {string} rootKey
 * @param {Record<string, { content: string }>} sources
 * @returns {string}
 */
function FLATTEN_SOURCES(rootKey, sources)
{
    /** @type {Set<string>} */
    const visited = new Set();
    /** @type {Array<string>} */
    const order = [];

    VISIT_IMPORT_NODE(rootKey, sources, visited, order);

    let spdxValue = 'MIT';
    let primaryPragma = '';
    let rootText = '';
    if (sources[rootKey])
    {
        rootText = sources[rootKey].content;
    }
    const rootSpdx = FIND_SPDX_HEADER(rootText);
    if (rootSpdx.found && rootSpdx.value)
    {
        spdxValue = rootSpdx.value;
    }
    const rootPragmas = PARSE_PRAGMAS(rootText);
    for (let i = 0; i < rootPragmas.length; i = i + 1)
    {
        if (rootPragmas[i].kind === 'solidity')
        {
            primaryPragma = rootPragmas[i].value;
            break;
        }
    }

    const chunks = [];
    chunks.push('// Sources flattened by Open Solidity');
    chunks.push('// SPDX-License-Identifier: ' + spdxValue);
    if (primaryPragma)
    {
        chunks.push('pragma solidity ' + primaryPragma + ';');
    }
    chunks.push('');

    for (let i = 0; i < order.length; i = i + 1)
    {
        const key = order[i];
        let body = REMOVE_IMPORT_STATEMENTS(sources[key].content);
        body = body.replace(/^\s*\/\/\s*SPDX-License-Identifier\s*:[^\r\n]*\r?\n?/gm, '');
        body = body.replace(/^\s*pragma\s+solidity\s+[^;]+;\s*\r?\n?/gm, '');
        chunks.push('// File: ' + key);
        chunks.push('');
        chunks.push(body.trim());
        chunks.push('');
    }
    void STRIP_COMMENTS_KEEP_OFFSETS;
    return chunks.join('\n');
}

module.exports = {
    FLATTEN_SOURCES
};
