// @ts-check
'use strict';

const vscode = require('vscode');
const { CANONICAL_SOURCE_KEY } = require('../core/posixPath');
const { AST_RANGE_TO_VSCODE, KEY_TO_URI } = require('./navigationProviders');

/**
 * CallHierarchyProvider: incoming & outgoing calls across Solidity files.
 */
class SolidityCallHierarchyProvider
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
     * @returns {vscode.CallHierarchyItem | undefined}
     */
    prepareCallHierarchy(document, position)
    {
        const folder = vscode.workspace.getWorkspaceFolder(document.uri);
        const key = CANONICAL_SOURCE_KEY(this.importResolver.uriToSourceKey(document.uri, folder));
        const decl = this.astIndex.findDeclarationAt(key, position.line, position.character);
        if (!decl || (decl.kind !== 'function' && decl.kind !== 'modifier' && decl.kind !== 'constructor'))
        {
            return undefined;
        }
        const uri = KEY_TO_URI(decl.sourceKey, this.importResolver, document.uri);
        return new vscode.CallHierarchyItem(
            vscode.SymbolKind.Function,
            decl.name,
            decl.parentName || decl.sourceKey,
            uri,
            AST_RANGE_TO_VSCODE(decl.fullRange),
            AST_RANGE_TO_VSCODE(decl.nameRange)
        );
    }

    /**
     * @param {vscode.CallHierarchyItem} item
     * @returns {Array<vscode.CallHierarchyIncomingCall>}
     */
    provideCallHierarchyIncomingCalls(item)
    {
        const candidates = this.astIndex.declarationsByName.get(item.name) || [];
        /** @type {Array<vscode.CallHierarchyIncomingCall>} */
        const result = [];
        for (let i = 0; i < candidates.length; i = i + 1)
        {
            const incomingIds = this.astIndex.callsIncoming.get(candidates[i].id) || [];
            for (let j = 0; j < incomingIds.length; j = j + 1)
            {
                const caller = this.astIndex.declarationsById.get(incomingIds[j]);
                if (!caller)
                {
                    continue;
                }
                const uri = KEY_TO_URI(caller.sourceKey, this.importResolver, item.uri);
                const callerItem = new vscode.CallHierarchyItem(
                    vscode.SymbolKind.Function,
                    caller.name,
                    caller.parentName || caller.sourceKey,
                    uri,
                    AST_RANGE_TO_VSCODE(caller.fullRange),
                    AST_RANGE_TO_VSCODE(caller.nameRange)
                );
                result.push(new vscode.CallHierarchyIncomingCall(callerItem, [AST_RANGE_TO_VSCODE(caller.nameRange)]));
            }
        }
        return result;
    }

    /**
     * @param {vscode.CallHierarchyItem} item
     * @returns {Array<vscode.CallHierarchyOutgoingCall>}
     */
    provideCallHierarchyOutgoingCalls(item)
    {
        const candidates = this.astIndex.declarationsByName.get(item.name) || [];
        /** @type {Array<vscode.CallHierarchyOutgoingCall>} */
        const result = [];
        for (let i = 0; i < candidates.length; i = i + 1)
        {
            const outgoingIds = this.astIndex.callsOutgoing.get(candidates[i].id) || [];
            for (let j = 0; j < outgoingIds.length; j = j + 1)
            {
                const callee = this.astIndex.declarationsById.get(outgoingIds[j]);
                if (!callee || (callee.kind !== 'function' && callee.kind !== 'modifier' && callee.kind !== 'event' && callee.kind !== 'error'))
                {
                    continue;
                }
                const uri = KEY_TO_URI(callee.sourceKey, this.importResolver, item.uri);
                const calleeItem = new vscode.CallHierarchyItem(
                    vscode.SymbolKind.Function,
                    callee.name,
                    callee.parentName || callee.sourceKey,
                    uri,
                    AST_RANGE_TO_VSCODE(callee.fullRange),
                    AST_RANGE_TO_VSCODE(callee.nameRange)
                );
                result.push(new vscode.CallHierarchyOutgoingCall(calleeItem, [item.selectionRange]));
            }
        }
        return result;
    }
}

