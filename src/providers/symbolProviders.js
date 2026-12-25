// @ts-check
'use strict';

const vscode = require('vscode');
const { CANONICAL_SOURCE_KEY } = require('../core/posixPath');
const { AST_RANGE_TO_VSCODE, KEY_TO_URI } = require('./navigationProviders');

/**
 * Maps internal AST kind to VS Code SymbolKind.
 * @param {string} kind
 * @returns {vscode.SymbolKind}
 */
function MAP_SYMBOL_KIND(kind)
{
    if (kind === 'contract' || kind === 'library')
    {
        return vscode.SymbolKind.Class;
    }
    if (kind === 'interface')
    {
        return vscode.SymbolKind.Interface;
    }
    if (kind === 'function' || kind === 'modifier' || kind === 'receive' || kind === 'fallback')
    {
        return vscode.SymbolKind.Function;
    }
    if (kind === 'constructor')
    {
        return vscode.SymbolKind.Constructor;
    }
    if (kind === 'struct')
    {
        return vscode.SymbolKind.Struct;
    }
    if (kind === 'enum')
    {
        return vscode.SymbolKind.Enum;
    }
    if (kind === 'enumMember')
    {
        return vscode.SymbolKind.EnumMember;
    }
    if (kind === 'event')
    {
        return vscode.SymbolKind.Event;
    }
    if (kind === 'error')
    {
        return vscode.SymbolKind.Key;
    }
    if (kind === 'stateVariable')
    {
        return vscode.SymbolKind.Field;
    }
    return vscode.SymbolKind.Variable;
}

/**
 * DocumentSymbolProvider powering VS Code Outline and Breadcrumbs.
 */
class SolidityDocumentSymbolProvider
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
     * @returns {Array<vscode.DocumentSymbol>}
     */
    provideDocumentSymbols(document)
    {
        const folder = vscode.workspace.getWorkspaceFolder(document.uri);
        const key = CANONICAL_SOURCE_KEY(this.importResolver.uriToSourceKey(document.uri, folder));
        let decls = this.astIndex.declarationsByFile.get(key) || [];
        if (decls.length === 0)
        {
            decls = this.astIndex.parseFallbackSymbols(key, document.getText());
        }

        /** @type {Map<number, vscode.DocumentSymbol>} */
        const contractSymbols = new Map();
        /** @type {Array<vscode.DocumentSymbol>} */
        const roots = [];

        for (let i = 0; i < decls.length; i = i + 1)
        {
            const d = decls[i];
            if (d.kind === 'localVariable')
            {
                continue;
            }
            const sym = new vscode.DocumentSymbol(
                d.name || d.kind,
                d.selector || d.typeString || d.kind,
                MAP_SYMBOL_KIND(d.kind),
                AST_RANGE_TO_VSCODE(d.fullRange),
                AST_RANGE_TO_VSCODE(d.nameRange)
            );
            if (d.kind === 'contract' || d.kind === 'interface' || d.kind === 'library')
            {
                contractSymbols.set(d.id, sym);
                roots.push(sym);
            }
            else if (d.parentId && contractSymbols.has(d.parentId))
            {
                contractSymbols.get(d.parentId).children.push(sym);
            }
            else
            {
                roots.push(sym);
            }
        }
        return roots;
    }
}

/**
 * WorkspaceSymbolProvider powering Ctrl+T symbol search across all indexed .sol files.
 */
class SolidityWorkspaceSymbolProvider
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
     * @param {string} query
     * @returns {Array<vscode.SymbolInformation>}
     */
    provideWorkspaceSymbols(query)
    {
        const q = (query || '').toLowerCase();
        /** @type {Array<vscode.SymbolInformation>} */
        const list = [];
        const selfRef = this;
        this.astIndex.declarationsById.forEach(function (d)
        {
            if (d.kind === 'localVariable' || !d.name)
            {
                return;
            }
            if (q && !d.name.toLowerCase().includes(q))
            {
                return;
            }
            const uri = KEY_TO_URI(d.sourceKey, selfRef.importResolver, vscode.Uri.parse('untitled:' + d.sourceKey));
            list.push(new vscode.SymbolInformation(
                d.name,
                MAP_SYMBOL_KIND(d.kind),
                d.parentName || d.sourceKey,
                new vscode.Location(uri, AST_RANGE_TO_VSCODE(d.nameRange))
            ));
        });
        return list;
    }
}

module.exports = {
    SolidityDocumentSymbolProvider,
    SolidityWorkspaceSymbolProvider
};
