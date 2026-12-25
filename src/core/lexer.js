// @ts-check
'use strict';

/**
 * Replaces comments (// and /* *\/) with spaces while keeping newlines and exact character offsets intact.
 * Preserves string contents or optionally masks strings to spaces for code scanning.
 * @param {string} text
 * @param {boolean} [maskStrings]
 * @returns {string}
 */
function STRIP_COMMENTS_KEEP_OFFSETS(text, maskStrings)
{
    const chars = text.split('');
    const len = chars.length;
    let i = 0;
    while (i < len)
    {
        const ch = chars[i];
        let next = '';
        if (i + 1 < len)
        {
            next = chars[i + 1];
        }
        if (ch === '/' && next === '/')
        {
            chars[i] = ' ';
            chars[i + 1] = ' ';
            i = i + 2;
            while (i < len && chars[i] !== '\n' && chars[i] !== '\r')
            {
                chars[i] = ' ';
                i = i + 1;
            }
            continue;
        }
        if (ch === '/' && next === '*')
        {
            chars[i] = ' ';
            chars[i + 1] = ' ';
            i = i + 2;
            while (i < len)
            {
                if (chars[i] === '*' && i + 1 < len && chars[i + 1] === '/')
                {
                    chars[i] = ' ';
                    chars[i + 1] = ' ';
                    i = i + 2;
                    break;
                }
                if (chars[i] !== '\n' && chars[i] !== '\r')
                {
                    chars[i] = ' ';
                }
                i = i + 1;
            }
            continue;
        }
        if (ch === '"' || ch === "'")
        {
            const quote = ch;
            if (maskStrings)
            {
                chars[i] = ' ';
            }
            i = i + 1;
            while (i < len)
            {
                if (chars[i] === '\\' && i + 1 < len)
                {
                    if (maskStrings)
                    {
                        chars[i] = ' ';
                        if (chars[i + 1] !== '\n' && chars[i + 1] !== '\r')
                        {
                            chars[i + 1] = ' ';
                        }
                    }
                    i = i + 2;
                    continue;
                }
                if (chars[i] === quote)
                {
                    if (maskStrings)
                    {
                        chars[i] = ' ';
                    }
                    i = i + 1;
                    break;
                }
                if (maskStrings && chars[i] !== '\n' && chars[i] !== '\r')
                {
                    chars[i] = ' ';
                }
                i = i + 1;
            }
            continue;
        }
        i = i + 1;
    }
    return chars.join('');
}

/**
 * Extracts all import statements while ignoring comments and string literals.
 * Supports:
 * - import "path";
 * - import "path" as Alias;
 * - import * as Alias from "path";
 * - import { A, B as C } from "path";
 * @param {string} text
 * @returns {Array<{ path: string, start: number, end: number, pathStart: number, pathEnd: number, symbols: Array<string> }>}
 */
