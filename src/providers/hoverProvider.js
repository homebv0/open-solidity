// @ts-check
'use strict';

const vscode = require('vscode');
const { BUILTIN_FUNCTIONS, GLOBAL_MEMBERS, ERROR_CODE_DOCS, YUL_OPCODE_DOCS } = require('../core/constants');
const { CHECK_EIP55_CHECKSUM } = require('../core/hashUtils');
const { CANONICAL_SOURCE_KEY } = require('../core/posixPath');

/**
 * Formats Ether/wei conversions when hovering numeric literals with units.
 * @param {string} lineText
 * @param {number} character
 * @returns {string | null}
 */
function FORMAT_NUMERIC_UNIT_HOVER(lineText, character)
{
    const regex = /\b(\d[\d_]*)\s*(wei|gwei|ether|seconds|minutes|hours|days|weeks)\b/g;
    let match = regex.exec(lineText);
    while (match !== null)
    {
        const start = match.index;
        const end = start + match[0].length;
        if (character >= start && character <= end)
        {
            const rawNum = match[1].replace(/_/g, '');
            const unit = match[2];
            try
            {
                const big = BigInt(rawNum);
                if (unit === 'ether')
                {
                    return '**' + match[0] + '** = `' + (big * BigInt('1000000000000000000')).toString() + ' wei` (`' + (big * BigInt('1000000000')).toString() + ' gwei`)';
                }
                if (unit === 'gwei')
                {
                    return '**' + match[0] + '** = `' + (big * BigInt('1000000000')).toString() + ' wei`';
                }
                if (unit === 'minutes')
                {
                    return '**' + match[0] + '** = `' + (big * BigInt(60)).toString() + ' seconds`';
                }
                if (unit === 'hours')
                {
                    return '**' + match[0] + '** = `' + (big * BigInt(3600)).toString() + ' seconds`';
                }
                if (unit === 'days')
                {
                    return '**' + match[0] + '** = `' + (big * BigInt(86400)).toString() + ' seconds`';
                }
                if (unit === 'weeks')
                {
                    return '**' + match[0] + '** = `' + (big * BigInt(604800)).toString() + ' seconds`';
                }
            }
            catch (_err)
            {
                return null;
            }
        }
        match = regex.exec(lineText);
    }
    return null;
}

/**
 * Rich Remix-style hover provider:
 * - AST symbol signature, visibility, mutability, NatSpec docs
 * - Keccak-256 4-byte selector / event topic0 hash
 * - Compiler gas estimates
 * - Solidity compiler error code docs (like Remix's error tooltip)
 * - EIP-55 address checksum check
 * - Built-in functions, globals, Yul opcodes, numeric unit conversions
 */
class SolidityHoverProvider
{
    /**
     * @param {import('../core/astIndex').AstIndex} astIndex
     * @param {import('../compiler/importResolver').ImportResolver} importResolver
     */
    constructor(astIndex, importResolver)
    {
        this.astIndex = astIndex;
        this.importResolver = importResolver;
    }

