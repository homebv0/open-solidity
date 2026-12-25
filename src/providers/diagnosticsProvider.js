// @ts-check
'use strict';

const vscode = require('vscode');
const {
    BUILD_LINE_STARTS,
    OFFSET_TO_LINE_COL,
    UTF8_BYTE_OFFSET_TO_CHAR_OFFSET,
    FIND_SPDX_HEADER,
    PARSE_PRAGMAS,
    FIND_ADDRESS_LITERALS,
    STRIP_COMMENTS_KEEP_OFFSETS
} = require('../core/lexer');
const { CHECK_EIP55_CHECKSUM } = require('../core/hashUtils');
const { ERROR_CODE_DOCS } = require('../core/constants');
const { IS_SOLIDITY_09_OR_LATER } = require('../core/semverUtils');

/**
 * Provides red ('E') and yellow ('W') Explorer badges matching Remix IDE's file tree behavior.
 */
class SolidityFileDecorationProvider
{
    constructor()
    {
        this.emitter = new vscode.EventEmitter();
        this.onDidChangeFileDecorations = this.emitter.event;
        /** @type {Map<string, 'error' | 'warning'>} */
        this.fileStatuses = new Map();
    }

    /**
     * Updates status map from a DiagnosticCollection.
     * @param {vscode.DiagnosticCollection} collection
     */
    refreshFromDiagnostics(collection)
    {
        /** @type {Array<vscode.Uri>} */
        const changed = [];
        this.fileStatuses.forEach(function (_val, key)
        {
            changed.push(vscode.Uri.parse(key));
        });
        this.fileStatuses.clear();

        const selfRef = this;
        collection.forEach(function (uri, diags)
        {
            let hasError = false;
            let hasWarning = false;
            for (let i = 0; i < diags.length; i = i + 1)
            {
                if (diags[i].severity === vscode.DiagnosticSeverity.Error)
                {
                    hasError = true;
                }
                else if (diags[i].severity === vscode.DiagnosticSeverity.Warning)
                {
                    hasWarning = true;
                }
            }
            if (hasError)
            {
                selfRef.fileStatuses.set(uri.toString(), 'error');
                changed.push(uri);
            }
            else if (hasWarning)
            {
                selfRef.fileStatuses.set(uri.toString(), 'warning');
                changed.push(uri);
            }
        });
        this.emitter.fire(changed);
    }

    /**
     * @param {vscode.Uri} uri
     * @returns {vscode.FileDecoration | undefined}
     */
    provideFileDecoration(uri)
    {
        const status = this.fileStatuses.get(uri.toString());
        if (status === 'error')
        {
            return new vscode.FileDecoration('E', 'Solidity compilation error', new vscode.ThemeColor('list.errorForeground'));
        }
        if (status === 'warning')
        {
            return new vscode.FileDecoration('W', 'Solidity compiler warning', new vscode.ThemeColor('list.warningForeground'));
        }
        return undefined;
    }
}

/**
 * Converts a solc error sourceLocation (UTF-8 byte offsets) into a VS Code Range.
 * @param {string} text
 * @param {Array<number>} lineStarts
 * @param {{ start?: number, end?: number } | undefined} loc
 * @returns {vscode.Range}
 */
function ENSURE_URI_BUCKET(map, uri)
{
    const s = uri.toString();
    if (!map.has(s))
    {
        map.set(s, []);
    }
    return map.get(s);
}

function GET_DIAG_SEV_LABEL(sev)
{
    if (sev === vscode.DiagnosticSeverity.Error)
    {
        return 'error';
    }
    return 'warning';
}

function SOLC_LOC_TO_RANGE(text, lineStarts, loc)
{
    if (!loc || typeof loc.start !== 'number' || loc.start < 0)
    {
        return new vscode.Range(0, 0, 0, 1);
    }
    const startChar = UTF8_BYTE_OFFSET_TO_CHAR_OFFSET(text, loc.start);
    let endByte = loc.start + 1;
    if (typeof loc.end === 'number' && loc.end > loc.start)
    {
        endByte = loc.end;
    }
    const endChar = UTF8_BYTE_OFFSET_TO_CHAR_OFFSET(text, endByte);
    const s = OFFSET_TO_LINE_COL(lineStarts, startChar);
    const e = OFFSET_TO_LINE_COL(lineStarts, endChar);
    return new vscode.Range(s.line, s.character, e.line, e.character);
}