function PARSE_IMPORTS(text)
{
    const cleaned = STRIP_COMMENTS_KEEP_OFFSETS(text, false);
    const results = [];
    const pattern = /\bimport\s+([^;]*?)\s*;/g;
    let match = pattern.exec(cleaned);
    while (match !== null)
    {
        const stmt = match[1];
        const stmtStart = match.index;
        const stmtEnd = match.index + match[0].length;
        const fromMatch = stmt.match(/from\s+(['"])([^'"]+)\1/);
        const directMatch = stmt.match(/^(['"])([^'"]+)\1/);
        let targetMatch = null;
        let symbols = [];
        if (fromMatch)
        {
            targetMatch = fromMatch;
            const braceMatch = stmt.match(/\{([^}]*)\}/);
            if (braceMatch)
            {
                const rawSyms = braceMatch[1].split(',');
                for (let s = 0; s < rawSyms.length; s = s + 1)
                {
                    const part = rawSyms[s].trim();
                    if (part)
                    {
                        symbols.push(part);
                    }
                }
            }
        }
        else if (directMatch)
        {
            targetMatch = directMatch;
        }
        if (targetMatch)
        {
            const importPath = targetMatch[2];
            const quoteIdx = match[0].indexOf(targetMatch[1] + importPath + targetMatch[1]);
            const pathStart = stmtStart + quoteIdx + 1;
            const pathEnd = pathStart + importPath.length;
            results.push({
                path: importPath,
                start: stmtStart,
                end: stmtEnd,
                pathStart: pathStart,
                pathEnd: pathEnd,
                symbols: symbols
            });
        }
        match = pattern.exec(cleaned);
    }
    return results;
}

/**
 * Extracts all pragma directives from Solidity source.
 * @param {string} text
 * @returns {Array<{ kind: string, value: string, start: number, end: number }>}
 */
function PARSE_PRAGMAS(text)
{
    const cleaned = STRIP_COMMENTS_KEEP_OFFSETS(text, true);
    const pragmas = [];
    const regex = /\bpragma\s+([a-zA-Z0-9_]+)\s+([^;]+);/g;
    let match = regex.exec(cleaned);
    while (match !== null)
    {
        pragmas.push({
            kind: match[1].trim(),
            value: match[2].trim(),
            start: match.index,
            end: match.index + match[0].length
        });
        match = regex.exec(cleaned);
    }
    return pragmas;
}

/**
 * Checks whether an SPDX-License-Identifier comment exists.
 * @param {string} text
 * @returns {{ found: boolean, value: string | null, start: number, end: number }}
 */
function FIND_SPDX_HEADER(text)
{
    const match = text.match(/\/\/\s*SPDX-License-Identifier\s*:\s*([^\r\n]+)/);
    if (!match)
    {
        return { found: false, value: null, start: 0, end: 0 };
    }
    return {
        found: true,
        value: match[1].trim(),
        start: match.index || 0,
        end: (match.index || 0) + match[0].length
    };
}

/**
 * Finds all 40-hex-character Ethereum address literals outside comments and strings.
 * @param {string} text
 * @returns {Array<{ literal: string, start: number, end: number }>}
 */
function FIND_ADDRESS_LITERALS(text)
{
    const cleaned = STRIP_COMMENTS_KEEP_OFFSETS(text, true);
    const results = [];
    const regex = /\b(0x[0-9a-fA-F]{40})\b/g;
    let match = regex.exec(cleaned);
    while (match !== null)
    {
        results.push({
            literal: match[1],
            start: match.index,
            end: match.index + match[1].length
        });
        match = regex.exec(cleaned);
    }
    return results;
}

/**
 * Builds line-start offset index for fast offset <-> line/column conversions.
 * @param {string} text
 * @returns {Array<number>}
 */
function BUILD_LINE_STARTS(text)
{
    const starts = [0];
    for (let i = 0; i < text.length; i = i + 1)
    {
        if (text.charCodeAt(i) === 10)
        {
            starts.push(i + 1);
        }
    }
    return starts;
}

/**
 * Converts a UTF-16 JS character offset to 0-based { line, character }.
 * @param {Array<number>} lineStarts
 * @param {number} offset
 * @returns {{ line: number, character: number }}
 */
function OFFSET_TO_LINE_COL(lineStarts, offset)
{
    let clamped = offset;
    if (clamped < 0)
    {
        clamped = 0;
    }
    let low = 0;
    let high = lineStarts.length - 1;
    while (low <= high)
    {
        const mid = (low + high) >> 1;
        if (lineStarts[mid] <= clamped)
        {
            low = mid + 1;
        }
        else
        {
            high = mid - 1;
        }
    }
    let line = low - 1;
    if (line < 0)
    {
        line = 0;
    }
    return {
        line: line,
        character: clamped - lineStarts[line]
    };
}

/**
 * Maps a UTF-8 byte offset from solc AST/error sourceLocation to a JS UTF-16 character offset.
 * Critical when source files contain multi-byte UTF-8 characters (emojis, accented letters, symbols).
 * @param {string} text
 * @param {number} byteOffset
 * @returns {number}
 */
function UTF8_BYTE_OFFSET_TO_CHAR_OFFSET(text, byteOffset)
{
    if (byteOffset <= 0)
    {
        return 0;
    }
    let bytes = 0;
    let i = 0;
    while (i < text.length && bytes < byteOffset)
    {
        const code = text.codePointAt(i);
        let step = 1;
        let byteSize = 1;
        if (code !== undefined)
        {
            if (code > 0xFFFF)
            {
                step = 2;
                byteSize = 4;
            }
            else if (code > 0x7FF)
            {
                byteSize = 3;
            }
            else if (code > 0x7F)
            {
                byteSize = 2;
            }
        }
        bytes = bytes + byteSize;
        i = i + step;
    }
    return i;
}

/**
 * Finds comment // region / // endregion pairs for folding.
 * @param {string} text
 * @returns {Array<{ startLine: number, endLine: number }>}
 */
function FIND_REGIONS(text)
{
    const lines = text.split(/\r?\n/);
    const stack = [];
    const regions = [];
    for (let i = 0; i < lines.length; i = i + 1)
    {
        if (/^\s*\/\/\s*#?region\b/.test(lines[i]))
        {
            stack.push(i);
        }
        else if (/^\s*\/\/\s*#?endregion\b/.test(lines[i]) && stack.length > 0)
        {
            const start = stack.pop();
            if (start !== undefined && i > start)
            {
                regions.push({ startLine: start, endLine: i });
            }
        }
    }
    return regions;
}

module.exports = {
    STRIP_COMMENTS_KEEP_OFFSETS,
    PARSE_IMPORTS,
    PARSE_PRAGMAS,
    FIND_SPDX_HEADER,
    FIND_ADDRESS_LITERALS,
    BUILD_LINE_STARTS,
    OFFSET_TO_LINE_COL,
    UTF8_BYTE_OFFSET_TO_CHAR_OFFSET,
    FIND_REGIONS
};