    /**
     * @param {vscode.TextDocument} document
     * @param {vscode.Position} position
     * @returns {vscode.Hover | undefined}
     */
    provideHover(document, position)
    {
        const lineText = document.lineAt(position.line).text;

        // 1. Numeric unit hover
        const unitHover = FORMAT_NUMERIC_UNIT_HOVER(lineText, position.character);
        if (unitHover)
        {
            return new vscode.Hover(new vscode.MarkdownString(unitHover));
        }

        // 2. Address literal EIP-55 hover
        const addrRange = document.getWordRangeAtPosition(position, /0x[0-9a-fA-F]{40}/);
        if (addrRange)
        {
            const literal = document.getText(addrRange);
            const info = CHECK_EIP55_CHECKSUM(literal);
            const md = new vscode.MarkdownString();
            md.appendMarkdown('**Ethereum Address Literal**\n\n');
            if (info.checksummed)
            {
                md.appendCodeblock(info.checksummed, 'text');
                if (info.hasMixedCase && !info.valid)
                {
                    md.appendMarkdown('⚠ Invalid EIP-55 mixed-case checksum.');
                }
                else
                {
                    md.appendMarkdown('✓ Valid address format (EIP-55 checksum validated locally).');
                }
            }
            return new vscode.Hover(md, addrRange);
        }

        const wordRange = document.getWordRangeAtPosition(position);
        if (!wordRange)
        {
            return undefined;
        }
        const word = document.getText(wordRange);

        // 3. Solidity compiler error code hover (e.g., 1878, 3420, 2443)
        if (ERROR_CODE_DOCS[word])
        {
            const md = new vscode.MarkdownString();
            md.appendMarkdown('**Solidity Diagnostic Code `' + word + '`**\n\n' + ERROR_CODE_DOCS[word]);
            return new vscode.Hover(md, wordRange);
        }

        // 4. AST declaration / reference hover
        const folder = vscode.workspace.getWorkspaceFolder(document.uri);
        const sourceKey = CANONICAL_SOURCE_KEY(this.importResolver.uriToSourceKey(document.uri, folder));
        const decl = this.astIndex.findDeclarationAt(sourceKey, position.line, position.character);
        if (decl)
        {
            const md = new vscode.MarkdownString();
            const headerParts = [];
            if (decl.parentName)
            {
                headerParts.push(decl.parentName + '.');
            }
            let sigLine = decl.kind + ' ' + headerParts.join('') + decl.name;
            if (decl.canonicalSignature)
            {
                sigLine = decl.kind + ' ' + decl.canonicalSignature;
            }
            if (decl.visibility)
            {
                sigLine = sigLine + ' ' + decl.visibility;
            }
            if (decl.stateMutability)
            {
                sigLine = sigLine + ' ' + decl.stateMutability;
            }
            if (decl.typeString && decl.kind !== 'function' && decl.kind !== 'contract')
            {
                sigLine = decl.typeString + ' ' + decl.name;
            }
            md.appendCodeblock(sigLine, 'solidity');

            if (decl.selector)
            {
                md.appendMarkdown('**Selector (Keccak-256):** `' + decl.selector + '`\n\n');
            }
            if (decl.topic0)
            {
                md.appendMarkdown('**Event topic0 (Keccak-256):** `' + decl.topic0 + '`\n\n');
            }
            if (decl.gasEstimate)
            {
                md.appendMarkdown('**Estimated Gas:** `' + decl.gasEstimate + '`\n\n');
            }
            if (decl.documentation)
            {
                md.appendMarkdown('---\n\n' + decl.documentation);
            }
            return new vscode.Hover(md, wordRange);
        }

        // 5. Global member hover (msg.sender, block.timestamp, abi.encode, ...)
        const beforeWord = lineText.slice(0, wordRange.start.character);
        const memberMatch = beforeWord.match(/\b(msg|block|tx|abi)\.$/);
        if (memberMatch)
        {
            const list = GLOBAL_MEMBERS[memberMatch[1]] || [];
            for (let i = 0; i < list.length; i = i + 1)
            {
                if (list[i].name === word)
                {
                    const md = new vscode.MarkdownString();
                    md.appendCodeblock(list[i].type, 'solidity');
                    md.appendMarkdown(list[i].doc);
                    return new vscode.Hover(md, wordRange);
                }
            }
        }

        // 6. Built-in functions
        if (BUILTIN_FUNCTIONS[word])
        {
            const b = BUILTIN_FUNCTIONS[word];
            const md = new vscode.MarkdownString();
            md.appendCodeblock(b.sig, 'solidity');
            md.appendMarkdown(b.doc);
            return new vscode.Hover(md, wordRange);
        }

        // 7. Yul opcode docs
        if (YUL_OPCODE_DOCS[word])
        {
            const md = new vscode.MarkdownString();
            md.appendMarkdown('**Yul / EVM Opcode**\n\n');
            md.appendCodeblock(YUL_OPCODE_DOCS[word], 'yul');
            return new vscode.Hover(md, wordRange);
        }

        return undefined;
    }
}

module.exports = {
    SolidityHoverProvider
};
