// @ts-check
'use strict';

const vscode = require('vscode');
const { CANONICAL_SOURCE_KEY } = require('../core/posixPath');

const TOKEN_TYPES = [
    'class',
    'interface',
    'struct',
    'enum',
    'enumMember',
    'type',
    'function',
    'method',
    'event',
    'property',
    'variable',
    'parameter',
    'keyword'
];

const TOKEN_MODIFIERS = [
    'declaration',
    'readonly',
    'modification'
];

const SEMANTIC_TOKENS_LEGEND = new vscode.SemanticTokensLegend(TOKEN_TYPES, TOKEN_MODIFIERS);

/**
 * AST-backed semantic token provider for Solidity symbol coloring.
 */
class SoliditySemanticTokensProvider
{
    /**
     * @param {import('../core/astIndex').AstIndex} astIndex
     * @param {import('../compiler/importResolver').ImportResolver} importResolver
     */
    constructor(astIndex, importResolver)
    {
        this.astIndex = astIndex;
        this.importResolver = importResolver;
        this.changeEmitter = new vscode.EventEmitter();
        this.onDidChangeSemanticTokens = this.changeEmitter.event;
    }

    refresh()
    {
        this.changeEmitter.fire();
    }

    dispose()
    {
        this.changeEmitter.dispose();
    }

    /**
     * @param {vscode.TextDocument} document
     * @returns {vscode.SemanticTokens}
     */
    provideDocumentSemanticTokens(document)
    {
        const builder = new vscode.SemanticTokensBuilder(SEMANTIC_TOKENS_LEGEND);
        const folder = vscode.workspace.getWorkspaceFolder(document.uri);
        const key = CANONICAL_SOURCE_KEY(this.importResolver.uriToSourceKey(document.uri, folder));

        /** @type {Array<{ line: number, col: number, len: number, type: string, mods: Array<string> }>} */
        const tokens = [];
        const decls = this.astIndex.declarationsByFile.get(key) || [];
        for (let i = 0; i < decls.length; i = i + 1)
        {
            const d = decls[i];
            if (!d.name)
            {
                continue;
            }
            const len = d.nameRange.endCol - d.nameRange.startCol;
            if (len <= 0 || d.nameRange.startLine !== d.nameRange.endLine)
            {
                continue;
            }
            let typeName = 'variable';
            const mods = ['declaration'];
            if (d.kind === 'contract' || d.kind === 'library')
            {
                typeName = 'class';
            }
            else if (d.kind === 'interface')
            {
                typeName = 'interface';
            }
            else if (d.kind === 'struct')
            {
                typeName = 'struct';
            }
            else if (d.kind === 'enum')
            {
                typeName = 'enum';
            }
            else if (d.kind === 'enumMember')
            {
                typeName = 'enumMember';
                mods.push('readonly');
            }
            else if (d.kind === 'function' || d.kind === 'modifier' || d.kind === 'error')
            {
                typeName = 'function';
            }
            else if (d.kind === 'event')
            {
                typeName = 'event';
            }
            else if (d.kind === 'stateVariable')
            {
                typeName = 'property';
            }
            else if (d.kind === 'parameter')
            {
                typeName = 'parameter';
            }
            else if (d.kind === 'typeAlias')
            {
                typeName = 'type';
            }
            if (d.mutability === 'constant' || d.mutability === 'immutable')
            {
                mods.push('readonly');
            }
            tokens.push({ line: d.nameRange.startLine, col: d.nameRange.startCol, len: len, type: typeName, mods: mods });
        }

        const refs = this.astIndex.referencesByFile.get(key) || [];
        for (let i = 0; i < refs.length; i = i + 1)
        {
            const r = refs[i];
            if (r.range.startLine !== r.range.endLine)
            {
                continue;
            }
            const target = this.astIndex.declarationsById.get(r.declId);
            if (!target)
            {
                continue;
            }
            const len = r.range.endCol - r.range.startCol;
            if (len <= 0)
            {
                continue;
            }
            let typeName = 'variable';
            const mods = [];
            if (target.kind === 'function' || target.kind === 'modifier' || target.kind === 'error')
            {
                typeName = 'function';
            }
            else if (target.kind === 'contract' || target.kind === 'library')
            {
                typeName = 'class';
            }
            else if (target.kind === 'interface')
            {
                typeName = 'interface';
            }
            else if (target.kind === 'struct')
            {
                typeName = 'struct';
            }
            else if (target.kind === 'enum')
            {
                typeName = 'enum';
            }
            else if (target.kind === 'event')
            {
                typeName = 'event';
            }
            else if (target.kind === 'stateVariable')
            {
                typeName = 'property';
            }
            else if (target.kind === 'parameter')
            {
                typeName = 'parameter';
            }
            if (r.isWrite)
            {
                mods.push('modification');
            }
            if (target.mutability === 'constant' || target.mutability === 'immutable')
            {
                mods.push('readonly');
            }
            tokens.push({ line: r.range.startLine, col: r.range.startCol, len: len, type: typeName, mods: mods });
        }

        tokens.sort(function (a, b)
        {
            if (a.line !== b.line)
            {
                return a.line - b.line;
            }
            return a.col - b.col;
        });

        for (let i = 0; i < tokens.length; i = i + 1)
        {
            const tk = tokens[i];
            builder.push(tk.line, tk.col, tk.len, tk.type, tk.mods);
        }
        return builder.build();
    }
}

module.exports = {
    SEMANTIC_TOKENS_LEGEND,
    SoliditySemanticTokensProvider
};
