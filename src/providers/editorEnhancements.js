// @ts-check
'use strict';

const vscode = require('vscode');
const { BUILTIN_FUNCTIONS } = require('../core/constants');
const { FIND_REGIONS, PARSE_IMPORTS, BUILD_LINE_STARTS, OFFSET_TO_LINE_COL } = require('../core/lexer');
const { CANONICAL_SOURCE_KEY, DIRNAME_POSIX_PATH, RELATIVE_POSIX_PATH } = require('../core/posixPath');
const { AST_RANGE_TO_VSCODE } = require('./navigationProviders');

/**
 * SignatureHelpProvider for functions, events, custom errors, and Solidity built-ins.
 */
class SoliditySignatureHelpProvider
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
     * @returns {vscode.SignatureHelp | undefined}
     */
    provideSignatureHelp(document, position)
    {
        const before = document.lineAt(position.line).text.slice(0, position.character);
        const callMatch = before.match(/([A-Za-z_$][A-Za-z0-9_$]*)\s*\(([^()]*)$/);
        if (!callMatch)
        {
            return undefined;
        }
        const fnName = callMatch[1];
        const argIndex = (callMatch[2].match(/,/g) || []).length;
        const help = new vscode.SignatureHelp();
        help.activeParameter = argIndex;
        help.activeSignature = 0;

        if (BUILTIN_FUNCTIONS[fnName])
        {
            const b = BUILTIN_FUNCTIONS[fnName];
            const sig = new vscode.SignatureInformation(b.sig, new vscode.MarkdownString(b.doc));
            for (let i = 0; i < b.params.length; i = i + 1)
            {
                sig.parameters.push(new vscode.ParameterInformation(b.params[i]));
            }
            help.signatures.push(sig);
            return help;
        }

        const decls = this.astIndex.declarationsByName.get(fnName) || [];
        for (let i = 0; i < decls.length; i = i + 1)
        {
            const d = decls[i];
            if (d.kind !== 'function' && d.kind !== 'event' && d.kind !== 'error' && d.kind !== 'modifier')
            {
                continue;
            }
            const labelParts = [];
            for (let p = 0; p < d.params.length; p = p + 1)
            {
                labelParts.push(d.params[p].type + ' ' + d.params[p].name);
            }
            const sig = new vscode.SignatureInformation(d.name + '(' + labelParts.join(', ') + ')', d.documentation || '');
            for (let p = 0; p < d.params.length; p = p + 1)
            {
                sig.parameters.push(new vscode.ParameterInformation(labelParts[p]));
            }
            help.signatures.push(sig);
        }
        if (help.signatures.length === 0)
        {
            return undefined;
        }
        return help;
    }
}

/**
 * AST-aware RenameProvider with prepareRename safety check.
 */
class SolidityRenameProvider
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
     * @returns {vscode.Range}
     */
    prepareRename(document, position)
    {
        const range = document.getWordRangeAtPosition(position);
        if (!range)
        {
            throw new Error('Cannot rename this token.');
        }
        const word = document.getText(range);
        if (BUILTIN_FUNCTIONS[word])
        {
            throw new Error('Cannot rename Solidity built-in function.');
        }
        return range;
    }

    /**
     * @param {vscode.TextDocument} document
     * @param {vscode.Position} position
     * @param {string} newName
     * @returns {vscode.WorkspaceEdit | undefined}
     */
    provideRenameEdits(document, position, newName)
    {
        const folder = vscode.workspace.getWorkspaceFolder(document.uri);
        const key = CANONICAL_SOURCE_KEY(this.importResolver.uriToSourceKey(document.uri, folder));
        const decl = this.astIndex.findDeclarationAt(key, position.line, position.character);
        if (!decl)
        {
            return undefined;
        }
        const edit = new vscode.WorkspaceEdit();
        const declUri = this.importResolver.keyToUri.get(decl.sourceKey) || document.uri;
        edit.replace(declUri, AST_RANGE_TO_VSCODE(decl.nameRange), newName);
        const refs = this.astIndex.referencesByDeclId.get(decl.id) || [];
        for (let i = 0; i < refs.length; i = i + 1)
        {
            const refUri = this.importResolver.keyToUri.get(refs[i].sourceKey) || document.uri;
            edit.replace(refUri, AST_RANGE_TO_VSCODE(refs[i].range), newName);
        }
        return edit;
    }
}

/**
 * CodeLensProvider showing Remix-style inline gas, Keccak-256 selector, references, and Compile actions.
 */
class SolidityCodeLensProvider
{
    /**
     * @param {import('../core/astIndex').AstIndex} astIndex
     * @param {import('../compiler/importResolver').ImportResolver} importResolver
     */
    constructor(astIndex, importResolver)
    {
        this.astIndex = astIndex;
        this.importResolver = importResolver;
        this.emitter = new vscode.EventEmitter();
        this.onDidChangeCodeLenses = this.emitter.event;
    }

