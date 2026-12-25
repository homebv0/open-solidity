// @ts-check
'use strict';

const vscode = require('vscode');
const {
    SOLIDITY_KEYWORDS,
    SOLIDITY_TYPES,
    SOLIDITY_UNITS,
    GLOBAL_MEMBERS,
    BUILTIN_FUNCTIONS,
    NATSPEC_TAGS,
    POPULAR_IMPORTS,
    SPDX_LICENSES
} = require('../core/constants');
const { RELATIVE_POSIX_PATH, DIRNAME_POSIX_PATH } = require('../core/posixPath');

/**
 * Provides Remix-parity completions: keywords, types, globals, member access,
 * workspace + @openzeppelin/@uniswap import paths, NatSpec tags, SPDX, pragma, and AST symbols.
 */
class SolidityCompletionProvider
{
    /**
     * @param {import('../core/astIndex').AstIndex} astIndex
     */
    constructor(astIndex)
    {
        this.astIndex = astIndex;
    }

    /**
     * @param {vscode.TextDocument} document
     * @param {vscode.Position} position
     * @returns {Promise<Array<vscode.CompletionItem>>}
     */
    async provideCompletionItems(document, position)
    {
        const linePrefix = document.lineAt(position.line).text.slice(0, position.character);
        /** @type {Array<vscode.CompletionItem>} */
        const items = [];

        // 1. SPDX license completions
        if (/\/\/\s*SPDX-License-Identifier:\s*[^\s]*$/.test(linePrefix))
        {
            for (let i = 0; i < SPDX_LICENSES.length; i = i + 1)
            {
                const item = new vscode.CompletionItem(SPDX_LICENSES[i], vscode.CompletionItemKind.Value);
                item.detail = 'SPDX License';
                items.push(item);
            }
            return items;
        }

        // 2. Import path completions (workspace files + @openzeppelin + @uniswap + forge-std)
        if (/\bimport\s+(?:[^'"]*from\s+)?['"][^'"]*$/.test(linePrefix))
        {
            for (let i = 0; i < POPULAR_IMPORTS.length; i = i + 1)
            {
                const imp = POPULAR_IMPORTS[i];
                const item = new vscode.CompletionItem(imp, vscode.CompletionItemKind.Module);
                item.detail = 'Popular Open-Source Contract';
                items.push(item);
            }
            const folder = vscode.workspace.getWorkspaceFolder(document.uri);
            if (folder)
            {
                const solFiles = await vscode.workspace.findFiles('**/*.sol', '**/node_modules/**', 200);
                const baseDir = DIRNAME_POSIX_PATH(document.uri.path);
                for (let i = 0; i < solFiles.length; i = i + 1)
                {
                    if (solFiles[i].toString() === document.uri.toString())
                    {
                        continue;
                    }
                    const rel = RELATIVE_POSIX_PATH(baseDir, solFiles[i].path);
                    const item = new vscode.CompletionItem(rel, vscode.CompletionItemKind.File);
                    item.detail = 'Workspace file';
                    items.push(item);
                }
            }
            return items;
        }

        // 3. NatSpec completions inside /// or /** comments
        if (/^\s*(?:\/\/\/|\*|\/\*\*).*@[a-zA-Z:]*$/.test(linePrefix))
        {
            for (let i = 0; i < NATSPEC_TAGS.length; i = i + 1)
            {
                const t = NATSPEC_TAGS[i];
                const item = new vscode.CompletionItem(t.tag, vscode.CompletionItemKind.Keyword);
                item.documentation = new vscode.MarkdownString(t.doc);
                item.insertText = t.tag.slice(1) + ' ';
                items.push(item);
            }
            return items;
        }

        // 4. Member access completions (msg., block., tx., abi.)
        const dotMatch = linePrefix.match(/\b(msg|block|tx|abi)\.$/);
        if (dotMatch)
        {
            const members = GLOBAL_MEMBERS[dotMatch[1]] || [];
            for (let i = 0; i < members.length; i = i + 1)
            {
                const m = members[i];
                let kind = vscode.CompletionItemKind.Property;
                if (dotMatch[1] === 'abi')
                {
                    kind = vscode.CompletionItemKind.Function;
                }
                const item = new vscode.CompletionItem(m.name, kind);
                item.detail = m.type;
                item.documentation = new vscode.MarkdownString(m.doc);
                items.push(item);
            }
            return items;
        }

        // 5. AST symbols (cross-file declarations)
        const seen = new Set();
        this.astIndex.declarationsById.forEach(function (decl)
        {
            if (!decl.name || seen.has(decl.name + ':' + decl.kind))
            {
                return;
            }
            seen.add(decl.name + ':' + decl.kind);
            let kind = vscode.CompletionItemKind.Variable;
            if (decl.kind === 'function' || decl.kind === 'modifier')
            {
                kind = vscode.CompletionItemKind.Function;
            }
            else if (decl.kind === 'contract' || decl.kind === 'library')
            {
                kind = vscode.CompletionItemKind.Class;
            }
            else if (decl.kind === 'interface')
            {
                kind = vscode.CompletionItemKind.Interface;
            }
            else if (decl.kind === 'struct')
            {
                kind = vscode.CompletionItemKind.Struct;
            }
            else if (decl.kind === 'enum')
            {
                kind = vscode.CompletionItemKind.Enum;
            }
            else if (decl.kind === 'event')
            {
                kind = vscode.CompletionItemKind.Event;
            }
            const item = new vscode.CompletionItem(decl.name, kind);
            item.detail = decl.canonicalSignature || decl.typeString || decl.kind;
            if (decl.selector)
            {
                item.documentation = new vscode.MarkdownString('Selector: `' + decl.selector + '`');
            }
            items.push(item);
        });

        // 6. Keywords, types, units, built-ins
        for (let i = 0; i < SOLIDITY_KEYWORDS.length; i = i + 1)
        {
            items.push(new vscode.CompletionItem(SOLIDITY_KEYWORDS[i], vscode.CompletionItemKind.Keyword));
        }
        for (let i = 0; i < SOLIDITY_TYPES.length; i = i + 1)
        {
            items.push(new vscode.CompletionItem(SOLIDITY_TYPES[i], vscode.CompletionItemKind.TypeParameter));
        }
        for (let i = 0; i < SOLIDITY_UNITS.length; i = i + 1)
        {
            const u = new vscode.CompletionItem(SOLIDITY_UNITS[i].name, vscode.CompletionItemKind.Unit);
            u.detail = SOLIDITY_UNITS[i].detail;
            items.push(u);
        }
        const builtinNames = Object.keys(BUILTIN_FUNCTIONS);
        for (let i = 0; i < builtinNames.length; i = i + 1)
        {
            const bName = builtinNames[i];
            const bInfo = BUILTIN_FUNCTIONS[bName];
            const item = new vscode.CompletionItem(bName, vscode.CompletionItemKind.Function);
            item.detail = bInfo.sig;
            item.documentation = new vscode.MarkdownString(bInfo.doc);
            items.push(item);
        }

        return items;
    }
}

/**
 * Lightweight deterministic inline ghost text completions (SPDX header, pragma, NatSpec).
 */
class SolidityInlineCompletionProvider
{
    /**
     * @param {vscode.TextDocument} document
     * @param {vscode.Position} position
     * @returns {vscode.InlineCompletionList}
     */
    provideInlineCompletionItems(document, position)
    {
        const config = vscode.workspace.getConfiguration('openSolidity');
        if (!config.get('enableInlineCompletions', true))
        {
            return new vscode.InlineCompletionList([]);
        }
        const lineText = document.lineAt(position.line).text;
        const prefix = lineText.slice(0, position.character);
        /** @type {Array<vscode.InlineCompletionItem>} */
        const items = [];

        if (position.line === 0 && prefix === '//')
        {
            const license = String(config.get('defaultLicense', 'MIT'));
            items.push(new vscode.InlineCompletionItem(' SPDX-License-Identifier: ' + license));
        }
        else if (prefix === 'pragma ')
        {
            items.push(new vscode.InlineCompletionItem('solidity ^0.9.0;'));
        }
        else if (prefix.trim() === '/// @notice')
        {
            items.push(new vscode.InlineCompletionItem(' Describe the user-facing behavior.'));
        }
        return new vscode.InlineCompletionList(items);
    }
}

module.exports = {
    SolidityCompletionProvider,
    SolidityInlineCompletionProvider
};