/**
 * Runs instant local static checks (SPDX, pragma, Solidity 0.9.0 deprecations, EIP-55 checksums)
 * so diagnostics appear immediately even before solc finishes loading.
 * @param {vscode.TextDocument} document
 * @param {string} compilerVersion
 * @returns {Array<vscode.Diagnostic>}
 */
function RUN_LOCAL_STATIC_CHECKS(document, compilerVersion)
{
    const text = document.getText();
    const lineStarts = BUILD_LINE_STARTS(text);
    /** @type {Array<vscode.Diagnostic>} */
    const diags = [];

    const spdx = FIND_SPDX_HEADER(text);
    if (!spdx.found)
    {
        const d = new vscode.Diagnostic(
            new vscode.Range(0, 0, 0, 0),
            'Warning: SPDX license identifier not provided in source file.',
            vscode.DiagnosticSeverity.Warning
        );
        d.code = '1878';
        d.source = 'solc-lint';
        diags.push(d);
    }

    const pragmas = PARSE_PRAGMAS(text);
    let hasSolidityPragma = false;
    const is09 = IS_SOLIDITY_09_OR_LATER(compilerVersion);

    for (let i = 0; i < pragmas.length; i = i + 1)
    {
        const p = pragmas[i];
        const s = OFFSET_TO_LINE_COL(lineStarts, p.start);
        const e = OFFSET_TO_LINE_COL(lineStarts, p.end);
        const range = new vscode.Range(s.line, s.character, e.line, e.character);
        if (p.kind === 'solidity')
        {
            hasSolidityPragma = true;
        }
        if (p.kind === 'abicoder' && p.value === 'v1')
        {
            let sev = vscode.DiagnosticSeverity.Warning;
            if (is09)
            {
                sev = vscode.DiagnosticSeverity.Error;
            }
            const d = new vscode.Diagnostic(range, 'pragma abicoder v1 is removed in Solidity 0.9.0 (ABI coder v2 is mandatory).', sev);
            d.code = '0900-abicoder';
            d.source = 'solidity-0.9';
            diags.push(d);
        }
        if (p.kind === 'experimental' && p.value === 'ABIEncoderV2')
        {
            let sev = vscode.DiagnosticSeverity.Warning;
            if (is09)
            {
                sev = vscode.DiagnosticSeverity.Error;
            }
            const d = new vscode.Diagnostic(range, 'pragma experimental ABIEncoderV2 is removed in Solidity 0.9.0.', sev);
            d.code = '0900-abiev2';
            d.source = 'solidity-0.9';
            diags.push(d);
        }
        if (p.kind === 'experimental' && p.value === 'SMTChecker')
        {
            let sev = vscode.DiagnosticSeverity.Warning;
            if (is09)
            {
                sev = vscode.DiagnosticSeverity.Error;
            }
            const d = new vscode.Diagnostic(range, 'pragma experimental SMTChecker is removed in Solidity 0.9.0; configure modelChecker.engine = "chc".', sev);
            d.code = '0900-smt';
            d.source = 'solidity-0.9';
            diags.push(d);
        }
    }

    if (!hasSolidityPragma)
    {
        const d = new vscode.Diagnostic(
            new vscode.Range(0, 0, 0, 0),
            'Warning: Source file does not specify required compiler version!',
            vscode.DiagnosticSeverity.Warning
        );
        d.code = '3420';
        d.source = 'solc-lint';
        diags.push(d);
    }

    // Virtual modifier check (removed in Solidity 0.9.0)
    const modVirtualRegex = /\bmodifier\s+[A-Za-z_$][A-Za-z0-9_$]*\s*(?:\([^)]*\))?\s*\b(virtual|override)\b/g;
    const codeOnlyText = STRIP_COMMENTS_KEEP_OFFSETS(text, true);
    let mMatch = modVirtualRegex.exec(codeOnlyText);
    while (mMatch !== null)
    {
        const s = OFFSET_TO_LINE_COL(lineStarts, mMatch.index);
        const e = OFFSET_TO_LINE_COL(lineStarts, mMatch.index + mMatch[0].length);
        let sev = vscode.DiagnosticSeverity.Warning;
        if (is09)
        {
            sev = vscode.DiagnosticSeverity.Error;
        }
        const d = new vscode.Diagnostic(
            new vscode.Range(s.line, s.character, e.line, e.character),
            'Virtual/override modifiers are removed in Solidity 0.9.0. Delegate to a virtual internal helper function instead.',
            sev
        );
        d.code = '2443';
        d.source = 'solidity-0.9';
        diags.push(d);
        mMatch = modVirtualRegex.exec(codeOnlyText);
    }

    // EIP-55 address checksum check using local Keccak-256
    const addresses = FIND_ADDRESS_LITERALS(text);
    for (let i = 0; i < addresses.length; i = i + 1)
    {
        const addr = addresses[i];
        const info = CHECK_EIP55_CHECKSUM(addr.literal);
        if (info.hasMixedCase && !info.valid && info.checksummed)
        {
            const s = OFFSET_TO_LINE_COL(lineStarts, addr.start);
            const e = OFFSET_TO_LINE_COL(lineStarts, addr.end);
            const d = new vscode.Diagnostic(
                new vscode.Range(s.line, s.character, e.line, e.character),
                'Invalid EIP-55 address checksum. Expected ' + info.checksummed,
                vscode.DiagnosticSeverity.Warning
            );
            d.code = 'eip55';
            d.source = 'eip55-checksum';
            diags.push(d);
        }
    }

    return diags;
}