    refresh()
    {
        this.emitter.fire();
    }

    /**
     * @param {vscode.TextDocument} document
     * @returns {Array<vscode.CodeLens>}
     */
    provideCodeLenses(document)
    {
        const config = vscode.workspace.getConfiguration('openSolidity');
        if (!config.get('enableCodeLens', true))
        {
            return [];
        }
        const folder = vscode.workspace.getWorkspaceFolder(document.uri);
        const key = CANONICAL_SOURCE_KEY(this.importResolver.uriToSourceKey(document.uri, folder));
        const decls = this.astIndex.declarationsByFile.get(key) || [];
        /** @type {Array<vscode.CodeLens>} */
        const lenses = [];

        for (let i = 0; i < decls.length; i = i + 1)
        {
            const d = decls[i];
            const lineRange = new vscode.Range(d.nameRange.startLine, 0, d.nameRange.startLine, 0);
            if (d.kind === 'contract' || d.kind === 'library')
            {
                lenses.push(new vscode.CodeLens(lineRange, { title: '⚡ Compile', command: 'openSolidity.compileActive' }));
                lenses.push(new vscode.CodeLens(lineRange, { title: 'Copy ABI', command: 'openSolidity.copyAbi' }));
                lenses.push(new vscode.CodeLens(lineRange, { title: 'Copy Bytecode', command: 'openSolidity.copyBytecode' }));
            }
            if (d.kind === 'function' || d.kind === 'error')
            {
                const parts = [];
                if (d.selector)
                {
                    parts.push('selector ' + d.selector);
                }
                if (d.gasEstimate)
                {
                    parts.push('gas ' + d.gasEstimate);
                }
                const refs = this.astIndex.referencesByDeclId.get(d.id) || [];
                parts.push(String(refs.length) + ' refs');
                if (parts.length > 0)
                {
                    lenses.push(new vscode.CodeLens(lineRange, { title: parts.join(' · '), command: '' }));
                }
            }
        }
        return lenses;
    }
}

/**
 * FoldingRangeProvider: folds blocks, assembly, import groups, and // region comments.
 */
class SolidityFoldingRangeProvider
{
    /**
     * @param {vscode.TextDocument} document
     * @returns {Array<vscode.FoldingRange>}
     */
    provideFoldingRanges(document)
    {
        const text = document.getText();
        /** @type {Array<vscode.FoldingRange>} */
        const ranges = [];

        const regions = FIND_REGIONS(text);
        for (let i = 0; i < regions.length; i = i + 1)
        {
            ranges.push(new vscode.FoldingRange(regions[i].startLine, regions[i].endLine, vscode.FoldingRangeKind.Region));
        }

        const imports = PARSE_IMPORTS(text);
        if (imports.length >= 2)
        {
            const lineStarts = BUILD_LINE_STARTS(text);
            const firstLine = OFFSET_TO_LINE_COL(lineStarts, imports[0].start).line;
            const lastLine = OFFSET_TO_LINE_COL(lineStarts, imports[imports.length - 1].end).line;
            if (lastLine > firstLine)
            {
                ranges.push(new vscode.FoldingRange(firstLine, lastLine, vscode.FoldingRangeKind.Imports));
            }
        }

        const braceStack = [];
        for (let line = 0; line < document.lineCount; line = line + 1)
        {
            const lineText = document.lineAt(line).text;
            for (let c = 0; c < lineText.length; c = c + 1)
            {
                if (lineText[c] === '{')
                {
                    braceStack.push(line);
                }
                else if (lineText[c] === '}' && braceStack.length > 0)
                {
                    const startLine = braceStack.pop();
                    if (startLine !== undefined && line > startLine)
                    {
                        ranges.push(new vscode.FoldingRange(startLine, line));
                    }
                }
            }
        }
        return ranges;
    }
}

/**
 * InlayHintsProvider: shows 4-byte selectors next to external/public functions and Ether conversions.
 */
class SolidityInlayHintsProvider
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
     * @param {vscode.Range} range
     * @returns {Array<vscode.InlayHint>}
     */
    provideInlayHints(document, range)
    {
        const config = vscode.workspace.getConfiguration('openSolidity');
        if (!config.get('enableInlayHints', true))
        {
            return [];
        }
        const folder = vscode.workspace.getWorkspaceFolder(document.uri);
        const key = CANONICAL_SOURCE_KEY(this.importResolver.uriToSourceKey(document.uri, folder));
        const decls = this.astIndex.declarationsByFile.get(key) || [];
        /** @type {Array<vscode.InlayHint>} */
        const hints = [];

        for (let i = 0; i < decls.length; i = i + 1)
        {
            const d = decls[i];
            if ((d.kind === 'function' || d.kind === 'error') && d.selector && d.nameRange.startLine >= range.start.line && d.nameRange.startLine <= range.end.line)
            {
                const hint = new vscode.InlayHint(
                    new vscode.Position(d.nameRange.startLine, document.lineAt(d.nameRange.startLine).text.length),
                    '  // ' + d.selector
                );
                hint.paddingLeft = true;
                hints.push(hint);
            }
        }
        return hints;
    }
}

