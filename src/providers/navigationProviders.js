// @ts-check
'use strict';

const vscode = require('vscode');
const { PARSE_IMPORTS, BUILD_LINE_STARTS, OFFSET_TO_LINE_COL } = require('../core/lexer');
const { CANONICAL_SOURCE_KEY } = require('../core/posixPath');

/**
 * Helper converting an AST range object into a VS Code Range.
 * @param {{ startLine: number, startCol: number, endLine: number, endCol: number }} r
 * @returns {vscode.Range}
 */
function AST_RANGE_TO_VSCODE(r)
{
    return new vscode.Range(r.startLine, r.startCol, r.endLine, r.endCol);
}

/**
 * Helper mapping a source key to a VS Code URI.
 * @param {string} sourceKey
 * @param {import('../compiler/importResolver').ImportResolver} importResolver
 * @param {vscode.Uri} fallbackUri
 * @returns {vscode.Uri}
 */
function KEY_TO_URI(sourceKey, importResolver, fallbackUri)
{
    if (importResolver.keyToUri.has(sourceKey))
    {
        return importResolver.keyToUri.get(sourceKey);
    }
    return fallbackUri;
}

/**
 * Implements DefinitionProvider (supports both AST symbols AND jumping into import strings).
 */
class SolidityDefinitionProvider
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
     * @returns {Promise<vscode.Location | Array<vscode.Location> | undefined>}
     */
    async provideDefinition(document, position)
    {
        // Check if cursor is on an import path string
        const text = document.getText();
        const lineStarts = BUILD_LINE_STARTS(text);
        const offset = document.offsetAt(position);
        const imports = PARSE_IMPORTS(text);
        const folder = vscode.workspace.getWorkspaceFolder(document.uri);
        const importerKey = CANONICAL_SOURCE_KEY(this.importResolver.uriToSourceKey(document.uri, folder));

        for (let i = 0; i < imports.length; i = i + 1)
        {
            const imp = imports[i];
            if (offset >= imp.pathStart && offset <= imp.pathEnd)
            {
                const remappings = await this.importResolver.loadRemappings(folder);
                const resolved = await this.importResolver.resolveSingleImport(imp.path, importerKey, folder, remappings);
                if (resolved && resolved.uri)
                {
                    return new vscode.Location(resolved.uri, new vscode.Position(0, 0));
                }
                return undefined;
            }
        }

        const decl = this.astIndex.findDeclarationAt(importerKey, position.line, position.character);
        if (decl)
        {
            const uri = KEY_TO_URI(decl.sourceKey, this.importResolver, document.uri);
            return new vscode.Location(uri, AST_RANGE_TO_VSCODE(decl.nameRange));
        }

        const wordRange = document.getWordRangeAtPosition(position);
        if (!wordRange)
        {
            return undefined;
        }
        const word = document.getText(wordRange);
        const matches = this.astIndex.declarationsByName.get(word) || [];
        if (matches.length > 0)
        {
            return new vscode.Location(
                KEY_TO_URI(matches[0].sourceKey, this.importResolver, document.uri),
                AST_RANGE_TO_VSCODE(matches[0].nameRange)
            );
        }
        void lineStarts;
        return undefined;
    }
}

/**
 * DeclarationProvider: resolves interface/abstract base declarations.
 */
class SolidityDeclarationProvider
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
     * @returns {vscode.Location | undefined}
     */
    provideDeclaration(document, position)
    {
        const folder = vscode.workspace.getWorkspaceFolder(document.uri);
        const key = CANONICAL_SOURCE_KEY(this.importResolver.uriToSourceKey(document.uri, folder));
        const decl = this.astIndex.findDeclarationAt(key, position.line, position.character);
        if (!decl)
        {
            return undefined;
        }
        return new vscode.Location(
            KEY_TO_URI(decl.sourceKey, this.importResolver, document.uri),
            AST_RANGE_TO_VSCODE(decl.nameRange)
        );
    }
}

/**
 * TypeDefinitionProvider: jumps to struct/enum/contract/interface definitions of a variable's type.
 */
class SolidityTypeDefinitionProvider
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
     * @returns {vscode.Location | undefined}
     */
    provideTypeDefinition(document, position)
    {
        const folder = vscode.workspace.getWorkspaceFolder(document.uri);
        const key = CANONICAL_SOURCE_KEY(this.importResolver.uriToSourceKey(document.uri, folder));
        const decl = this.astIndex.findDeclarationAt(key, position.line, position.character);
        if (!decl || !decl.typeString)
        {
            return undefined;
        }
        const cleaned = decl.typeString
            .replace(/^(struct|enum|contract|interface|library)\s+/, '')
            .replace(/\s+(storage|memory|calldata).*$/, '')
            .split('.')
            .pop();
        if (!cleaned)
        {
            return undefined;
        }
        const matches = this.astIndex.declarationsByName.get(cleaned) || [];
        if (matches.length === 0)
        {
            return undefined;
        }
        return new vscode.Location(
            KEY_TO_URI(matches[0].sourceKey, this.importResolver, document.uri),
            AST_RANGE_TO_VSCODE(matches[0].nameRange)
        );
    }
}