/**
 * Publishes combined solc compiler diagnostics and local static checks into VS Code.
 * @param {vscode.DiagnosticCollection} collection
 * @param {SolidityFileDecorationProvider} decorations
 * @param {vscode.TextDocument} rootDocument
 * @param {any} compileResult
 * @returns {{ errorCount: number, warningCount: number, items: Array<any> }}
 */
function APPLY_COMPILE_DIAGNOSTICS(collection, decorations, rootDocument, compileResult)
{
    /** @type {Map<string, Array<vscode.Diagnostic>>} */
    const perUri = new Map();
    /** @type {Map<string, vscode.Uri>} */
    const uriLookup = new Map();

    const rootKey = compileResult.rootKey;
    const sources = compileResult.sources || {};
    const keyToUri = compileResult.keyToUri || new Map();

    keyToUri.forEach(function (uri, key)
    {
        uriLookup.set(key, uri);
    });
    if (!uriLookup.has(rootKey))
    {
        uriLookup.set(rootKey, rootDocument.uri);
    }



    let errors = [];
    if (compileResult.output && Array.isArray(compileResult.output.errors))
    {
        errors = compileResult.output.errors;
    }
    let errorCount = 0;
    let warningCount = 0;
    /** @type {Array<any>} */
    const summaryItems = [];

    for (let i = 0; i < errors.length; i = i + 1)
    {
        const err = errors[i];
        let fileKey = rootKey;
        if (err.sourceLocation && err.sourceLocation.file)
        {
            fileKey = err.sourceLocation.file;
        }
        const targetUri = uriLookup.get(fileKey) || rootDocument.uri;
        let srcText = rootDocument.getText();
        if (sources[fileKey])
        {
            srcText = sources[fileKey].content;
        }
        const lineStarts = BUILD_LINE_STARTS(srcText);
        const range = SOLC_LOC_TO_RANGE(srcText, lineStarts, err.sourceLocation);

        let severity = vscode.DiagnosticSeverity.Error;
        let sevLabel = 'error';
        if (err.severity === 'warning')
        {
            severity = vscode.DiagnosticSeverity.Warning;
            sevLabel = 'warning';
            warningCount = warningCount + 1;
        }
        else if (err.severity === 'info')
        {
            severity = vscode.DiagnosticSeverity.Information;
            sevLabel = 'info';
        }
        else
        {
            errorCount = errorCount + 1;
        }

        const diag = new vscode.Diagnostic(range, err.message || err.formattedMessage || 'Solidity error', severity);
        diag.source = 'solc';
        if (err.errorCode)
        {
            diag.code = String(err.errorCode);
            if (ERROR_CODE_DOCS[diag.code])
            {
                diag.code = { value: diag.code, target: vscode.Uri.parse('https://docs.soliditylang.org/en/v0.9.0/') };
            }
        }

        if (Array.isArray(err.secondarySourceLocations) && err.secondarySourceLocations.length > 0)
        {
            /** @type {Array<vscode.DiagnosticRelatedInformation>} */
            const related = [];
            for (let s = 0; s < err.secondarySourceLocations.length; s = s + 1)
            {
                const sec = err.secondarySourceLocations[s];
                const secKey = sec.file || fileKey;
                const secUri = uriLookup.get(secKey) || targetUri;
                let secText = srcText;
                if (sources[secKey])
                {
                    secText = sources[secKey].content;
                }
                const secRange = SOLC_LOC_TO_RANGE(secText, BUILD_LINE_STARTS(secText), sec);
                related.push(new vscode.DiagnosticRelatedInformation(
                    new vscode.Location(secUri, secRange),
                    sec.message || 'Related location'
                ));
            }
            diag.relatedInformation = related;
        }

        ENSURE_URI_BUCKET(perUri, targetUri).push(diag);
        summaryItems.push({
            severity: sevLabel,
            code: err.errorCode ? String(err.errorCode) : '',
            message: diag.message,
            uri: targetUri.toString(),
            line: range.start.line,
            col: range.start.character
        });
    }

    // Missing imports explicit diagnostics
    const missing = compileResult.missingImports || [];
    for (let i = 0; i < missing.length; i = i + 1)
    {
        const m = missing[i];
        const targetUri = uriLookup.get(m.importer) || rootDocument.uri;
        const alreadyReported = ENSURE_URI_BUCKET(perUri, targetUri).some(function (d)
        {
            return d.message.includes(m.importPath);
        });
        if (!alreadyReported)
        {
            const d = new vscode.Diagnostic(
                new vscode.Range(0, 0, 0, 1),
                'Import not found: "' + m.importPath + '". Check path, remappings.txt, or openSolidity.enableRemoteImports.',
                vscode.DiagnosticSeverity.Error
            );
            d.code = '6275';
            d.source = 'import-resolver';
            ENSURE_URI_BUCKET(perUri, targetUri).push(d);
            errorCount = errorCount + 1;
            summaryItems.push({
                severity: 'error',
                code: '6275',
                message: d.message,
                uri: targetUri.toString(),
                line: 0,
                col: 0
            });
        }
    }

    // Merge local static checks (EIP-55, 0.9.0 deprecations) avoiding duplicate solc codes on same line
    const localChecks = RUN_LOCAL_STATIC_CHECKS(rootDocument, compileResult.compilerVersion || '');
    const rootBucket = ENSURE_URI_BUCKET(perUri, rootDocument.uri);
    for (let i = 0; i < localChecks.length; i = i + 1)
    {
        const lc = localChecks[i];
        const duplicate = rootBucket.some(function (existing)
        {
            return existing.code === lc.code && existing.range.start.line === lc.range.start.line;
        });
        if (!duplicate)
        {
            rootBucket.push(lc);
            if (lc.severity === vscode.DiagnosticSeverity.Error)
            {
                errorCount = errorCount + 1;
            }
            else if (lc.severity === vscode.DiagnosticSeverity.Warning)
            {
                warningCount = warningCount + 1;
            }
            summaryItems.push({
                severity: GET_DIAG_SEV_LABEL(lc.severity),
                code: String(lc.code || ''),
                message: lc.message,
                uri: rootDocument.uri.toString(),
                line: lc.range.start.line,
                col: lc.range.start.character
            });
        }
    }

    collection.clear();
    perUri.forEach(function (diags, uriStr)
    {
        collection.set(vscode.Uri.parse(uriStr), diags);
    });
    decorations.refreshFromDiagnostics(collection);

    return {
        errorCount: errorCount,
        warningCount: warningCount,
        items: summaryItems
    };
}

module.exports = {
    SolidityFileDecorationProvider,
    RUN_LOCAL_STATIC_CHECKS,
    APPLY_COMPILE_DIAGNOSTICS
};