/**
 * LinkedEditingRangeProvider: synchronizes editing a function parameter name with its NatSpec @param tag.
 */
class SolidityLinkedEditingRangeProvider
{
    /**
     * @param {vscode.TextDocument} document
     * @param {vscode.Position} position
     * @returns {vscode.LinkedEditingRanges | undefined}
     */
    provideLinkedEditingRanges(document, position)
    {
        const wordRange = document.getWordRangeAtPosition(position);
        if (!wordRange)
        {
            return undefined;
        }
        const word = document.getText(wordRange);
        const ranges = [];
        const startLine = Math.max(0, position.line - 12);
        const endLine = Math.min(document.lineCount - 1, position.line + 12);
        const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const regex = new RegExp('@param\\s+(' + escaped + ')\\b');
        for (let line = startLine; line <= endLine; line = line + 1)
        {
            const txt = document.lineAt(line).text;
            const match = txt.match(regex);
            if (match && match.index !== undefined)
            {
                const idx = txt.indexOf(word, match.index);
                ranges.push(new vscode.Range(line, idx, line, idx + word.length));
            }
        }
        if (ranges.length === 0)
        {
            return undefined;
        }
        ranges.push(wordRange);
        return new vscode.LinkedEditingRanges(ranges);
    }
}

/**
 * Opt-in DocumentColorProvider (disabled by default to avoid noisy swatches on bytes32 hashes).
 */
class SolidityColorProvider
{
    /**
     * @param {vscode.TextDocument} document
     * @returns {Array<vscode.ColorInformation>}
     */
    provideDocumentColors(document)
    {
        const config = vscode.workspace.getConfiguration('openSolidity');
        if (!config.get('enableColorProvider', false))
        {
            return [];
        }
        /** @type {Array<vscode.ColorInformation>} */
        const colors = [];
        const text = document.getText();
        const regex = /\/\/[^\r\n]*#([0-9a-fA-F]{6})\b/g;
        const lineStarts = BUILD_LINE_STARTS(text);
        let match = regex.exec(text);
        while (match !== null)
        {
            const hex = match[1];
            const r = parseInt(hex.slice(0, 2), 16) / 255;
            const g = parseInt(hex.slice(2, 4), 16) / 255;
            const b = parseInt(hex.slice(4, 6), 16) / 255;
            const hashOffset = match[0].indexOf('#');
            const s = OFFSET_TO_LINE_COL(lineStarts, match.index + hashOffset);
            const e = OFFSET_TO_LINE_COL(lineStarts, match.index + hashOffset + 7);
            colors.push(new vscode.ColorInformation(new vscode.Range(s.line, s.character, e.line, e.character), new vscode.Color(r, g, b, 1)));
            match = regex.exec(text);
        }
        return colors;
    }

    /**
     * @param {vscode.Color} color
     * @returns {Array<vscode.ColorPresentation>}
     */
    provideColorPresentations(color)
    {
        const r = Math.round(color.red * 255).toString(16).padStart(2, '0');
        const g = Math.round(color.green * 255).toString(16).padStart(2, '0');
        const b = Math.round(color.blue * 255).toString(16).padStart(2, '0');
        return [new vscode.ColorPresentation('#' + r + g + b)];
    }
}

/**
 * DocumentDropEditProvider: dragging a .sol file into the editor inserts a relative import statement.
 */
class SolidityDropEditProvider
{
    /**
     * @param {vscode.TextDocument} document
     * @param {vscode.Position} _position
     * @param {vscode.DataTransfer} dataTransfer
     * @returns {Promise<vscode.DocumentDropEdit | undefined>}
     */
    async provideDocumentDropEdits(document, _position, dataTransfer)
    {
        const item = dataTransfer.get('text/uri-list');
        if (!item)
        {
            return undefined;
        }
        const raw = await item.asString();
        const firstLine = raw.split(/\r?\n/)[0].trim();
        if (!firstLine.endsWith('.sol'))
        {
            return undefined;
        }
        const droppedUri = vscode.Uri.parse(firstLine);
        const rel = RELATIVE_POSIX_PATH(DIRNAME_POSIX_PATH(document.uri.path), droppedUri.path);
        return new vscode.DocumentDropEdit('import "' + rel + '";\n');
    }
}

module.exports = {
    SoliditySignatureHelpProvider,
    SolidityRenameProvider,
    SolidityCodeLensProvider,
    SolidityFoldingRangeProvider,
    SolidityInlayHintsProvider,
    SolidityLinkedEditingRangeProvider,
    SolidityColorProvider,
    SolidityDropEditProvider
};