/**
 * ImplementationProvider: finds concrete overrides / derived contracts.
 */
class SolidityImplementationProvider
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
     * @returns {Array<vscode.Location>}
     */
    provideImplementation(document, position)
    {
        const folder = vscode.workspace.getWorkspaceFolder(document.uri);
        const key = CANONICAL_SOURCE_KEY(this.importResolver.uriToSourceKey(document.uri, folder));
        const decl = this.astIndex.findDeclarationAt(key, position.line, position.character);
        if (!decl)
        {
            return [];
        }
        /** @type {Array<vscode.Location>} */
        const locs = [];
        const derivedIds = this.astIndex.derivedContracts.get(decl.id) || [];
        for (let i = 0; i < derivedIds.length; i = i + 1)
        {
            const d = this.astIndex.declarationsById.get(derivedIds[i]);
            if (d)
            {
                locs.push(new vscode.Location(KEY_TO_URI(d.sourceKey, this.importResolver, document.uri), AST_RANGE_TO_VSCODE(d.nameRange)));
            }
        }
        if (decl.kind === 'function')
        {
            const sameName = this.astIndex.declarationsByName.get(decl.name) || [];
            for (let i = 0; i < sameName.length; i = i + 1)
            {
                if (sameName[i].id !== decl.id && sameName[i].hasOverride)
                {
                    locs.push(new vscode.Location(KEY_TO_URI(sameName[i].sourceKey, this.importResolver, document.uri), AST_RANGE_TO_VSCODE(sameName[i].nameRange)));
                }
            }
        }
        return locs;
    }
}

/**
 * ReferenceProvider: finds all AST references across files.
 */
class SolidityReferenceProvider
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
     * @param {vscode.ReferenceContext} context
     * @returns {Array<vscode.Location>}
     */
    provideReferences(document, position, context)
    {
        const folder = vscode.workspace.getWorkspaceFolder(document.uri);
        const key = CANONICAL_SOURCE_KEY(this.importResolver.uriToSourceKey(document.uri, folder));
        const decl = this.astIndex.findDeclarationAt(key, position.line, position.character);
        /** @type {Array<vscode.Location>} */
        const locs = [];
        if (decl)
        {
            if (context.includeDeclaration)
            {
                locs.push(new vscode.Location(KEY_TO_URI(decl.sourceKey, this.importResolver, document.uri), AST_RANGE_TO_VSCODE(decl.nameRange)));
            }
            const refs = this.astIndex.referencesByDeclId.get(decl.id) || [];
            for (let i = 0; i < refs.length; i = i + 1)
            {
                locs.push(new vscode.Location(KEY_TO_URI(refs[i].sourceKey, this.importResolver, document.uri), AST_RANGE_TO_VSCODE(refs[i].range)));
            }
        }
        return locs;
    }
}

/**
 * DocumentHighlightProvider: highlights all occurrences of the symbol under cursor in the active file.
 */
class SolidityDocumentHighlightProvider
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
     * @returns {Array<vscode.DocumentHighlight>}
     */
    provideDocumentHighlights(document, position)
    {
        const folder = vscode.workspace.getWorkspaceFolder(document.uri);
        const key = CANONICAL_SOURCE_KEY(this.importResolver.uriToSourceKey(document.uri, folder));
        const decl = this.astIndex.findDeclarationAt(key, position.line, position.character);
        /** @type {Array<vscode.DocumentHighlight>} */
        const highlights = [];

        if (decl)
        {
            if (decl.sourceKey === key)
            {
                highlights.push(new vscode.DocumentHighlight(AST_RANGE_TO_VSCODE(decl.nameRange), vscode.DocumentHighlightKind.Text));
            }
            const refs = this.astIndex.referencesByDeclId.get(decl.id) || [];
            for (let i = 0; i < refs.length; i = i + 1)
            {
                if (refs[i].sourceKey === key)
                {
                    let kind = vscode.DocumentHighlightKind.Read;
                    if (refs[i].isWrite)
                    {
                        kind = vscode.DocumentHighlightKind.Write;
                    }
                    highlights.push(new vscode.DocumentHighlight(AST_RANGE_TO_VSCODE(refs[i].range), kind));
                }
            }
            return highlights;
        }
        return highlights;
    }
}