/**
 * TypeHierarchyProvider: Contract/Interface inheritance Supertypes & Subtypes.
 */
class SolidityTypeHierarchyProvider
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
     * @returns {vscode.TypeHierarchyItem | undefined}
     */
    prepareTypeHierarchy(document, position)
    {
        const folder = vscode.workspace.getWorkspaceFolder(document.uri);
        const key = CANONICAL_SOURCE_KEY(this.importResolver.uriToSourceKey(document.uri, folder));
        const decl = this.astIndex.findDeclarationAt(key, position.line, position.character);
        if (!decl || (decl.kind !== 'contract' && decl.kind !== 'interface' && decl.kind !== 'library'))
        {
            return undefined;
        }
        let kind = vscode.SymbolKind.Class;
        if (decl.kind === 'interface')
        {
            kind = vscode.SymbolKind.Interface;
        }
        const uri = KEY_TO_URI(decl.sourceKey, this.importResolver, document.uri);
        return new vscode.TypeHierarchyItem(kind, decl.name, decl.sourceKey, uri, AST_RANGE_TO_VSCODE(decl.fullRange), AST_RANGE_TO_VSCODE(decl.nameRange));
    }

    /**
     * @param {vscode.TypeHierarchyItem} item
     * @returns {Array<vscode.TypeHierarchyItem>}
     */
    provideTypeHierarchySupertypes(item)
    {
        const matches = this.astIndex.declarationsByName.get(item.name) || [];
        /** @type {Array<vscode.TypeHierarchyItem>} */
        const result = [];
        for (let i = 0; i < matches.length; i = i + 1)
        {
            const baseIds = this.astIndex.baseContracts.get(matches[i].id) || [];
            for (let j = 0; j < baseIds.length; j = j + 1)
            {
                const b = this.astIndex.declarationsById.get(baseIds[j]);
                if (!b)
                {
                    continue;
                }
                let kind = vscode.SymbolKind.Class;
                if (b.kind === 'interface')
                {
                    kind = vscode.SymbolKind.Interface;
                }
                result.push(new vscode.TypeHierarchyItem(kind, b.name, b.sourceKey, KEY_TO_URI(b.sourceKey, this.importResolver, item.uri), AST_RANGE_TO_VSCODE(b.fullRange), AST_RANGE_TO_VSCODE(b.nameRange)));
            }
        }
        return result;
    }

    /**
     * @param {vscode.TypeHierarchyItem} item
     * @returns {Array<vscode.TypeHierarchyItem>}
     */
    provideTypeHierarchySubtypes(item)
    {
        const matches = this.astIndex.declarationsByName.get(item.name) || [];
        /** @type {Array<vscode.TypeHierarchyItem>} */
        const result = [];
        for (let i = 0; i < matches.length; i = i + 1)
        {
            const derivedIds = this.astIndex.derivedContracts.get(matches[i].id) || [];
            for (let j = 0; j < derivedIds.length; j = j + 1)
            {
                const d = this.astIndex.declarationsById.get(derivedIds[j]);
                if (!d)
                {
                    continue;
                }
                let kind = vscode.SymbolKind.Class;
                if (d.kind === 'interface')
                {
                    kind = vscode.SymbolKind.Interface;
                }
                result.push(new vscode.TypeHierarchyItem(kind, d.name, d.sourceKey, KEY_TO_URI(d.sourceKey, this.importResolver, item.uri), AST_RANGE_TO_VSCODE(d.fullRange), AST_RANGE_TO_VSCODE(d.nameRange)));
            }
        }
        return result;
    }
}

module.exports = {
    SolidityCallHierarchyProvider,
    SolidityTypeHierarchyProvider
};