/**
 * DocumentLinkProvider: clickable links for import paths and EIP/ERC standard references.
 */
class SolidityDocumentLinkProvider
{
    /**
     * @param {import('../compiler/importResolver').ImportResolver} importResolver
     */
    constructor(importResolver)
    {
        this.importResolver = importResolver;
    }

    /**
     * @param {vscode.TextDocument} document
     * @returns {Promise<Array<vscode.DocumentLink>>}
     */
    async provideDocumentLinks(document)
    {
        const text = document.getText();
        const lineStarts = BUILD_LINE_STARTS(text);
        const folder = vscode.workspace.getWorkspaceFolder(document.uri);
        const importerKey = CANONICAL_SOURCE_KEY(this.importResolver.uriToSourceKey(document.uri, folder));
        const remappings = await this.importResolver.loadRemappings(folder);
        /** @type {Array<vscode.DocumentLink>} */
        const links = [];

        const imports = PARSE_IMPORTS(text);
        for (let i = 0; i < imports.length; i = i + 1)
        {
            const imp = imports[i];
            const s = OFFSET_TO_LINE_COL(lineStarts, imp.pathStart);
            const e = OFFSET_TO_LINE_COL(lineStarts, imp.pathEnd);
            const range = new vscode.Range(s.line, s.character, e.line, e.character);
            const cachedUri = this.importResolver.keyToUri.get(CANONICAL_SOURCE_KEY(imp.path));
            if (cachedUri)
            {
                links.push(new vscode.DocumentLink(range, cachedUri));
                continue;
            }
            const resolved = await this.importResolver.resolveSingleImport(imp.path, importerKey, folder, remappings);
            if (resolved && resolved.uri)
            {
                links.push(new vscode.DocumentLink(range, resolved.uri));
            }
        }

        const eipRegex = /\b(?:EIP|ERC)-(\d{1,5})\b/g;
        let match = eipRegex.exec(text);
        while (match !== null)
        {
            const s = OFFSET_TO_LINE_COL(lineStarts, match.index);
            const e = OFFSET_TO_LINE_COL(lineStarts, match.index + match[0].length);
            const target = vscode.Uri.parse('https://eips.ethereum.org/EIPS/eip-' + match[1]);
            links.push(new vscode.DocumentLink(new vscode.Range(s.line, s.character, e.line, e.character), target));
            match = eipRegex.exec(text);
        }
        return links;
    }
}

/**
 * SelectionRangeProvider: smart expand/shrink selection from word -> full statement -> function -> contract -> file.
 */
class SoliditySelectionRangeProvider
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
     * @param {Array<vscode.Position>} positions
     * @returns {Array<vscode.SelectionRange>}
     */
    provideSelectionRanges(document, positions)
    {
        const folder = vscode.workspace.getWorkspaceFolder(document.uri);
        const key = CANONICAL_SOURCE_KEY(this.importResolver.uriToSourceKey(document.uri, folder));
        const decls = this.astIndex.declarationsByFile.get(key) || [];
        /** @type {Array<vscode.SelectionRange>} */
        const results = [];

        for (let i = 0; i < positions.length; i = i + 1)
        {
            const pos = positions[i];
            const wordRange = document.getWordRangeAtPosition(pos) || new vscode.Range(pos, pos);
            const containing = [];
            for (let j = 0; j < decls.length; j = j + 1)
            {
                const r = AST_RANGE_TO_VSCODE(decls[j].fullRange);
                if (r.contains(pos))
                {
                    containing.push(r);
                }
            }
            containing.sort(function (a, b)
            {
                const sizeA = (a.end.line - a.start.line) * 10000 + (a.end.character - a.start.character);
                const sizeB = (b.end.line - b.start.line) * 10000 + (b.end.character - b.start.character);
                return sizeB - sizeA;
            });
            let parent = new vscode.SelectionRange(new vscode.Range(0, 0, document.lineCount - 1, document.lineAt(document.lineCount - 1).text.length));
            for (let c = 0; c < containing.length; c = c + 1)
            {
                parent = new vscode.SelectionRange(containing[c], parent);
            }
            results.push(new vscode.SelectionRange(wordRange, parent));
        }
        return results;
    }
}

module.exports = {
    AST_RANGE_TO_VSCODE,
    KEY_TO_URI,
    SolidityDefinitionProvider,
    SolidityDeclarationProvider,
    SolidityTypeDefinitionProvider,
    SolidityImplementationProvider,
    SolidityReferenceProvider,
    SolidityDocumentHighlightProvider,
    SolidityDocumentLinkProvider,
    SoliditySelectionRangeProvider
};
