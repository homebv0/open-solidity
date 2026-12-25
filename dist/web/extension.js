'use strict';
(function () {
const __modules = {
"src/extension.js": function(module, exports, __require) {
// @ts-check
'use strict';

const vscode = require('vscode');
const { AstIndex } = __require("src/core/astIndex.js");
const { KECCAK256_TEXT, COMPUTE_SELECTOR_HEX, COMPUTE_TOPIC0_HEX } = __require("src/core/hashUtils.js");
const { ImportResolver } = __require("src/compiler/importResolver.js");
const { SolcRegistry } = __require("src/compiler/solcRegistry.js");
const { CompilerHost } = __require("src/compiler/compilerHost.js");
const { FLATTEN_SOURCES } = __require("src/compiler/flattener.js");
const { SolidityFileDecorationProvider, APPLY_COMPILE_DIAGNOSTICS, RUN_LOCAL_STATIC_CHECKS } = __require("src/providers/diagnosticsProvider.js");
const { SolidityCompletionProvider, SolidityInlineCompletionProvider } = __require("src/providers/completionProvider.js");
const { SolidityHoverProvider } = __require("src/providers/hoverProvider.js");
const {
    SolidityDefinitionProvider,
    SolidityDeclarationProvider,
    SolidityTypeDefinitionProvider,
    SolidityImplementationProvider,
    SolidityReferenceProvider,
    SolidityDocumentHighlightProvider,
    SolidityDocumentLinkProvider,
    SoliditySelectionRangeProvider
} = __require("src/providers/navigationProviders.js");
const { SolidityCallHierarchyProvider, SolidityTypeHierarchyProvider } = __require("src/providers/hierarchyProviders.js");
const { SolidityDocumentSymbolProvider, SolidityWorkspaceSymbolProvider } = __require("src/providers/symbolProviders.js");
const { SolidityCodeActionProvider } = __require("src/providers/codeActionProvider.js");
const { SolidityFormattingProvider } = __require("src/providers/formattingProvider.js");
const { SEMANTIC_TOKENS_LEGEND, SoliditySemanticTokensProvider } = __require("src/providers/semanticTokensProvider.js");
const {
    SoliditySignatureHelpProvider,
    SolidityRenameProvider,
    SolidityCodeLensProvider,
    SolidityFoldingRangeProvider,
    SolidityInlayHintsProvider,
    SolidityLinkedEditingRangeProvider,
    SolidityColorProvider,
    SolidityDropEditProvider
} = __require("src/providers/editorEnhancements.js");
const { SolidityTaskProvider, CompilerWebviewProvider } = __require("src/providers/taskAndViewProvider.js");

const SOL_SELECTOR = [{ language: 'solidity', scheme: '*' }];

/**
 * Main extension controller orchestrating compiler lifecycle, language providers, status bar, and webview.
 */
class OpenSolidityController
{
    /**
     * @param {vscode.ExtensionContext} context
     */
    constructor(context)
    {
        this.context = context;
        this.output = vscode.window.createOutputChannel('Open Solidity');
        this.diagnostics = vscode.languages.createDiagnosticCollection('solidity');
        this.fileDecorations = new SolidityFileDecorationProvider();
        this.astIndex = new AstIndex();
        this.importResolver = new ImportResolver(context, this.output);
        this.registry = new SolcRegistry(context, this.output);
        this.compilerHost = new CompilerHost(this.registry, this.importResolver, this.output);
        this.webviewProvider = new CompilerWebviewProvider(context, this);
        this.statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
        this.statusBar.command = 'openSolidity.selectCompilerVersion';
        this.statusBar.text = '$(symbol-struct) solc: auto';
        this.statusBar.tooltip = 'Click to select Solidity compiler version';
        this.statusBar.show();

        /** @type {any} */
        this.lastCompile = null;
        this.lastErrorCount = 0;
        this.lastWarningCount = 0;
        /** @type {Array<any>} */
        this.lastDiagItems = [];
        this.lastStatusText = 'Ready';
        /** @type {any} */
        this.debounceTimer = null;
    }

    /**
     * Reads current extension settings snapshot.
     */
    getSettingsSnapshot()
    {
        const cfg = vscode.workspace.getConfiguration('openSolidity');
        return {
            compilerVersion: String(cfg.get('compilerVersion', 'auto')),
            autoCompile: Boolean(cfg.get('autoCompile', false)),
            optimizerEnabled: Boolean(cfg.get('optimizerEnabled', false)),
            optimizerRuns: Number(cfg.get('optimizerRuns', 200)),
            viaIR: Boolean(cfg.get('viaIR', false)),
            evmVersion: String(cfg.get('evmVersion', 'auto')),
            appendCBORMetadata: Boolean(cfg.get('appendCBORMetadata', true))
        };
    }

    /**
     * Pushes current state to sidebar webview and status bar.
     */
    syncUi()
    {
        const contracts = [];
        this.astIndex.compiledContracts.forEach(function (c)
        {
            contracts.push({
                id: c.id,
                name: c.name,
                fileName: c.sourceKey.split('/').pop() || c.sourceKey
            });
        });

        const ver = this.astIndex.compilerVersion || this.getSettingsSnapshot().compilerVersion;
        let icon = '$(check)';
        if (this.lastErrorCount > 0)
        {
            icon = '$(error)';
        }
        else if (this.lastWarningCount > 0)
        {
            icon = '$(warning)';
        }
        this.statusBar.text = icon + ' solc ' + ver + ' (' + String(this.lastErrorCount) + 'E/' + String(this.lastWarningCount) + 'W)';

        this.webviewProvider.postState({
            settings: this.getSettingsSnapshot(),
            versions: this.registry.builds.slice(0, 80),
            activeCompiler: ver,
            statusText: this.lastStatusText,
            errorCount: this.lastErrorCount,
            warningCount: this.lastWarningCount,
            contracts: contracts,
            diagnostics: this.lastDiagItems
        });
    }

    /**
     * Handles messages originating from the Remix-style Compiler sidebar webview.
     * @param {any} msg
     */
    async handleWebviewMessage(msg)
    {
        if (!msg || !msg.type)
        {
            return;
        }
        if (msg.type === 'ready')
        {
            await this.registry.fetchBuildList(false);
            this.syncUi();
        }
        else if (msg.type === 'refreshVersions')
        {
            await this.registry.fetchBuildList(true);
            this.syncUi();
        }
        else if (msg.type === 'updateSetting')
        {
            await vscode.workspace.getConfiguration('openSolidity').update(msg.key, msg.value, vscode.ConfigurationTarget.Global);
            this.syncUi();
            if (vscode.window.activeTextEditor && vscode.window.activeTextEditor.document.languageId === 'solidity')
            {
                await this.compileDocument(vscode.window.activeTextEditor.document);
            }
        }
        else if (msg.type === 'compileActive')
        {
            await this.compileActiveEditor();
        }
        else if (msg.type === 'copyAbi')
        {
            await this.copyContractArtifact('abi', msg.contractId);
        }
        else if (msg.type === 'copyBytecode')
        {
            await this.copyContractArtifact('bytecode', msg.contractId);
        }
        else if (msg.type === 'copyRuntime')
        {
            await this.copyContractArtifact('deployedBytecode', msg.contractId);
        }
        else if (msg.type === 'flattenActive')
        {
            await this.flattenActiveEditor();
        }
        else if (msg.type === 'openDiagnostic' && msg.uri)
        {
            const targetUri = vscode.Uri.parse(msg.uri);
            const doc = await vscode.workspace.openTextDocument(targetUri);
            const editor = await vscode.window.showTextDocument(doc);
            const pos = new vscode.Position(Number(msg.line || 0), Number(msg.col || 0));
            editor.selection = new vscode.Selection(pos, pos);
            editor.revealRange(new vscode.Range(pos, pos));
        }
    }

    /**
     * Debounced auto-compile hook triggered on edits.
     * @param {vscode.TextDocument} document
     */
    scheduleAutoCompile(document)
    {
        if (document.languageId !== 'solidity')
        {
            return;
        }
        // Keep the typing path idle unless background compilation is explicitly enabled.
        const cfg = vscode.workspace.getConfiguration('openSolidity');
        if (!cfg.get('autoCompile', false))
        {
            return;
        }
        if (this.debounceTimer)
        {
            clearTimeout(this.debounceTimer);
        }
        const delay = Math.max(800, Number(cfg.get('autoCompileDelayMs', 1200)));
        const selfRef = this;
        this.debounceTimer = setTimeout(function ()
        {
            selfRef.compileDocument(document);
        }, delay);
    }

    /**
     * Runs full compilation pipeline on a single document.
     * @param {vscode.TextDocument} document
     */
    async compileDocument(document)
    {
        this.lastStatusText = 'Compiling…';
        this.statusBar.text = '$(sync~spin) Compiling Solidity…';
        this.syncUi();
        try
        {
            const result = await this.compilerHost.compileDocument(document);
            this.lastCompile = result;
            this.astIndex.updateFromSolcOutput(result.output, result.sources, result.compilerVersion);
            const summary = APPLY_COMPILE_DIAGNOSTICS(this.diagnostics, this.fileDecorations, document, result);
            this.lastErrorCount = summary.errorCount;
            this.lastWarningCount = summary.warningCount;
            this.lastDiagItems = summary.items;
            if (summary.errorCount > 0)
            {
                this.lastStatusText = 'Failed';
            }
            else
            {
                this.lastStatusText = 'Compiled OK';
            }
            this.output.appendLine('[compile] ' + result.rootKey + ' with ' + result.compilerVersion + ' -> ' + String(summary.errorCount) + ' errors, ' + String(summary.warningCount) + ' warnings');
        }
        catch (err)
        {
            this.lastStatusText = 'Error';
            let errText = String(err);
            if (err && err.stack)
            {
                errText = String(err.stack);
            }
            this.output.appendLine('[compile] Fatal error: ' + errText);
            vscode.window.showErrorMessage('Open Solidity compilation failed: ' + String(err));
        }
        this.syncUi();
    }

    async compileActiveEditor()
    {
        const editor = vscode.window.activeTextEditor;
        if (!editor || editor.document.languageId !== 'solidity')
        {
            vscode.window.showInformationMessage('Open a .sol file to compile.');
            return;
        }
        await this.compileDocument(editor.document);
    }

    async compileWorkspace()
    {
        const files = await vscode.workspace.findFiles('**/*.sol', '**/node_modules/**', 50);
        for (let i = 0; i < files.length; i = i + 1)
        {
            const doc = await vscode.workspace.openTextDocument(files[i]);
            await this.compileDocument(doc);
        }
        vscode.window.showInformationMessage('Compiled ' + String(files.length) + ' workspace Solidity file(s).');
    }

    async selectCompilerVersion()
    {
        const builds = await this.registry.fetchBuildList(true);
        /** @type {Array<{ label: string, description: string, value: string }>} */
        const picks = [{ label: 'auto', description: 'Automatically match pragma solidity', value: 'auto' }];
        for (let i = 0; i < builds.length; i = i + 1)
        {
            picks.push({
                label: builds[i].longVersion,
                description: builds[i].version,
                value: builds[i].longVersion
            });
        }
        const selected = await vscode.window.showQuickPick(picks, { placeHolder: 'Select Solidity compiler version (verified via SHA-256 & Keccak-256)' });
        if (!selected)
        {
            return;
        }
        await vscode.workspace.getConfiguration('openSolidity').update('compilerVersion', selected.value, vscode.ConfigurationTarget.Global);
        this.syncUi();
        await this.compileActiveEditor();
    }

    async selectEvmVersion()
    {
        const versions = ['auto', 'osaka', 'prague', 'cancun', 'shanghai', 'paris', 'london', 'berlin', 'istanbul'];
        const selected = await vscode.window.showQuickPick(versions, { placeHolder: 'Select EVM target version (0.9.0 defaults to osaka)' });
        if (!selected)
        {
            return;
        }
        await vscode.workspace.getConfiguration('openSolidity').update('evmVersion', selected, vscode.ConfigurationTarget.Global);
        this.syncUi();
    }

    /**
     * Copies ABI, creation bytecode, or runtime bytecode of a compiled contract.
     * @param {'abi' | 'bytecode' | 'deployedBytecode'} field
     * @param {string} [preferredId]
     */
    async copyContractArtifact(field, preferredId)
    {
        let contract = null;
        if (preferredId && this.astIndex.compiledContracts.has(preferredId))
        {
            contract = this.astIndex.compiledContracts.get(preferredId);
        }
        else
        {
            const first = this.astIndex.compiledContracts.values().next();
            if (!first.done)
            {
                contract = first.value;
            }
        }
        if (!contract)
        {
            vscode.window.showWarningMessage('No compiled contract available. Compile a .sol file first.');
            return;
        }
        let payload = '';
        if (field === 'abi')
        {
            payload = JSON.stringify(contract.abi, null, 2);
        }
        else if (field === 'bytecode')
        {
            payload = '0x' + contract.bytecode;
        }
        else
        {
            payload = '0x' + contract.deployedBytecode;
        }
        await vscode.env.clipboard.writeText(payload);
        vscode.window.showInformationMessage('Copied ' + contract.name + ' ' + field + ' to clipboard.');
    }

    async flattenActiveEditor()
    {
        const editor = vscode.window.activeTextEditor;
        if (!editor || editor.document.languageId !== 'solidity')
        {
            return;
        }
        const graph = await this.importResolver.collectImportGraph(editor.document);
        const flattened = FLATTEN_SOURCES(graph.rootKey, graph.sources);
        const doc = await vscode.workspace.openTextDocument({ language: 'solidity', content: flattened });
        await vscode.window.showTextDocument(doc);
    }

    async computeKeccakInteractive()
    {
        const input = await vscode.window.showInputBox({
            prompt: 'Enter text or canonical Solidity signature (e.g. transfer(address,uint256))',
            placeHolder: 'transfer(address,uint256)'
        });
        if (input === undefined)
        {
            return;
        }
        const fullHash = KECCAK256_TEXT(input);
        const sel = COMPUTE_SELECTOR_HEX(input);
        const topic = COMPUTE_TOPIC0_HEX(input);
        let msg = 'Keccak-256: ' + fullHash;
        if (sel)
        {
            msg = msg + ' | Selector: ' + sel;
        }
        void topic;
        await vscode.env.clipboard.writeText(fullHash);
        vscode.window.showInformationMessage(msg + ' (copied full hash)');
    }

    async showStorageLayout()
    {
        const first = this.astIndex.compiledContracts.values().next();
        if (first.done || !first.value.storageLayout)
        {
            vscode.window.showWarningMessage('No storage layout available. Compile first.');
            return;
        }
        const doc = await vscode.workspace.openTextDocument({
            language: 'json',
            content: JSON.stringify(first.value.storageLayout, null, 2)
        });
        await vscode.window.showTextDocument(doc);
    }

    dispose()
    {
        if (this.debounceTimer)
        {
            clearTimeout(this.debounceTimer);
        }
        this.compilerHost.dispose();
        this.diagnostics.dispose();
        this.statusBar.dispose();
        this.output.dispose();
    }
}

/**
 * Extension activation entry point (Desktop Node AND Web Worker host).
 * @param {vscode.ExtensionContext} context
 */
function activate(context)
{
    const controller = new OpenSolidityController(context);
    const fmtProvider = new SolidityFormattingProvider();

    context.subscriptions.push(
        controller,
        vscode.window.registerFileDecorationProvider(controller.fileDecorations),
        vscode.window.registerWebviewViewProvider('openSolidity.compilerView', controller.webviewProvider),
        vscode.languages.registerCompletionItemProvider(SOL_SELECTOR, new SolidityCompletionProvider(controller.astIndex), '.', '/', '@', '"', "'", ':'),
        vscode.languages.registerHoverProvider(SOL_SELECTOR, new SolidityHoverProvider(controller.astIndex, controller.importResolver)),
        vscode.languages.registerSignatureHelpProvider(SOL_SELECTOR, new SoliditySignatureHelpProvider(controller.astIndex), '(', ','),
        vscode.languages.registerDefinitionProvider(SOL_SELECTOR, new SolidityDefinitionProvider(controller.astIndex, controller.importResolver)),
        vscode.languages.registerDeclarationProvider(SOL_SELECTOR, new SolidityDeclarationProvider(controller.astIndex, controller.importResolver)),
        vscode.languages.registerTypeDefinitionProvider(SOL_SELECTOR, new SolidityTypeDefinitionProvider(controller.astIndex, controller.importResolver)),
        vscode.languages.registerImplementationProvider(SOL_SELECTOR, new SolidityImplementationProvider(controller.astIndex, controller.importResolver)),
        vscode.languages.registerReferenceProvider(SOL_SELECTOR, new SolidityReferenceProvider(controller.astIndex, controller.importResolver)),
        vscode.languages.registerDocumentHighlightProvider(SOL_SELECTOR, new SolidityDocumentHighlightProvider(controller.astIndex, controller.importResolver)),
        vscode.languages.registerRenameProvider(SOL_SELECTOR, new SolidityRenameProvider(controller.astIndex, controller.importResolver)),
        vscode.languages.registerDocumentSymbolProvider(SOL_SELECTOR, new SolidityDocumentSymbolProvider(controller.astIndex, controller.importResolver)),
        vscode.languages.registerWorkspaceSymbolProvider(new SolidityWorkspaceSymbolProvider(controller.astIndex, controller.importResolver)),
        vscode.languages.registerCodeActionsProvider(SOL_SELECTOR, new SolidityCodeActionProvider(), {
            providedCodeActionKinds: [vscode.CodeActionKind.QuickFix, vscode.CodeActionKind.Refactor]
        }),
        vscode.languages.registerDocumentFormattingEditProvider(SOL_SELECTOR, fmtProvider),
        vscode.languages.registerDocumentRangeFormattingEditProvider(SOL_SELECTOR, fmtProvider),
        vscode.languages.registerOnTypeFormattingEditProvider(SOL_SELECTOR, fmtProvider, '}'),
        vscode.languages.registerFoldingRangeProvider(SOL_SELECTOR, new SolidityFoldingRangeProvider()),
        vscode.languages.registerDocumentLinkProvider(SOL_SELECTOR, new SolidityDocumentLinkProvider(controller.importResolver)),
        vscode.tasks.registerTaskProvider('openSolidity', new SolidityTaskProvider()),

        vscode.commands.registerCommand('openSolidity.compileActive', function ()
        {
            controller.compileActiveEditor();
        }),
        vscode.commands.registerCommand('openSolidity.compileWorkspace', function ()
        {
            controller.compileWorkspace();
        }),
        vscode.commands.registerCommand('openSolidity.selectCompilerVersion', function ()
        {
            controller.selectCompilerVersion();
        }),
        vscode.commands.registerCommand('openSolidity.toggleAutoCompile', async function ()
        {
            const cfg = vscode.workspace.getConfiguration('openSolidity');
            await cfg.update('autoCompile', !cfg.get('autoCompile', false), vscode.ConfigurationTarget.Global);
            controller.syncUi();
        }),
        vscode.commands.registerCommand('openSolidity.toggleOptimizer', async function ()
        {
            const cfg = vscode.workspace.getConfiguration('openSolidity');
            await cfg.update('optimizerEnabled', !cfg.get('optimizerEnabled', false), vscode.ConfigurationTarget.Global);
            controller.syncUi();
        }),
        vscode.commands.registerCommand('openSolidity.selectEvmVersion', function ()
        {
            controller.selectEvmVersion();
        }),
        vscode.commands.registerCommand('openSolidity.flattenActive', function ()
        {
            controller.flattenActiveEditor();
        }),
        vscode.commands.registerCommand('openSolidity.copyAbi', function ()
        {
            controller.copyContractArtifact('abi');
        }),
        vscode.commands.registerCommand('openSolidity.copyBytecode', function ()
        {
            controller.copyContractArtifact('bytecode');
        }),
        vscode.commands.registerCommand('openSolidity.copyDeployedBytecode', function ()
        {
            controller.copyContractArtifact('deployedBytecode');
        }),
        vscode.commands.registerCommand('openSolidity.computeKeccak', function ()
        {
            controller.computeKeccakInteractive();
        }),
        vscode.commands.registerCommand('openSolidity.showStorageLayout', function ()
        {
            controller.showStorageLayout();
        }),
        vscode.commands.registerCommand('openSolidity.clearImportCache', async function ()
        {
            await controller.importResolver.clearCache();
            await controller.registry.clearCache();
            vscode.window.showInformationMessage('Cleared Open Solidity import & compiler caches.');
        }),
        vscode.commands.registerCommand('openSolidity.showOutput', function ()
        {
            controller.output.show(true);
        }),

        vscode.workspace.onDidChangeTextDocument(function (ev)
        {
            controller.scheduleAutoCompile(ev.document);
        }),
        vscode.workspace.onDidSaveTextDocument(function (doc)
        {
            if (doc.languageId === 'solidity' && vscode.workspace.getConfiguration('openSolidity').get('compileOnSave', false))
            {
                controller.compileDocument(doc);
            }
        })
    );

}

function deactivate()
{
    // Cleanup handled by context.subscriptions.
}

module.exports = {
    activate: activate,
    deactivate: deactivate
};

},
"src/core/astIndex.js": function(module, exports, __require) {
// @ts-check
'use strict';

const { BUILD_LINE_STARTS, OFFSET_TO_LINE_COL, UTF8_BYTE_OFFSET_TO_CHAR_OFFSET, STRIP_COMMENTS_KEEP_OFFSETS } = __require("src/core/lexer.js");
const { BUILD_CANONICAL_SIGNATURE, COMPUTE_SELECTOR_HEX, COMPUTE_TOPIC0_HEX } = __require("src/core/hashUtils.js");

/**
 * Parses solc AST `src` string ("byteOffset:byteLength:sourceIndex").
 * @param {string} src
 * @returns {{ start: number, length: number, sourceIndex: number } | null}
 */
function PARSE_SRC_FIELD(src)
{
    if (!src || typeof src !== 'string')
    {
        return null;
    }
    const parts = src.split(':');
    if (parts.length < 3)
    {
        return null;
    }
    const start = Number(parts[0]);
    const length = Number(parts[1]);
    const sourceIndex = Number(parts[2]);
    if (Number.isNaN(start) || Number.isNaN(length) || Number.isNaN(sourceIndex))
    {
        return null;
    }
    return { start: start, length: length, sourceIndex: sourceIndex };
}

/**
 * Extracts type string from a Solidity 0.4-0.9 AST node safely.
 * @param {any} node
 * @returns {string}
 */
function EXTRACT_AST_TYPE_STRING(node)
{
    if (!node)
    {
        return '';
    }
    if (node.typeDescriptions && node.typeDescriptions.typeString)
    {
        return String(node.typeDescriptions.typeString);
    }
    if (node.typeName && node.typeName.name)
    {
        return String(node.typeName.name);
    }
    return '';
}

/**
 * Extracts parameter ABI type names from an AST ParameterList node.
 * @param {any} paramListNode
 * @returns {Array<string>}
 */
function EXTRACT_PARAM_TYPES(paramListNode)
{
    const types = [];
    if (!paramListNode || !Array.isArray(paramListNode.parameters))
    {
        return types;
    }
    for (let i = 0; i < paramListNode.parameters.length; i = i + 1)
    {
        const p = paramListNode.parameters[i];
        let t = EXTRACT_AST_TYPE_STRING(p);
        if (t.startsWith('enum '))
        {
            t = 'uint8';
        }
        else if (t.startsWith('contract ') || t.startsWith('interface '))
        {
            t = 'address';
        }
        else if (t.startsWith('struct '))
        {
            t = 'tuple';
        }
        types.push(t);
    }
    return types;
}

/**
 * Builds parameter metadata list for SignatureHelp & InlayHints.
 * @param {any} paramListNode
 * @returns {Array<{ name: string, type: string }>}
 */
function EXTRACT_PARAM_INFO(paramListNode)
{
    const list = [];
    if (!paramListNode || !Array.isArray(paramListNode.parameters))
    {
        return list;
    }
    for (let i = 0; i < paramListNode.parameters.length; i = i + 1)
    {
        const p = paramListNode.parameters[i];
        list.push({
            name: p.name || '',
            type: EXTRACT_AST_TYPE_STRING(p)
        });
    }
    return list;
}

/**
 * Finds the exact identifier span inside a declaration node's text.
 * @param {string} sourceText
 * @param {number} startChar
 * @param {number} endChar
 * @param {string} name
 * @returns {{ start: number, end: number }}
 */
function LOCATE_NAME_SPAN(sourceText, startChar, endChar, name)
{
    if (!name)
    {
        return { start: startChar, end: endChar };
    }
    const slice = sourceText.slice(startChar, Math.min(endChar, startChar + 240));
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp('\\b' + escaped + '\\b');
    const match = slice.match(regex);
    if (!match || match.index === undefined)
    {
        return { start: startChar, end: Math.min(endChar, startChar + name.length) };
    }
    const s = startChar + match.index;
    return { start: s, end: s + name.length };
}

/**
 * Indexes solc Standard JSON compilation output into a fast cross-file symbol, reference,
 * inheritance, call-graph, and semantic-token index.
 * Compatible with BOTH Solidity 0.9.0 AST (isRuntimeConstant, non-virtual modifiers) and older 0.5-0.8 ASTs.
 */

function EXTRACT_BYTECODE(evmObj, key)
{
    if (evmObj && evmObj[key] && evmObj[key].object)
    {
        return String(evmObj[key].object);
    }
    return '';
}

function EXTRACT_EVM_FIELD(evmObj, key, fallbackValue)
{
    if (evmObj && evmObj[key])
    {
        return evmObj[key];
    }
    return fallbackValue;
}

function GET_OPTIONAL_PROP(obj, prop, fallbackValue)
{
    if (obj && obj[prop] !== undefined && obj[prop] !== null)
    {
        return obj[prop];
    }
    return fallbackValue;
}

class AstIndex
{
    constructor()
    {
        /** @type {Map<number, any>} */
        this.declarationsById = new Map();
        /** @type {Map<string, Array<any>>} */
        this.declarationsByFile = new Map();
        /** @type {Map<string, Array<any>>} */
        this.declarationsByName = new Map();
        /** @type {Map<number, Array<any>>} */
        this.referencesByDeclId = new Map();
        /** @type {Map<string, Array<any>>} */
        this.referencesByFile = new Map();
        /** @type {Map<number, Array<number>>} */
        this.callsOutgoing = new Map();
        /** @type {Map<number, Array<number>>} */
        this.callsIncoming = new Map();
        /** @type {Map<number, Array<number>>} */
        this.baseContracts = new Map();
        /** @type {Map<number, Array<number>>} */
        this.derivedContracts = new Map();
        /** @type {Map<string, string>} */
        this.sourceKeyToText = new Map();
        /** @type {Map<string, Array<number>>} */
        this.sourceKeyToLineStarts = new Map();
        /** @type {Map<string, any>} */
        this.compiledContracts = new Map();
        /** @type {string} */
        this.compilerVersion = '';
        /** @type {number} */
        this.nextFallbackId = -1;
    }

    /**
     * Converts byte offset & byte length into VS Code-compatible 0-based range data.
     * @param {string} sourceKey
     * @param {number} byteStart
     * @param {number} byteLength
     * @returns {{ startChar: number, endChar: number, startLine: number, startCol: number, endLine: number, endCol: number } | null}
     */
    byteSpanToRange(sourceKey, byteStart, byteLength)
    {
        const text = this.sourceKeyToText.get(sourceKey);
        const lineStarts = this.sourceKeyToLineStarts.get(sourceKey);
        if (text === undefined || !lineStarts)
        {
            return null;
        }
        const startChar = UTF8_BYTE_OFFSET_TO_CHAR_OFFSET(text, byteStart);
        const endChar = UTF8_BYTE_OFFSET_TO_CHAR_OFFSET(text, byteStart + byteLength);
        const sPos = OFFSET_TO_LINE_COL(lineStarts, startChar);
        const ePos = OFFSET_TO_LINE_COL(lineStarts, endChar);
        return {
            startChar: startChar,
            endChar: endChar,
            startLine: sPos.line,
            startCol: sPos.character,
            endLine: ePos.line,
            endCol: ePos.character
        };
    }

    /**
     * Registers a declaration entry.
     * @param {any} decl
     */
    addDeclaration(decl)
    {
        this.declarationsById.set(decl.id, decl);
        if (!this.declarationsByFile.has(decl.sourceKey))
        {
            this.declarationsByFile.set(decl.sourceKey, []);
        }
        this.declarationsByFile.get(decl.sourceKey).push(decl);
        if (decl.name)
        {
            if (!this.declarationsByName.has(decl.name))
            {
                this.declarationsByName.set(decl.name, []);
            }
            this.declarationsByName.get(decl.name).push(decl);
        }
    }

    /**
     * Registers a reference occurrence.
     * @param {any} ref
     */
    addReference(ref)
    {
        if (!this.referencesByDeclId.has(ref.declId))
        {
            this.referencesByDeclId.set(ref.declId, []);
        }
        this.referencesByDeclId.get(ref.declId).push(ref);
        if (!this.referencesByFile.has(ref.sourceKey))
        {
            this.referencesByFile.set(ref.sourceKey, []);
        }
        this.referencesByFile.get(ref.sourceKey).push(ref);
    }

    /**
     * Updates index from full solc Standard JSON output.
     * @param {any} output
     * @param {Record<string, { content: string }>} sources
     * @param {string} compilerVersion
     */
    updateFromSolcOutput(output, sources, compilerVersion)
    {
        this.declarationsById.clear();
        this.declarationsByFile.clear();
        this.declarationsByName.clear();
        this.referencesByDeclId.clear();
        this.referencesByFile.clear();
        this.callsOutgoing.clear();
        this.callsIncoming.clear();
        this.baseContracts.clear();
        this.derivedContracts.clear();
        this.sourceKeyToText.clear();
        this.sourceKeyToLineStarts.clear();
        this.compiledContracts.clear();
        this.compilerVersion = compilerVersion || '';

        const sourceKeys = Object.keys(sources || {});
        for (let i = 0; i < sourceKeys.length; i = i + 1)
        {
            const key = sourceKeys[i];
            const text = sources[key].content || '';
            this.sourceKeyToText.set(key, text);
            this.sourceKeyToLineStarts.set(key, BUILD_LINE_STARTS(text));
        }

        const gasByContractMethod = new Map();
        const selectorByContractMethod = new Map();
        const devdocByContract = new Map();
        const userdocByContract = new Map();

        if (output && output.contracts)
        {
            const fileKeys = Object.keys(output.contracts);
            for (let i = 0; i < fileKeys.length; i = i + 1)
            {
                const fKey = fileKeys[i];
                const contractsObj = output.contracts[fKey];
                const cNames = Object.keys(contractsObj || {});
                for (let j = 0; j < cNames.length; j = j + 1)
                {
                    const cName = cNames[j];
                    const cData = contractsObj[cName];
                    const fullId = fKey + ':' + cName;
                    this.compiledContracts.set(fullId, {
                        id: fullId,
                        sourceKey: fKey,
                        name: cName,
                        abi: cData.abi || [],
                        bytecode: EXTRACT_BYTECODE(cData.evm, 'bytecode'),
                        deployedBytecode: EXTRACT_BYTECODE(cData.evm, 'deployedBytecode'),
                        gasEstimates: EXTRACT_EVM_FIELD(cData.evm, 'gasEstimates', null),
                        methodIdentifiers: EXTRACT_EVM_FIELD(cData.evm, 'methodIdentifiers', {}),
                        storageLayout: cData.storageLayout || null,
                        devdoc: cData.devdoc || null,
                        userdoc: cData.userdoc || null,
                        metadata: cData.metadata || null
                    });
                    if (cData.evm && cData.evm.gasEstimates && cData.evm.gasEstimates.external)
                    {
                        gasByContractMethod.set(fullId, cData.evm.gasEstimates.external);
                    }
                    if (cData.evm && cData.evm.methodIdentifiers)
                    {
                        selectorByContractMethod.set(fullId, cData.evm.methodIdentifiers);
                    }
                    if (cData.devdoc)
                    {
                        devdocByContract.set(fullId, cData.devdoc);
                    }
                    if (cData.userdoc)
                    {
                        userdocByContract.set(fullId, cData.userdoc);
                    }
                }
            }
        }

        if (output && output.sources)
        {
            const outKeys = Object.keys(output.sources);
            for (let i = 0; i < outKeys.length; i = i + 1)
            {
                const key = outKeys[i];
                let ast = null;
                if (output.sources[key])
                {
                    ast = output.sources[key].ast;
                }
                if (ast)
                {
                    this.walkAstNode(ast, key, null, null, {
                        gasByContractMethod: gasByContractMethod,
                        selectorByContractMethod: selectorByContractMethod,
                        devdocByContract: devdocByContract,
                        userdocByContract: userdocByContract
                    });
                }
            }
        }
    }

    /**
     * Recursive AST walker extracting declarations, references, inheritance, and call graph.
     * @param {any} node
     * @param {string} sourceKey
     * @param {any} currentContract
     * @param {any} currentCallable
     * @param {any} metaMaps
     */
    walkAstNode(node, sourceKey, currentContract, currentCallable, metaMaps)
    {
        if (!node || typeof node !== 'object')
        {
            return;
        }
        const nodeType = node.nodeType;
        const text = this.sourceKeyToText.get(sourceKey) || '';
        const lineStarts = this.sourceKeyToLineStarts.get(sourceKey) || [0];

        let nextContract = currentContract;
        let nextCallable = currentCallable;

        if (typeof node.id === 'number' && node.src)
        {
            const parsedSrc = PARSE_SRC_FIELD(node.src);
            if (parsedSrc)
            {
                const fullRange = this.byteSpanToRange(sourceKey, parsedSrc.start, parsedSrc.length);
                if (fullRange)
                {
                    const isContract = nodeType === 'ContractDefinition';
                    const isFunction = nodeType === 'FunctionDefinition';
                    const isModifier = nodeType === 'ModifierDefinition';
                    const isEvent = nodeType === 'EventDefinition';
                    const isError = nodeType === 'ErrorDefinition';
                    const isStruct = nodeType === 'StructDefinition';
                    const isEnum = nodeType === 'EnumDefinition';
                    const isEnumVal = nodeType === 'EnumValue';
                    const isVar = nodeType === 'VariableDeclaration';
                    const isUserType = nodeType === 'UserDefinedValueTypeDefinition';

                    if (isContract || isFunction || isModifier || isEvent || isError || isStruct || isEnum || isEnumVal || isVar || isUserType)
                    {
                        let declName = node.name || '';
                        if (isFunction && !declName)
                        {
                            declName = node.kind || 'function';
                        }
                        const nameSpan = LOCATE_NAME_SPAN(text, fullRange.startChar, fullRange.endChar, declName);
                        const nameStartPos = OFFSET_TO_LINE_COL(lineStarts, nameSpan.start);
                        const nameEndPos = OFFSET_TO_LINE_COL(lineStarts, nameSpan.end);

                        let kind = 'variable';
                        if (isContract)
                        {
                            kind = node.contractKind || 'contract';
                        }
                        else if (isFunction)
                        {
                            if (node.kind === 'constructor')
                            {
                                kind = 'constructor';
                            }
                            else
                            {
                                kind = node.kind || 'function';
                            }
                        }
                        else if (isModifier)
                        {
                            kind = 'modifier';
                        }
                        else if (isEvent)
                        {
                            kind = 'event';
                        }
                        else if (isError)
                        {
                            kind = 'error';
                        }
                        else if (isStruct)
                        {
                            kind = 'struct';
                        }
                        else if (isEnum)
                        {
                            kind = 'enum';
                        }
                        else if (isEnumVal)
                        {
                            kind = 'enumMember';
                        }
                        else if (isUserType)
                        {
                            kind = 'typeAlias';
                        }
                        else if (isVar)
                        {
                            if (node.stateVariable)
                            {
                                kind = 'stateVariable';
                            }
                            else
                            {
                                kind = 'localVariable';
                            }
                        }

                        let paramTypes = [];
                        if (isFunction || isModifier || isEvent || isError)
                        {
                            paramTypes = EXTRACT_PARAM_TYPES(node.parameters);
                        }
                        let params = [];
                        if (isFunction || isModifier || isEvent || isError)
                        {
                            params = EXTRACT_PARAM_INFO(node.parameters);
                        }
                        let returns = [];
                        if (isFunction)
                        {
                            returns = EXTRACT_PARAM_INFO(node.returnParameters);
                        }

                        let canonicalSig = '';
                        let selector = null;
                        let topic0 = null;
                        let gasEstimate = null;

                        if ((isFunction && node.kind !== 'constructor' && node.kind !== 'receive' && node.kind !== 'fallback') || isError)
                        {
                            canonicalSig = BUILD_CANONICAL_SIGNATURE(declName, paramTypes);
                            if (currentContract)
                            {
                                const fullId = currentContract.sourceKey + ':' + currentContract.name;
                                const methodIds = metaMaps.selectorByContractMethod.get(fullId);
                                if (methodIds && methodIds[canonicalSig])
                                {
                                    selector = '0x' + methodIds[canonicalSig];
                                }
                                const gasMap = metaMaps.gasByContractMethod.get(fullId);
                                if (gasMap && gasMap[canonicalSig] !== undefined)
                                {
                                    gasEstimate = String(gasMap[canonicalSig]);
                                }
                            }
                            if (!selector)
                            {
                                selector = COMPUTE_SELECTOR_HEX(canonicalSig);
                            }
                        }
                        else if (isEvent)
                        {
                            canonicalSig = BUILD_CANONICAL_SIGNATURE(declName, paramTypes);
                            topic0 = COMPUTE_TOPIC0_HEX(canonicalSig);
                        }

                        let docString = '';
                        if (node.documentation && typeof node.documentation === 'object' && node.documentation.text)
                        {
                            docString = String(node.documentation.text);
                        }
                        else if (node.documentation && typeof node.documentation === 'string')
                        {
                            docString = node.documentation;
                        }

                        // Solidity 0.9.0 AST rename: isRuntimeConstant replaces isPure on expressions
                        let isPureFlag = false;
                        if (node.stateMutability === 'pure')
                        {
                            isPureFlag = true;
                        }
                        else if (node.isRuntimeConstant === true || node.isPure === true)
                        {
                            isPureFlag = true;
                        }

                        const decl = {
                            id: node.id,
                            name: declName,
                            kind: kind,
                            sourceKey: sourceKey,
                            parentId: GET_OPTIONAL_PROP(currentContract, 'id', null),
                            parentName: GET_OPTIONAL_PROP(currentContract, 'name', ''),
                            fullRange: fullRange,
                            nameRange: {
                                startChar: nameSpan.start,
                                endChar: nameSpan.end,
                                startLine: nameStartPos.line,
                                startCol: nameStartPos.character,
                                endLine: nameEndPos.line,
                                endCol: nameEndPos.character
                            },
                            visibility: node.visibility || '',
                            stateMutability: node.stateMutability || '',
                            mutability: node.mutability || '',
                            typeString: EXTRACT_AST_TYPE_STRING(node),
                            params: params,
                            returns: returns,
                            canonicalSignature: canonicalSig,
                            selector: selector,
                            topic0: topic0,
                            gasEstimate: gasEstimate,
                            documentation: docString,
                            isVirtual: Boolean(node.virtual),
                            hasOverride: Boolean(node.overrides),
                            isPure: isPureFlag,
                            baseIds: []
                        };

                        if (isContract && Array.isArray(node.baseContracts))
                        {
                            const bases = [];
                            for (let b = 0; b < node.baseContracts.length; b = b + 1)
                            {
                                const bc = node.baseContracts[b];
                                if (bc.baseName && typeof bc.baseName.referencedDeclaration === 'number')
                                {
                                    const baseId = bc.baseName.referencedDeclaration;
                                    bases.push(baseId);
                                    if (!this.derivedContracts.has(baseId))
                                    {
                                        this.derivedContracts.set(baseId, []);
                                    }
                                    this.derivedContracts.get(baseId).push(node.id);
                                }
                            }
                            decl.baseIds = bases;
                            this.baseContracts.set(node.id, bases);
                        }

                        this.addDeclaration(decl);

                        if (isContract)
                        {
                            nextContract = decl;
                        }
                        if (isFunction || isModifier)
                        {
                            nextCallable = decl;
                        }
                    }
                }
            }
        }

        if (typeof node.referencedDeclaration === 'number' && node.src)
        {
            const parsedRefSrc = PARSE_SRC_FIELD(node.src);
            if (parsedRefSrc)
            {
                const refRange = this.byteSpanToRange(sourceKey, parsedRefSrc.start, parsedRefSrc.length);
                if (refRange)
                {
                    let refName = node.name || node.memberName || '';
                    if (!refName)
                    {
                        refName = text.slice(refRange.startChar, refRange.endChar);
                    }
                    const ref = {
                        declId: node.referencedDeclaration,
                        sourceKey: sourceKey,
                        name: refName,
                        range: refRange,
                        isWrite: Boolean(node.lValueRequested),
                        callableId: GET_OPTIONAL_PROP(currentCallable, 'id', null)
                    };
                    this.addReference(ref);
                    if (currentCallable && node.referencedDeclaration !== currentCallable.id)
                    {
                        if (!this.callsOutgoing.has(currentCallable.id))
                        {
                            this.callsOutgoing.set(currentCallable.id, []);
                        }
                        const outList = this.callsOutgoing.get(currentCallable.id);
                        if (!outList.includes(node.referencedDeclaration))
                        {
                            outList.push(node.referencedDeclaration);
                        }
                        if (!this.callsIncoming.has(node.referencedDeclaration))
                        {
                            this.callsIncoming.set(node.referencedDeclaration, []);
                        }
                        const inList = this.callsIncoming.get(node.referencedDeclaration);
                        if (!inList.includes(currentCallable.id))
                        {
                            inList.push(currentCallable.id);
                        }
                    }
                }
            }
        }

        const keys = Object.keys(node);
        for (let i = 0; i < keys.length; i = i + 1)
        {
            const val = node[keys[i]];
            if (Array.isArray(val))
            {
                for (let j = 0; j < val.length; j = j + 1)
                {
                    if (val[j] && typeof val[j] === 'object')
                    {
                        this.walkAstNode(val[j], sourceKey, nextContract, nextCallable, metaMaps);
                    }
                }
            }
            else if (val && typeof val === 'object' && val.nodeType)
            {
                this.walkAstNode(val, sourceKey, nextContract, nextCallable, metaMaps);
            }
        }
    }

    /**
     * Lightweight regex/token fallback indexer used when a file has syntax errors or solc has not yet finished compiling.
     * @param {string} sourceKey
     * @param {string} text
     * @returns {Array<any>}
     */
    parseFallbackSymbols(sourceKey, text)
    {
        const cleaned = STRIP_COMMENTS_KEEP_OFFSETS(text, true);
        const lineStarts = BUILD_LINE_STARTS(text);
        const list = [];
        const patterns = [
            { kind: 'contract', regex: /\b(abstract\s+)?(contract|interface|library)\s+([A-Za-z_$][A-Za-z0-9_$]*)/g, nameGroup: 3, kindGroup: 2 },
            { kind: 'function', regex: /\b(function)\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*\(([^)]*)\)/g, nameGroup: 2, paramsGroup: 3 },
            { kind: 'modifier', regex: /\b(modifier)\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*(?:\(([^)]*)\))?/g, nameGroup: 2, paramsGroup: 3 },
            { kind: 'event', regex: /\b(event)\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*\(([^)]*)\)/g, nameGroup: 2, paramsGroup: 3 },
            { kind: 'error', regex: /\b(error)\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*\(([^)]*)\)/g, nameGroup: 2, paramsGroup: 3 },
            { kind: 'struct', regex: /\b(struct)\s+([A-Za-z_$][A-Za-z0-9_$]*)/g, nameGroup: 2 },
            { kind: 'enum', regex: /\b(enum)\s+([A-Za-z_$][A-Za-z0-9_$]*)/g, nameGroup: 2 }
        ];
        for (let p = 0; p < patterns.length; p = p + 1)
        {
            const def = patterns[p];
            let match = def.regex.exec(cleaned);
            while (match !== null)
            {
                const name = match[def.nameGroup];
                let k = def.kind;
                if (def.kindGroup)
                {
                    k = match[def.kindGroup];
                }
                const fullStart = match.index;
                const fullEnd = fullStart + match[0].length;
                const nameOffset = match[0].indexOf(name);
                const ns = fullStart + Math.max(0, nameOffset);
                const ne = ns + name.length;
                const sPos = OFFSET_TO_LINE_COL(lineStarts, fullStart);
                const ePos = OFFSET_TO_LINE_COL(lineStarts, fullEnd);
                const nsPos = OFFSET_TO_LINE_COL(lineStarts, ns);
                const nePos = OFFSET_TO_LINE_COL(lineStarts, ne);
                const params = [];
                if (def.paramsGroup && match[def.paramsGroup])
                {
                    const rawParams = match[def.paramsGroup].split(',');
                    for (let r = 0; r < rawParams.length; r = r + 1)
                    {
                        const rp = rawParams[r].trim();
                        if (rp)
                        {
                            const parts = rp.split(/\s+/);
                            params.push({ type: parts[0], name: parts[parts.length - 1] });
                        }
                    }
                }
                const paramTypes = [];
                for (let t = 0; t < params.length; t = t + 1)
                {
                    paramTypes.push(params[t].type);
                }
                let canonicalSig = '';
                let selector = null;
                let topic0 = null;
                if (k === 'function' || k === 'error')
                {
                    canonicalSig = BUILD_CANONICAL_SIGNATURE(name, paramTypes);
                    selector = COMPUTE_SELECTOR_HEX(canonicalSig);
                }
                else if (k === 'event')
                {
                    canonicalSig = BUILD_CANONICAL_SIGNATURE(name, paramTypes);
                    topic0 = COMPUTE_TOPIC0_HEX(canonicalSig);
                }
                list.push({
                    id: this.nextFallbackId,
                    name: name,
                    kind: k,
                    sourceKey: sourceKey,
                    parentId: null,
                    parentName: '',
                    fullRange: {
                        startChar: fullStart,
                        endChar: fullEnd,
                        startLine: sPos.line,
                        startCol: sPos.character,
                        endLine: ePos.line,
                        endCol: ePos.character
                    },
                    nameRange: {
                        startChar: ns,
                        endChar: ne,
                        startLine: nsPos.line,
                        startCol: nsPos.character,
                        endLine: nePos.line,
                        endCol: nePos.character
                    },
                    visibility: '',
                    stateMutability: '',
                    mutability: '',
                    typeString: '',
                    params: params,
                    returns: [],
                    canonicalSignature: canonicalSig,
                    selector: selector,
                    topic0: topic0,
                    gasEstimate: null,
                    documentation: '',
                    isVirtual: false,
                    hasOverride: false,
                    isPure: false,
                    baseIds: []
                });
                this.nextFallbackId = this.nextFallbackId - 1;
                match = def.regex.exec(cleaned);
            }
        }
        return list;
    }

    /**
     * Finds declaration or reference matching a 0-based (line, col) position inside sourceKey.
     * @param {string} sourceKey
     * @param {number} line
     * @param {number} col
     * @returns {any | null}
     */
    findDeclarationAt(sourceKey, line, col)
    {
        const decls = this.declarationsByFile.get(sourceKey) || [];
        for (let i = 0; i < decls.length; i = i + 1)
        {
            const r = decls[i].nameRange;
            if (r.startLine === line && col >= r.startCol && col <= r.endCol)
            {
                return decls[i];
            }
        }
        const refs = this.referencesByFile.get(sourceKey) || [];
        for (let i = 0; i < refs.length; i = i + 1)
        {
            const r = refs[i].range;
            if (line >= r.startLine && line <= r.endLine)
            {
                if (line === r.startLine && col < r.startCol)
                {
                    continue;
                }
                if (line === r.endLine && col > r.endCol)
                {
                    continue;
                }
                const target = this.declarationsById.get(refs[i].declId);
                if (target)
                {
                    return target;
                }
            }
        }
        return null;
    }
}

module.exports = {
    AstIndex,
    PARSE_SRC_FIELD
};

},
"src/core/lexer.js": function(module, exports, __require) {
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

},
"src/core/hashUtils.js": function(module, exports, __require) {
// @ts-check
'use strict';

const MASK_64 = (1n << 64n) - 1n;
const KECCAK_ROUND_CONSTANTS = [
    0x0000000000000001n, 0x0000000000008082n, 0x800000000000808an,
    0x8000000080008000n, 0x000000000000808bn, 0x0000000080000001n,
    0x8000000080008081n, 0x8000000000008009n, 0x000000000000008an,
    0x0000000000000088n, 0x0000000080008009n, 0x000000008000000an,
    0x000000008000808bn, 0x800000000000008bn, 0x8000000000008089n,
    0x8000000000008003n, 0x8000000000008002n, 0x8000000000000080n,
    0x000000000000800an, 0x800000008000000an, 0x8000000080008081n,
    0x8000000000008080n, 0x0000000080000001n, 0x8000000080008008n
];
const KECCAK_ROTATIONS = [
    0, 1, 62, 28, 27,
    36, 44, 6, 55, 20,
    3, 10, 43, 25, 39,
    41, 45, 15, 21, 8,
    18, 2, 61, 56, 14
];

/** @param {bigint} value @param {number} shift */
function ROTL64(value, shift)
{
    if (shift === 0)
    {
        return value & MASK_64;
    }
    const n = BigInt(shift);
    return ((value << n) | (value >> (64n - n))) & MASK_64;
}

/** @param {bigint[]} state */
function KECCAK_F1600(state)
{
    const c = new Array(5).fill(0n);
    const d = new Array(5).fill(0n);
    const b = new Array(25).fill(0n);

    for (let round = 0; round < 24; round = round + 1)
    {
        for (let x = 0; x < 5; x = x + 1)
        {
            c[x] = state[x] ^ state[x + 5] ^ state[x + 10] ^ state[x + 15] ^ state[x + 20];
        }
        for (let x = 0; x < 5; x = x + 1)
        {
            d[x] = c[(x + 4) % 5] ^ ROTL64(c[(x + 1) % 5], 1);
        }
        for (let y = 0; y < 5; y = y + 1)
        {
            for (let x = 0; x < 5; x = x + 1)
            {
                state[x + (5 * y)] = (state[x + (5 * y)] ^ d[x]) & MASK_64;
            }
        }
        for (let y = 0; y < 5; y = y + 1)
        {
            for (let x = 0; x < 5; x = x + 1)
            {
                const targetX = y;
                const targetY = (2 * x + (3 * y)) % 5;
                b[targetX + (5 * targetY)] = ROTL64(state[x + (5 * y)], KECCAK_ROTATIONS[x + (5 * y)]);
            }
        }
        for (let y = 0; y < 5; y = y + 1)
        {
            for (let x = 0; x < 5; x = x + 1)
            {
                const current = b[x + (5 * y)];
                const next = b[((x + 1) % 5) + (5 * y)];
                const afterNext = b[((x + 2) % 5) + (5 * y)];
                state[x + (5 * y)] = (current ^ ((~next) & afterNext)) & MASK_64;
            }
        }
        state[0] = (state[0] ^ KECCAK_ROUND_CONSTANTS[round]) & MASK_64;
    }
}

/** @param {Uint8Array} input @returns {string} */
function KECCAK256_BYTES(input)
{
    const rate = 136;
    const paddedLength = Math.ceil((input.length + 1) / rate) * rate;
    const padded = new Uint8Array(paddedLength || rate);
    padded.set(input);
    padded[input.length] ^= 0x01;
    padded[padded.length - 1] ^= 0x80;

    const state = new Array(25).fill(0n);
    for (let offset = 0; offset < padded.length; offset = offset + rate)
    {
        for (let i = 0; i < rate; i = i + 1)
        {
            const lane = Math.floor(i / 8);
            const shift = BigInt((i % 8) * 8);
            state[lane] ^= BigInt(padded[offset + i]) << shift;
        }
        KECCAK_F1600(state);
    }

    const out = new Uint8Array(32);
    for (let i = 0; i < out.length; i = i + 1)
    {
        out[i] = Number((state[Math.floor(i / 8)] >> BigInt((i % 8) * 8)) & 0xffn);
    }
    return BYTES_TO_HEX(out);
}

/**
 * Converts a Uint8Array / ArrayBuffer to lowercase 0x-prefixed hex.
 * @param {Uint8Array | ArrayBuffer} bytes
 * @returns {string}
 */
function BYTES_TO_HEX(bytes)
{
    const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    let out = '0x';
    for (let i = 0; i < arr.length; i = i + 1)
    {
        out = out + arr[i].toString(16).padStart(2, '0');
    }
    return out;
}

/** @param {string} text @returns {string} */
function KECCAK256_TEXT(text)
{
    return KECCAK256_BYTES(new TextEncoder().encode(text));
}

/**
 * Computes SHA-256 hex digest using Web Crypto.
 * @param {Uint8Array} bytes
 * @returns {Promise<string>}
 */
async function COMPUTE_SHA256_HEX(bytes)
{
    if (!globalThis.crypto || !globalThis.crypto.subtle || typeof globalThis.crypto.subtle.digest !== 'function')
    {
        throw new Error('Web Crypto SHA-256 is unavailable in this extension host.');
    }
    const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
    return BYTES_TO_HEX(new Uint8Array(digest));
}

/**
 * Normalizes a Solidity ABI type string to its canonical ABI representation.
 * @param {string} rawType
 * @param {Record<string, string>} [typeAliases]
 * @returns {string}
 */
function NORMALIZE_ABI_TYPE(rawType, typeAliases)
{
    let cleaned = (rawType || '').trim();
    cleaned = cleaned.replace(/\b(memory|calldata|storage|payable|indexed)\b/g, '').trim();
    cleaned = cleaned.replace(/\s+/g, ' ');
    const arraySuffixMatch = cleaned.match(/(\[\d*\])+$/);
    let arraySuffix = '';
    if (arraySuffixMatch)
    {
        arraySuffix = arraySuffixMatch[0];
        cleaned = cleaned.slice(0, cleaned.length - arraySuffix.length).trim();
    }
    const tokens = cleaned.split(' ');
    let base = tokens[0] || cleaned;
    if (base === 'uint') base = 'uint256';
    else if (base === 'int') base = 'int256';
    else if (base === 'byte') base = 'bytes1';
    else if (base === 'ufixed') base = 'ufixed128x18';
    else if (base === 'fixed') base = 'fixed128x18';
    else if (typeAliases && typeAliases[base]) base = typeAliases[base];
    return base + arraySuffix;
}

/**
 * Builds canonical Solidity signature string such as "transfer(address,uint256)".
 * @param {string} name
 * @param {Array<string>} paramTypes
 * @param {Record<string, string>} [typeAliases]
 * @returns {string}
 */
function BUILD_CANONICAL_SIGNATURE(name, paramTypes, typeAliases)
{
    const normalized = [];
    for (let i = 0; i < paramTypes.length; i = i + 1)
    {
        normalized.push(NORMALIZE_ABI_TYPE(paramTypes[i], typeAliases));
    }
    return name + '(' + normalized.join(',') + ')';
}

/** @param {string} canonicalSignature @returns {string | null} */
function COMPUTE_SELECTOR_HEX(canonicalSignature)
{
    if (!canonicalSignature || !canonicalSignature.includes('(')) return null;
    try { return KECCAK256_TEXT(canonicalSignature).slice(0, 10); }
    catch (_err) { return null; }
}

/** @param {string} canonicalSignature @returns {string | null} */
function COMPUTE_TOPIC0_HEX(canonicalSignature)
{
    if (!canonicalSignature || !canonicalSignature.includes('(')) return null;
    try { return KECCAK256_TEXT(canonicalSignature); }
    catch (_err) { return null; }
}

/**
 * Checks whether a 40-hex-char address literal has valid EIP-55 mixed-case checksum.
 * @param {string} literal
 * @returns {{ valid: boolean, hasMixedCase: boolean, checksummed: string | null }}
 */
function CHECK_EIP55_CHECKSUM(literal)
{
    if (!literal || !/^0x[0-9a-fA-F]{40}$/.test(literal))
    {
        return { valid: false, hasMixedCase: false, checksummed: null };
    }
    const body = literal.slice(2);
    const hasLower = /[a-f]/.test(body);
    const hasUpper = /[A-F]/.test(body);
    const hasMixedCase = hasLower && hasUpper;
    const lower = body.toLowerCase();
    const hash = KECCAK256_TEXT(lower).slice(2);
    let checksummedBody = '';
    for (let i = 0; i < lower.length; i = i + 1)
    {
        const ch = lower[i];
        checksummedBody += (/[a-f]/.test(ch) && parseInt(hash[i], 16) >= 8) ? ch.toUpperCase() : ch;
    }
    const checksummed = '0x' + checksummedBody;
    return {
        valid: !hasMixedCase || literal === checksummed,
        hasMixedCase: hasMixedCase,
        checksummed: checksummed
    };
}

/** @param {string} hexStr @returns {string} */
function NORMALIZE_HEX_DIGEST(hexStr)
{
    const lower = (hexStr || '').trim().toLowerCase();
    return lower.startsWith('0x') ? lower : '0x' + lower;
}

module.exports = {
    BYTES_TO_HEX,
    KECCAK256_TEXT,
    KECCAK256_BYTES,
    COMPUTE_SHA256_HEX,
    NORMALIZE_ABI_TYPE,
    BUILD_CANONICAL_SIGNATURE,
    COMPUTE_SELECTOR_HEX,
    COMPUTE_TOPIC0_HEX,
    CHECK_EIP55_CHECKSUM,
    NORMALIZE_HEX_DIGEST
};

},
"src/compiler/importResolver.js": function(module, exports, __require) {
// @ts-check
'use strict';

const vscode = require('vscode');
const {
    DIRNAME_POSIX_PATH,
    RESOLVE_POSIX_PATH,
    JOIN_POSIX_PATH,
    IS_REMOTE_IMPORT,
    CANONICAL_SOURCE_KEY
} = __require("src/core/posixPath.js");
const { PARSE_IMPORTS } = __require("src/core/lexer.js");
const { KECCAK256_TEXT } = __require("src/core/hashUtils.js");

/**
 * Converts github.com blob/raw links and ipfs:// URIs into CORS-fetchable HTTP URLs.
 * @param {string} importPath
 * @param {Array<string>} ipfsGateways
 * @returns {Array<string>}
 */
function EXPAND_REMOTE_URLS(importPath, ipfsGateways)
{
    if (importPath.startsWith('https://') || importPath.startsWith('http://'))
    {
        const ghBlob = importPath.match(/^https:\/\/github\.com\/([^/]+)\/([^/]+)\/blob\/([^/]+)\/(.+)$/);
        if (ghBlob)
        {
            return ['https://raw.githubusercontent.com/' + ghBlob[1] + '/' + ghBlob[2] + '/' + ghBlob[3] + '/' + ghBlob[4]];
        }
        return [importPath];
    }
    if (importPath.startsWith('ipfs://'))
    {
        const cidPath = importPath.slice('ipfs://'.length);
        let gateways = ['https://ipfs.io/ipfs/'];
        if (ipfsGateways && ipfsGateways.length > 0)
        {
            gateways = ipfsGateways;
        }
        const urls = [];
        for (let i = 0; i < gateways.length; i = i + 1)
        {
            let base = gateways[i];
            if (!base.endsWith('/'))
            {
                base = base + '/';
            }
            urls.push(base + cidPath);
        }
        return urls;
    }
    // Open-source npm mirror fallback for @openzeppelin, @uniswap, etc.
    if (importPath.startsWith('@') || (!importPath.startsWith('./') && !importPath.startsWith('../') && !importPath.startsWith('/')))
    {
        return ['https://cdn.jsdelivr.net/npm/' + importPath];
    }
    return [];
}

/**
 * Parses remappings.txt content into sorted prefix mappings (longest prefix first).
 * @param {string} content
 * @returns {Array<{ prefix: string, target: string }>}
 */
function PARSE_REMAPPINGS_TEXT(content)
{
    const list = [];
    const lines = content.split(/\r?\n/);
    for (let i = 0; i < lines.length; i = i + 1)
    {
        const line = lines[i].trim();
        if (!line || line.startsWith('#'))
        {
            continue;
        }
        const eqIdx = line.indexOf('=');
        if (eqIdx === -1)
        {
            continue;
        }
        const prefix = line.slice(0, eqIdx).trim();
        const target = line.slice(eqIdx + 1).trim();
        if (prefix && target)
        {
            list.push({ prefix: prefix, target: target });
        }
    }
    return list;
}

/**
 * Extracts remappings array from foundry.toml if present.
 * @param {string} tomlText
 * @returns {Array<{ prefix: string, target: string }>}
 */
function PARSE_FOUNDRY_REMAPPINGS(tomlText)
{
    const match = tomlText.match(/remappings\s*=\s*\[([\s\S]*?)\]/);
    if (!match)
    {
        return [];
    }
    const items = [];
    const strRegex = /['"]([^'"]+)['"]/g;
    let m = strRegex.exec(match[1]);
    while (m !== null)
    {
        const eqIdx = m[1].indexOf('=');
        if (eqIdx !== -1)
        {
            items.push({
                prefix: m[1].slice(0, eqIdx).trim(),
                target: m[1].slice(eqIdx + 1).trim()
            });
        }
        m = strRegex.exec(match[1]);
    }
    return items;
}

/**
 * Reads a VS Code URI safely as UTF-8 text via vscode.workspace.fs (100% Web compatible).
 * @param {vscode.Uri} uri
 * @returns {Promise<string | null>}
 */
async function READ_URI_TEXT(uri)
{
    try
    {
        const bytes = await vscode.workspace.fs.readFile(uri);
        return new TextDecoder('utf-8').decode(bytes);
    }
    catch (_err)
    {
        return null;
    }
}

/**
 * Writes UTF-8 text to a VS Code URI, creating parent directories first.
 * @param {vscode.Uri} uri
 * @param {string} text
 * @returns {Promise<boolean>}
 */
async function WRITE_URI_TEXT(uri, text)
{
    try
    {
        const parentPath = DIRNAME_POSIX_PATH(uri.path);
        const parentUri = uri.with({ path: parentPath });
        await vscode.workspace.fs.createDirectory(parentUri);
        const bytes = new TextEncoder().encode(text);
        await vscode.workspace.fs.writeFile(uri, bytes);
        return true;
    }
    catch (_err)
    {
        return false;
    }
}

/**
 * Dual-mode Desktop + Web recursive async Solidity import pre-loader.
 * Pre-populates the entire `sources` map before calling synchronous `solc.compile`.
 */
class ImportResolver
{
    /**
     * @param {vscode.ExtensionContext} context
     * @param {vscode.OutputChannel} output
     */
    constructor(context, output)
    {
        this.context = context;
        this.output = output;
        /** @type {Map<string, string>} */
        this.memoryCache = new Map();
        /** @type {Map<string, Promise<string | null>>} */
        this.inflightFetches = new Map();
        /** @type {Map<string, vscode.Uri>} */
        this.keyToUri = new Map();
    }

    /**
     * Clears in-memory and globalStorage import cache.
     */
    async clearCache()
    {
        this.memoryCache.clear();
        this.inflightFetches.clear();
        try
        {
            const cacheDir = vscode.Uri.joinPath(this.context.globalStorageUri, 'imports-cache');
            await vscode.workspace.fs.delete(cacheDir, { recursive: true });
        }
        catch (_err)
        {
            // Cache folder may not exist yet.
        }
    }

    /**
     * Loads remappings from VS Code settings, remappings.txt, and foundry.toml.
     * @param {vscode.WorkspaceFolder | undefined} folder
     * @returns {Promise<Array<{ prefix: string, target: string }>>}
     */
    async loadRemappings(folder)
    {
        const config = vscode.workspace.getConfiguration('openSolidity');
        const configured = config.get('remappings', []);
        const combined = [];
        for (let i = 0; i < configured.length; i = i + 1)
        {
            const parsed = PARSE_REMAPPINGS_TEXT(configured[i]);
            for (let j = 0; j < parsed.length; j = j + 1)
            {
                combined.push(parsed[j]);
            }
        }
        if (folder)
        {
            const remapText = await READ_URI_TEXT(vscode.Uri.joinPath(folder.uri, 'remappings.txt'));
            if (remapText)
            {
                const parsed = PARSE_REMAPPINGS_TEXT(remapText);
                for (let j = 0; j < parsed.length; j = j + 1)
                {
                    combined.push(parsed[j]);
                }
            }
            const foundryText = await READ_URI_TEXT(vscode.Uri.joinPath(folder.uri, 'foundry.toml'));
            if (foundryText)
            {
                const parsed = PARSE_FOUNDRY_REMAPPINGS(foundryText);
                for (let j = 0; j < parsed.length; j = j + 1)
                {
                    combined.push(parsed[j]);
                }
            }
        }
        combined.sort(function (a, b)
        {
            return b.prefix.length - a.prefix.length;
        });
        return combined;
    }

    /**
     * Converts a workspace URI into its canonical solc source key.
     * @param {vscode.Uri} uri
     * @param {vscode.WorkspaceFolder | undefined} folder
     * @returns {string}
     */
    uriToSourceKey(uri, folder)
    {
        if (folder)
        {
            let base = folder.uri.path;
            if (!base.endsWith('/'))
            {
                base = base + '/';
            }
            if (uri.path.startsWith(base))
            {
                return CANONICAL_SOURCE_KEY(uri.path.slice(base.length));
            }
        }
        return CANONICAL_SOURCE_KEY(uri.path);
    }

    /**
     * Fetches a remote URL safely with deduplication, size cap, and persistent caching.
     * @param {string} url
     * @param {number} maxBytes
     * @returns {Promise<string | null>}
     */
    async fetchRemoteWithCache(url, maxBytes)
    {
        if (this.memoryCache.has(url))
        {
            return this.memoryCache.get(url) || null;
        }
        if (this.inflightFetches.has(url))
        {
            return await this.inflightFetches.get(url);
        }
        const cacheKey = KECCAK256_TEXT(url).slice(2) + '.sol';
        const cacheUri = vscode.Uri.joinPath(this.context.globalStorageUri, 'imports-cache', cacheKey);
        const diskText = await READ_URI_TEXT(cacheUri);
        if (diskText !== null)
        {
            this.memoryCache.set(url, diskText);
            this.keyToUri.set(url, cacheUri);
            return diskText;
        }

        const promise = this.performRemoteFetch(url, maxBytes, cacheUri);
        this.inflightFetches.set(url, promise);
        try
        {
            return await promise;
        }
        finally
        {
            this.inflightFetches.delete(url);
        }
    }

    /**
     * @param {string} url
     * @param {number} maxBytes
     * @param {vscode.Uri} cacheUri
     * @returns {Promise<string | null>}
     */
    async performRemoteFetch(url, maxBytes, cacheUri)
    {
        try
        {
            const response = await fetch(url, { method: 'GET', mode: 'cors' });
            if (!response.ok)
            {
                return null;
            }
            const contentLengthHeader = response.headers.get('content-length');
            if (contentLengthHeader && Number(contentLengthHeader) > maxBytes)
            {
                this.output.appendLine('[imports] Blocked oversized remote import: ' + url);
                return null;
            }
            const text = await response.text();
            if (text.length > maxBytes)
            {
                this.output.appendLine('[imports] Blocked oversized remote import body: ' + url);
                return null;
            }
            this.memoryCache.set(url, text);
            this.keyToUri.set(url, cacheUri);
            await WRITE_URI_TEXT(cacheUri, text);
            return text;
        }
        catch (err)
        {
            this.output.appendLine('[imports] Fetch failed for ' + url + ': ' + String(err));
            return null;
        }
    }

    /**
     * Resolves a single import path relative to importing source key.
     * @param {string} importPath
     * @param {string} importerKey
     * @param {vscode.WorkspaceFolder | undefined} folder
     * @param {Array<{ prefix: string, target: string }>} remappings
     * @returns {Promise<{ resolvedKey: string, content: string, uri: vscode.Uri | null } | null>}
     */
    async resolveSingleImport(importPath, importerKey, folder, remappings)
    {
        const config = vscode.workspace.getConfiguration('openSolidity');
        const allowRemote = Boolean(config.get('enableRemoteImports', true)) && vscode.workspace.isTrusted;
        const writeDeps = Boolean(config.get('writeDepsToWorkspace', false));
        const ipfsGateways = config.get('ipfsGateways', ['https://ipfs.io/ipfs/', 'https://dweb.link/ipfs/']);
        const maxBytes = Number(config.get('maxRemoteFileBytes', 1048576));

        // 1. Direct remote URL import
        if (IS_REMOTE_IMPORT(importPath))
        {
            if (!allowRemote)
            {
                return null;
            }
            const urls = EXPAND_REMOTE_URLS(importPath, ipfsGateways);
            for (let i = 0; i < urls.length; i = i + 1)
            {
                const text = await this.fetchRemoteWithCache(urls[i], maxBytes);
                if (text !== null)
                {
                    let uri = this.keyToUri.get(urls[i]) || null;
                    if (folder && writeDeps)
                    {
                        const depsPath = JOIN_POSIX_PATH('.deps', KECCAK256_TEXT(importPath).slice(2, 18) + '.sol');
                        const depsUri = vscode.Uri.joinPath(folder.uri, depsPath);
                        await WRITE_URI_TEXT(depsUri, text);
                        uri = depsUri;
                    }
                    return { resolvedKey: importPath, content: text, uri: uri };
                }
            }
            return null;
        }

        // 2. Relative import from remote file
        if (IS_REMOTE_IMPORT(importerKey) && (importPath.startsWith('./') || importPath.startsWith('../')))
        {
            try
            {
                const resolvedUrl = new URL(importPath, importerKey).toString();
                if (!allowRemote)
                {
                    return null;
                }
                const text = await this.fetchRemoteWithCache(resolvedUrl, maxBytes);
                if (text !== null)
                {
                    return {
                        resolvedKey: resolvedUrl,
                        content: text,
                        uri: this.keyToUri.get(resolvedUrl) || null
                    };
                }
            }
            catch (_err)
            {
                return null;
            }
            return null;
        }

        // 3. Apply explicit / foundry remappings
        const candidates = [];
        for (let i = 0; i < remappings.length; i = i + 1)
        {
            if (importPath.startsWith(remappings[i].prefix))
            {
                candidates.push(remappings[i].target + importPath.slice(remappings[i].prefix.length));
            }
        }

        // 4. Relative resolution inside workspace
        if (importPath.startsWith('./') || importPath.startsWith('../'))
        {
            const baseDir = DIRNAME_POSIX_PATH(importerKey);
            candidates.push(RESOLVE_POSIX_PATH(baseDir, importPath));
        }
        else
        {
            candidates.push(CANONICAL_SOURCE_KEY(importPath));
            candidates.push(JOIN_POSIX_PATH('node_modules', importPath));
            candidates.push(JOIN_POSIX_PATH('lib', importPath));
            candidates.push(JOIN_POSIX_PATH('.deps', 'npm', importPath));
            const slashIdx = importPath.indexOf('/');
            if (slashIdx !== -1 && !importPath.startsWith('@'))
            {
                const pkg = importPath.slice(0, slashIdx);
                const rest = importPath.slice(slashIdx + 1);
                candidates.push(JOIN_POSIX_PATH('lib', pkg, 'src', rest));
                candidates.push(JOIN_POSIX_PATH('lib', pkg, 'contracts', rest));
            }
        }

        // Check local workspace FS & open editors
        for (let i = 0; i < candidates.length; i = i + 1)
        {
            const candKey = CANONICAL_SOURCE_KEY(candidates[i]);
            if (folder)
            {
                const fileUri = vscode.Uri.joinPath(folder.uri, candKey);
                const text = await READ_URI_TEXT(fileUri);
                if (text !== null)
                {
                    this.keyToUri.set(candKey, fileUri);
                    return { resolvedKey: candKey, content: text, uri: fileUri };
                }
            }
            else if (candKey.startsWith('/'))
            {
                const absUri = vscode.Uri.file(candKey);
                const text = await READ_URI_TEXT(absUri);
                if (text !== null)
                {
                    this.keyToUri.set(candKey, absUri);
                    return { resolvedKey: candKey, content: text, uri: absUri };
                }
            }
        }

        // 5. Remote npm / open-source fallback for bare imports (Remix-style @openzeppelin, @uniswap, etc.)
        if (allowRemote && !importPath.startsWith('./') && !importPath.startsWith('../'))
        {
            const urls = EXPAND_REMOTE_URLS(importPath, ipfsGateways);
            for (let i = 0; i < urls.length; i = i + 1)
            {
                const text = await this.fetchRemoteWithCache(urls[i], maxBytes);
                if (text !== null)
                {
                    let uri = this.keyToUri.get(urls[i]) || null;
                    if (folder && writeDeps)
                    {
                        const depsRel = JOIN_POSIX_PATH('.deps', 'npm', importPath);
                        const depsUri = vscode.Uri.joinPath(folder.uri, depsRel);
                        await WRITE_URI_TEXT(depsUri, text);
                        uri = depsUri;
                    }
                    this.keyToUri.set(CANONICAL_SOURCE_KEY(importPath), uri);
                    return { resolvedKey: CANONICAL_SOURCE_KEY(importPath), content: text, uri: uri };
                }
            }
        }

        return null;
    }

    /**
     * Walks the full import graph starting from rootDocument asynchronously.
     * Returns normalized Standard JSON `sources` map plus missing import errors.
     * @param {vscode.TextDocument} rootDocument
     * @returns {Promise<{ rootKey: string, sources: Record<string, { content: string }>, keyToUri: Map<string, vscode.Uri>, missing: Array<{ importer: string, importPath: string }> }>}
     */
    async collectImportGraph(rootDocument)
    {
        const config = vscode.workspace.getConfiguration('openSolidity');
        const maxDepth = Number(config.get('maxImportDepth', 24));
        const folder = vscode.workspace.getWorkspaceFolder(rootDocument.uri);
        const remappings = await this.loadRemappings(folder);

        const rootKey = this.uriToSourceKey(rootDocument.uri, folder);
        /** @type {Record<string, { content: string }>} */
        const sources = {};
        /** @type {Map<string, vscode.Uri>} */
        const localKeyToUri = new Map();
        /** @type {Set<string>} */
        const visited = new Set();
        /** @type {Array<{ importer: string, importPath: string }>} */
        const missing = [];

        const rootContent = rootDocument.getText();
        sources[rootKey] = { content: rootContent };
        localKeyToUri.set(rootKey, rootDocument.uri);
        this.keyToUri.set(rootKey, rootDocument.uri);

        /** @type {Array<{ key: string, content: string, depth: number }>} */
        const queue = [{ key: rootKey, content: rootContent, depth: 0 }];
        visited.add(rootKey);

        while (queue.length > 0)
        {
            const item = queue.shift();
            if (!item || item.depth >= maxDepth)
            {
                continue;
            }
            const imports = PARSE_IMPORTS(item.content);
            for (let i = 0; i < imports.length; i = i + 1)
            {
                const imp = imports[i];
                const resolved = await this.resolveSingleImport(imp.path, item.key, folder, remappings);
                if (!resolved)
                {
                    missing.push({ importer: item.key, importPath: imp.path });
                    continue;
                }
                if (!sources[resolved.resolvedKey])
                {
                    sources[resolved.resolvedKey] = { content: resolved.content };
                }
                // Also register alias under original import string if different (helps solc match import verbatim)
                const cleanImp = CANONICAL_SOURCE_KEY(imp.path);
                if (cleanImp !== resolved.resolvedKey && !imp.path.startsWith('.'))
                {
                    if (!sources[cleanImp])
                    {
                        sources[cleanImp] = { content: resolved.content };
                    }
                }
                if (resolved.uri)
                {
                    localKeyToUri.set(resolved.resolvedKey, resolved.uri);
                    this.keyToUri.set(resolved.resolvedKey, resolved.uri);
                    if (cleanImp !== resolved.resolvedKey && !imp.path.startsWith('.'))
                    {
                        localKeyToUri.set(cleanImp, resolved.uri);
                    }
                }
                if (!visited.has(resolved.resolvedKey))
                {
                    visited.add(resolved.resolvedKey);
                    queue.push({ key: resolved.resolvedKey, content: resolved.content, depth: item.depth + 1 });
                }
            }
        }

        return {
            rootKey: rootKey,
            sources: sources,
            keyToUri: localKeyToUri,
            missing: missing
        };
    }
}

module.exports = {
    ImportResolver,
    EXPAND_REMOTE_URLS,
    PARSE_REMAPPINGS_TEXT,
    PARSE_FOUNDRY_REMAPPINGS
};

},
"src/core/posixPath.js": function(module, exports, __require) {
// @ts-check
'use strict';

/**
 * Normalizes a POSIX-style path (resolves '.' and '..', collapses duplicate slashes).
 * Zero Node 'path' dependency so it runs identically in Desktop Node and Browser Web Workers.
 * @param {string} inputPath
 * @returns {string}
 */
function NORMALIZE_POSIX_PATH(inputPath)
{
    if (!inputPath)
    {
        return '.';
    }
    const clean = inputPath.replace(/\\/g, '/');
    const isAbsolute = clean.startsWith('/');
    const rawParts = clean.split('/');
    const stack = [];
    for (let i = 0; i < rawParts.length; i = i + 1)
    {
        const part = rawParts[i];
        if (!part || part === '.')
        {
            continue;
        }
        if (part === '..')
        {
            if (stack.length > 0 && stack[stack.length - 1] !== '..')
            {
                stack.pop();
            }
            else if (!isAbsolute)
            {
                stack.push('..');
            }
        }
        else
        {
            stack.push(part);
        }
    }
    const joined = stack.join('/');
    if (isAbsolute)
    {
        return '/' + joined;
    }
    if (!joined)
    {
        return '.';
    }
    return joined;
}

/**
 * @param {string} inputPath
 * @returns {string}
 */
function DIRNAME_POSIX_PATH(inputPath)
{
    const clean = (inputPath || '').replace(/\\/g, '/');
    const idx = clean.lastIndexOf('/');
    if (idx === -1)
    {
        return '.';
    }
    if (idx === 0)
    {
        return '/';
    }
    return clean.slice(0, idx);
}

/**
 * @param {string} inputPath
 * @returns {string}
 */
function BASENAME_POSIX_PATH(inputPath)
{
    const clean = (inputPath || '').replace(/\\/g, '/');
    const idx = clean.lastIndexOf('/');
    if (idx === -1)
    {
        return clean;
    }
    return clean.slice(idx + 1);
}

/**
 * @param {...string} segments
 * @returns {string}
 */
function JOIN_POSIX_PATH()
{
    const parts = [];
    for (let i = 0; i < arguments.length; i = i + 1)
    {
        const seg = arguments[i];
        if (seg && seg.length > 0)
        {
            parts.push(seg);
        }
    }
    return NORMALIZE_POSIX_PATH(parts.join('/'));
}

/**
 * Resolves relativePath against baseDir (POSIX semantics).
 * @param {string} baseDir
 * @param {string} relativePath
 * @returns {string}
 */
function RESOLVE_POSIX_PATH(baseDir, relativePath)
{
    if (!relativePath)
    {
        return NORMALIZE_POSIX_PATH(baseDir);
    }
    const cleanRel = relativePath.replace(/\\/g, '/');
    if (cleanRel.startsWith('/'))
    {
        return NORMALIZE_POSIX_PATH(cleanRel);
    }
    return JOIN_POSIX_PATH(baseDir, cleanRel);
}

/**
 * Computes relative POSIX path from fromDir to toFile.
 * @param {string} fromDir
 * @param {string} toFile
 * @returns {string}
 */
function RELATIVE_POSIX_PATH(fromDir, toFile)
{
    const normFrom = NORMALIZE_POSIX_PATH(fromDir).split('/').filter(Boolean);
    const normTo = NORMALIZE_POSIX_PATH(toFile).split('/').filter(Boolean);
    let common = 0;
    const minLen = Math.min(normFrom.length, normTo.length);
    while (common < minLen && normFrom[common] === normTo[common])
    {
        common = common + 1;
    }
    const resultParts = [];
    for (let i = common; i < normFrom.length; i = i + 1)
    {
        resultParts.push('..');
    }
    for (let i = common; i < normTo.length; i = i + 1)
    {
        resultParts.push(normTo[i]);
    }
    if (resultParts.length === 0)
    {
        return '.';
    }
    const joined = resultParts.join('/');
    if (!joined.startsWith('.') && !joined.startsWith('/'))
    {
        return './' + joined;
    }
    return joined;
}

/**
 * Checks whether a path is a remote URL (HTTP/HTTPS/IPFS).
 * @param {string} importPath
 * @returns {boolean}
 */
function IS_REMOTE_IMPORT(importPath)
{
    return (
        importPath.startsWith('https://') ||
        importPath.startsWith('http://') ||
        importPath.startsWith('ipfs://')
    );
}

/**
 * Normalizes a solc source key so './A.sol' and 'A.sol' never duplicate.
 * @param {string} key
 * @returns {string}
 */
function CANONICAL_SOURCE_KEY(key)
{
    if (!key)
    {
        return '';
    }
    if (IS_REMOTE_IMPORT(key))
    {
        return key;
    }
    const normalized = NORMALIZE_POSIX_PATH(key);
    if (normalized.startsWith('./'))
    {
        return normalized.slice(2);
    }
    return normalized;
}

module.exports = {
    NORMALIZE_POSIX_PATH,
    DIRNAME_POSIX_PATH,
    BASENAME_POSIX_PATH,
    JOIN_POSIX_PATH,
    RESOLVE_POSIX_PATH,
    RELATIVE_POSIX_PATH,
    IS_REMOTE_IMPORT,
    CANONICAL_SOURCE_KEY
};

},
"src/compiler/solcRegistry.js": function(module, exports, __require) {
// @ts-check
'use strict';

const vscode = require('vscode');
const { COMPUTE_SHA256_HEX, KECCAK256_BYTES, NORMALIZE_HEX_DIGEST } = __require("src/core/hashUtils.js");
const { PICK_BEST_COMPILER_BUILD } = __require("src/core/semverUtils.js");

/**
 * Fetches, caches, and cryptographically verifies official emscripten-wasm32 soljson builds from binaries.soliditylang.org.
 */
class SolcRegistry
{
    /**
     * @param {vscode.ExtensionContext} context
     * @param {vscode.OutputChannel} output
     */
    constructor(context, output)
    {
        this.context = context;
        this.output = output;
        /** @type {Array<{ version: string, longVersion: string, path: string, sha256: string, keccak256: string }>} */
        this.builds = [];
        /** @type {Map<string, string>} */
        this.sourceCache = new Map();
    }

    /**
     * @returns {string}
     */
    getBaseUrl()
    {
        const config = vscode.workspace.getConfiguration('openSolidity');
        let base = String(config.get('compilerBaseUrl', 'https://binaries.soliditylang.org/emscripten-wasm32'));
        if (base.endsWith('/'))
        {
            base = base.slice(0, -1);
        }
        return base;
    }

    /**
     * Downloads and parses list.json, caching locally in globalStorageUri.
     * @param {boolean} [forceRefresh]
     * @returns {Promise<Array<{ version: string, longVersion: string, path: string, sha256: string, keccak256: string }>>}
     */
    async fetchBuildList(forceRefresh)
    {
        if (!forceRefresh && this.builds.length > 0)
        {
            return this.builds;
        }
        const listCacheUri = vscode.Uri.joinPath(this.context.globalStorageUri, 'solc-cache', 'list.json');
        let listJson = null;

        if (!forceRefresh)
        {
            try
            {
                const bytes = await vscode.workspace.fs.readFile(listCacheUri);
                listJson = JSON.parse(new TextDecoder('utf-8').decode(bytes));
            }
            catch (_err)
            {
                listJson = null;
            }
        }

        if (!listJson)
        {
            const url = this.getBaseUrl() + '/list.json';
            try
            {
                const res = await fetch(url, { method: 'GET', mode: 'cors' });
                if (!res.ok)
                {
                    throw new Error('HTTP ' + String(res.status));
                }
                const text = await res.text();
                listJson = JSON.parse(text);
                await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(this.context.globalStorageUri, 'solc-cache'));
                await vscode.workspace.fs.writeFile(listCacheUri, new TextEncoder().encode(text));
            }
            catch (err)
            {
                this.output.appendLine('[solc-registry] Failed to fetch list.json: ' + String(err));
                return this.builds;
            }
        }

        const parsed = [];
        if (listJson && Array.isArray(listJson.builds))
        {
            for (let i = listJson.builds.length - 1; i >= 0; i = i - 1)
            {
                const b = listJson.builds[i];
                if (!b.path || !b.version)
                {
                    continue;
                }
                // Prefer stable releases in default dropdown (skip nightly unless explicitly pinned)
                if (b.prerelease)
                {
                    continue;
                }
                parsed.push({
                    version: b.version,
                    longVersion: b.longVersion || b.version,
                    path: b.path,
                    sha256: b.sha256 || '',
                    keccak256: b.keccak256 || ''
                });
            }
        }
        this.builds = parsed;
        return this.builds;
    }

    /**
     * Resolves configured compiler version ('auto' or pinned longVersion) against pragmas.
     * @param {Array<string>} pragmas
     * @returns {Promise<{ version: string, longVersion: string, path: string, sha256: string, keccak256: string } | null>}
     */
    async resolveTargetBuild(pragmas)
    {
        const config = vscode.workspace.getConfiguration('openSolidity');
        const configured = String(config.get('compilerVersion', 'auto')).trim();
        const builds = await this.fetchBuildList(false);
        if (builds.length === 0)
        {
            return null;
        }
        if (configured && configured !== 'auto')
        {
            for (let i = 0; i < builds.length; i = i + 1)
            {
                if (builds[i].longVersion === configured || builds[i].version === configured || ('v' + builds[i].longVersion) === configured)
                {
                    return builds[i];
                }
            }
        }
        if (pragmas && pragmas.length > 0)
        {
            const best = PICK_BEST_COMPILER_BUILD(builds, pragmas);
            if (best)
            {
                return best;
            }
        }
        return builds[0];
    }

    /**
     * Downloads, verifies SHA-256 and Keccak-256 hashes, and caches the soljson JS source text.
     * @param {{ version: string, longVersion: string, path: string, sha256: string, keccak256: string }} build
     * @returns {Promise<string>}
     */
    async getCompilerSource(build)
    {
        if (this.sourceCache.has(build.path))
        {
            return this.sourceCache.get(build.path) || '';
        }
        const config = vscode.workspace.getConfiguration('openSolidity');
        const verifyHashes = Boolean(config.get('verifyCompilerHashes', true));
        const cacheUri = vscode.Uri.joinPath(this.context.globalStorageUri, 'solc-cache', build.path);

        let bytes = null;
        try
        {
            bytes = await vscode.workspace.fs.readFile(cacheUri);
        }
        catch (_err)
        {
            bytes = null;
        }

        if (!bytes)
        {
            const url = this.getBaseUrl() + '/' + build.path;
            this.output.appendLine('[solc-registry] Downloading ' + url + ' ...');
            const res = await fetch(url, { method: 'GET', mode: 'cors' });
            if (!res.ok)
            {
                throw new Error('Failed to download soljson (' + String(res.status) + '): ' + url);
            }
            const buf = await res.arrayBuffer();
            bytes = new Uint8Array(buf);
        }

        if (verifyHashes)
        {
            if (build.sha256)
            {
                const actualSha = await COMPUTE_SHA256_HEX(bytes);
                const expectedSha = NORMALIZE_HEX_DIGEST(build.sha256);
                if (actualSha !== expectedSha)
                {
                    throw new Error('SHA-256 mismatch for ' + build.path + '! Expected ' + expectedSha + ', got ' + actualSha);
                }
            }
            if (build.keccak256)
            {
                const actualKeccak = KECCAK256_BYTES(bytes);
                const expectedKeccak = NORMALIZE_HEX_DIGEST(build.keccak256);
                if (actualKeccak !== expectedKeccak)
                {
                    throw new Error('Keccak-256 mismatch for ' + build.path + '! Expected ' + expectedKeccak + ', got ' + actualKeccak);
                }
            }
            this.output.appendLine('[solc-registry] Verified SHA-256 & Keccak-256 for ' + build.path);
        }

        await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(this.context.globalStorageUri, 'solc-cache'));
        await vscode.workspace.fs.writeFile(cacheUri, bytes);

        const text = new TextDecoder('utf-8').decode(bytes);
        this.sourceCache.set(build.path, text);
        return text;
    }

    /**
     * Clears cached compiler binaries and list.json.
     */
    async clearCache()
    {
        this.sourceCache.clear();
        this.builds = [];
        try
        {
            const dir = vscode.Uri.joinPath(this.context.globalStorageUri, 'solc-cache');
            await vscode.workspace.fs.delete(dir, { recursive: true });
        }
        catch (_err)
        {
            // Ignore if absent.
        }
    }
}

module.exports = {
    SolcRegistry
};

},
"src/core/semverUtils.js": function(module, exports, __require) {
// @ts-check
'use strict';

/**
 * Parses a semantic version string like '0.9.0', 'v0.8.39+commit.xyz', or '0.8'.
 * @param {string} raw
 * @returns {{ major: number, minor: number, patch: number, parts: number } | null}
 */
function PARSE_VERSION(raw)
{
    const match = (raw || '').trim().match(/^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?/);
    if (!match)
    {
        return null;
    }
    const major = Number(match[1]);
    let minor = 0;
    let patch = 0;
    let parts = 1;
    if (match[2] !== undefined)
    {
        minor = Number(match[2]);
        parts = 2;
    }
    if (match[3] !== undefined)
    {
        patch = Number(match[3]);
        parts = 3;
    }
    return { major: major, minor: minor, patch: patch, parts: parts };
}

/**
 * Compares two parsed versions. Returns -1, 0, or 1.
 * @param {{ major: number, minor: number, patch: number }} a
 * @param {{ major: number, minor: number, patch: number }} b
 * @returns {number}
 */
function COMPARE_VERSIONS(a, b)
{
    if (a.major !== b.major)
    {
        if (a.major < b.major)
        {
            return -1;
        }
        return 1;
    }
    if (a.minor !== b.minor)
    {
        if (a.minor < b.minor)
        {
            return -1;
        }
        return 1;
    }
    if (a.patch !== b.patch)
    {
        if (a.patch < b.patch)
        {
            return -1;
        }
        return 1;
    }
    return 0;
}

/**
 * Evaluates a single comparator token such as '^0.8.24', '>=0.8.0', '<0.10.0', '=0.9.0', '~0.8.30', '0.9.0'.
 * @param {{ major: number, minor: number, patch: number }} version
 * @param {string} comparator
 * @returns {boolean}
 */
function SATISFIES_COMPARATOR(version, comparator)
{
    const trimmed = comparator.trim();
    if (!trimmed || trimmed === '*')
    {
        return true;
    }
    const match = trimmed.match(/^(\^|~|>=|<=|>|<|=)?\s*(.+)$/);
    if (!match)
    {
        return false;
    }
    const op = match[1] || '=';
    const target = PARSE_VERSION(match[2]);
    if (!target)
    {
        return false;
    }
    const cmp = COMPARE_VERSIONS(version, target);

    if (op === '=')
    {
        if (target.parts === 1)
        {
            return version.major === target.major;
        }
        if (target.parts === 2)
        {
            return version.major === target.major && version.minor === target.minor;
        }
        return cmp === 0;
    }
    if (op === '>')
    {
        return cmp > 0;
    }
    if (op === '>=')
    {
        return cmp >= 0;
    }
    if (op === '<')
    {
        return cmp < 0;
    }
    if (op === '<=')
    {
        return cmp <= 0;
    }
    if (op === '^')
    {
        if (cmp < 0)
        {
            return false;
        }
        if (target.major > 0)
        {
            return version.major === target.major;
        }
        if (target.minor > 0)
        {
            return version.major === 0 && version.minor === target.minor;
        }
        return version.major === 0 && version.minor === 0 && version.patch === target.patch;
    }
    if (op === '~')
    {
        if (cmp < 0)
        {
            return false;
        }
        if (target.parts === 1)
        {
            return version.major === target.major;
        }
        return version.major === target.major && version.minor === target.minor;
    }
    return false;
}

/**
 * Evaluates a Solidity pragma version expression (supports '||', space AND, caret, tilde, comparisons).
 * @param {string} versionStr
 * @param {string} pragmaExpr
 * @returns {boolean}
 */
function MATCHES_PRAGMA(versionStr, pragmaExpr)
{
    const parsed = PARSE_VERSION(versionStr);
    if (!parsed)
    {
        return false;
    }
    if (!pragmaExpr || !pragmaExpr.trim())
    {
        return true;
    }
    const normalized = pragmaExpr
        .replace(/(\^|~|>=|<=|>|<|=)\s+/g, '$1')
        .trim();
    const orGroups = normalized.split('||');
    for (let i = 0; i < orGroups.length; i = i + 1)
    {
        const group = orGroups[i].trim();
        if (!group)
        {
            continue;
        }
        const tokens = group.split(/\s+/);
        let allMatch = true;
        for (let j = 0; j < tokens.length; j = j + 1)
        {
            if (!SATISFIES_COMPARATOR(parsed, tokens[j]))
            {
                allMatch = false;
                break;
            }
        }
        if (allMatch)
        {
            return true;
        }
    }
    return false;
}

/**
 * Picks the highest non-nightly compiler build matching all supplied pragma expressions.
 * @param {Array<{ version: string, longVersion: string, path: string }>} builds
 * @param {Array<string>} pragmas
 * @returns {{ version: string, longVersion: string, path: string } | null}
 */
function PICK_BEST_COMPILER_BUILD(builds, pragmas)
{
    if (!builds || builds.length === 0)
    {
        return null;
    }
    const matching = [];
    for (let i = 0; i < builds.length; i = i + 1)
    {
        const build = builds[i];
        let ok = true;
        for (let j = 0; j < pragmas.length; j = j + 1)
        {
            if (!MATCHES_PRAGMA(build.version, pragmas[j]))
            {
                ok = false;
                break;
            }
        }
        if (ok)
        {
            matching.push(build);
        }
    }
    if (matching.length === 0)
    {
        return null;
    }
    matching.sort(function (a, b)
    {
        const pa = PARSE_VERSION(a.version);
        const pb = PARSE_VERSION(b.version);
        if (!pa || !pb)
        {
            return 0;
        }
        return COMPARE_VERSIONS(pb, pa);
    });
    return matching[0];
}

/**
 * Returns true if version is >= 0.9.0.
 * @param {string} versionStr
 * @returns {boolean}
 */
function IS_SOLIDITY_09_OR_LATER(versionStr)
{
    const parsed = PARSE_VERSION(versionStr);
    if (!parsed)
    {
        return false;
    }
    return COMPARE_VERSIONS(parsed, { major: 0, minor: 9, patch: 0 }) >= 0;
}

module.exports = {
    PARSE_VERSION,
    COMPARE_VERSIONS,
    SATISFIES_COMPARATOR,
    MATCHES_PRAGMA,
    PICK_BEST_COMPILER_BUILD,
    IS_SOLIDITY_09_OR_LATER
};

},
"src/compiler/compilerHost.js": function(module, exports, __require) {
// @ts-check
'use strict';

const vscode = require('vscode');
const { REMOVED_EVM_VERSIONS_09 } = __require("src/core/constants.js");
const { IS_SOLIDITY_09_OR_LATER } = __require("src/core/semverUtils.js");
const { PARSE_PRAGMAS } = __require("src/core/lexer.js");
const { GET_SOLC_WORKER_SOURCE } = __require("src/worker/solcWorkerSource.js");
const { WRAP_SOLC_MODULE } = __require("src/compiler/solcWrapper.js");

/**
 * Dynamically accesses Node worker_threads only when running in Desktop Node host.
 * Invisible to esbuild browser target bundling.
 * @returns {any | null}
 */
function TRY_GET_NODE_WORKER_THREADS()
{
    try
    {
        if (typeof globalThis.process === 'object' && globalThis.process && globalThis.process.versions && globalThis.process.versions.node)
        {
            if (typeof require === 'function')
            {
                return require('node:worker_threads');
            }
        }
    }
    catch (_err)
    {
        return null;
    }
    return null;
}

/**
 * Builds solc Standard JSON input respecting Solidity 0.9.0 breaking changes.
 * @param {Record<string, { content: string }>} sources
 * @param {string} compilerVersion
 * @returns {string}
 */
function BUILD_STANDARD_JSON_INPUT(sources, compilerVersion)
{
    const config = vscode.workspace.getConfiguration('openSolidity');
    const optimizerEnabled = Boolean(config.get('optimizerEnabled', false));
    const optimizerRuns = Number(config.get('optimizerRuns', 200));
    const viaIR = Boolean(config.get('viaIR', false));
    const evmVersion = String(config.get('evmVersion', 'auto'));
    const appendCBOR = Boolean(config.get('appendCBORMetadata', true));
    const bytecodeHash = String(config.get('bytecodeHash', 'ipfs'));

    /** @type {any} */
    const settings = {
        optimizer: {
            enabled: optimizerEnabled,
            runs: optimizerRuns
        },
        metadata: {
            appendCBOR: appendCBOR,
            bytecodeHash: bytecodeHash
        },
        outputSelection: {
            '*': {
                '*': [
                    'abi',
                    'metadata',
                    'devdoc',
                    'userdoc',
                    'storageLayout',
                    'evm.bytecode.object',
                    'evm.bytecode.sourceMap',
                    'evm.deployedBytecode.object',
                    'evm.gasEstimates',
                    'evm.methodIdentifiers'
                ],
                '': ['ast']
            }
        }
    };

    if (viaIR)
    {
        settings.viaIR = true;
    }

    if (evmVersion && evmVersion !== 'auto')
    {
        const is09 = IS_SOLIDITY_09_OR_LATER(compilerVersion);
        if (is09 && REMOVED_EVM_VERSIONS_09.includes(evmVersion))
        {
            settings.evmVersion = 'osaka';
        }
        else
        {
            settings.evmVersion = evmVersion;
        }
    }

    return JSON.stringify({
        language: 'Solidity',
        sources: sources,
        settings: settings
    });
}

/**
 * Dual Desktop (Node worker_threads) + Web (Blob Web Worker) Solidity compiler runner.
 */
class CompilerHost
{
    /**
     * @param {import('./solcRegistry').SolcRegistry} registry
     * @param {import('./importResolver').ImportResolver} importResolver
     * @param {vscode.OutputChannel} output
     */
    constructor(registry, importResolver, output)
    {
        this.registry = registry;
        this.importResolver = importResolver;
        this.output = output;
        this.requestCounter = 1;
        /** @type {any | null} */
        this.nodeWorker = null;
        /** @type {any | null} */
        this.webWorker = null;
        /** @type {string | null} */
        this.webWorkerBlobUrl = null;
        /** @type {Map<number, { resolve: Function, reject: Function }>} */
        this.pending = new Map();
        /** @type {Map<string, any>} */
        this.inHostSolcCache = new Map();
    }

    /**
     * Terminates active workers cleanly.
     */
    dispose()
    {
        if (this.nodeWorker)
        {
            try
            {
                this.nodeWorker.terminate();
            }
            catch (_err)
            {
                // Ignore.
            }
            this.nodeWorker = null;
        }
        if (this.webWorker)
        {
            try
            {
                this.webWorker.terminate();
            }
            catch (_err)
            {
                // Ignore.
            }
            this.webWorker = null;
        }
        if (this.webWorkerBlobUrl && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function')
        {
            URL.revokeObjectURL(this.webWorkerBlobUrl);
            this.webWorkerBlobUrl = null;
        }
    }

    /**
     * Extracts all `pragma solidity` version expressions across the import graph.
     * @param {Record<string, { content: string }>} sources
     * @returns {Array<string>}
     */
    collectSolidityPragmas(sources)
    {
        const pragmas = [];
        const keys = Object.keys(sources);
        for (let i = 0; i < keys.length; i = i + 1)
        {
            const found = PARSE_PRAGMAS(sources[keys[i]].content);
            for (let j = 0; j < found.length; j = j + 1)
            {
                if (found[j].kind === 'solidity')
                {
                    pragmas.push(found[j].value);
                }
            }
        }
        return pragmas;
    }

    /**
     * Compiles using Node worker_threads on VS Code Desktop.
     * @param {string} version
     * @param {string} compilerCode
     * @param {string} inputJson
     * @returns {Promise<string>}
     */
    runInNodeWorker(version, compilerCode, inputJson)
    {
        const wt = TRY_GET_NODE_WORKER_THREADS();
        if (!wt || !wt.Worker)
        {
            return Promise.reject(new Error('worker_threads unavailable'));
        }
        const selfRef = this;
        if (!this.nodeWorker)
        {
            this.nodeWorker = new wt.Worker(GET_SOLC_WORKER_SOURCE(), { eval: true });
            this.nodeWorker.on('message', function (msg)
            {
                const entry = selfRef.pending.get(msg.id);
                if (!entry)
                {
                    return;
                }
                selfRef.pending.delete(msg.id);
                if (msg.error)
                {
                    entry.reject(new Error(msg.error));
                }
                else
                {
                    entry.resolve(msg.output);
                }
            });
            this.nodeWorker.on('error', function (err)
            {
                selfRef.nodeWorker = null;
                selfRef.rejectAllPending(err);
            });
        }
        const id = this.requestCounter;
        this.requestCounter = this.requestCounter + 1;
        return new Promise(function (resolve, reject)
        {
            selfRef.pending.set(id, { resolve: resolve, reject: reject });
            selfRef.nodeWorker.postMessage({
                type: 'compile',
                id: id,
                version: version,
                compilerCode: compilerCode,
                inputJson: inputJson
            });
        });
    }

    /**
     * Compiles using a Blob Web Worker on VS Code for the Web (vscode.dev / github.dev).
     * @param {string} version
     * @param {string} compilerCode
     * @param {string} inputJson
     * @returns {Promise<string>}
     */
    runInWebWorker(version, compilerCode, inputJson)
    {
        if (typeof Worker === 'undefined' || typeof Blob === 'undefined' || typeof URL === 'undefined')
        {
            return Promise.reject(new Error('Web Worker API unavailable'));
        }
        const selfRef = this;
        if (!this.webWorker)
        {
            const blob = new Blob([GET_SOLC_WORKER_SOURCE()], { type: 'text/javascript' });
            this.webWorkerBlobUrl = URL.createObjectURL(blob);
            this.webWorker = new Worker(this.webWorkerBlobUrl);
            this.webWorker.addEventListener('message', function (ev)
            {
                const msg = ev.data;
                const entry = selfRef.pending.get(msg.id);
                if (!entry)
                {
                    return;
                }
                selfRef.pending.delete(msg.id);
                if (msg.error)
                {
                    entry.reject(new Error(msg.error));
                }
                else
                {
                    entry.resolve(msg.output);
                }
            });
            this.webWorker.addEventListener('error', function (err)
            {
                selfRef.webWorker = null;
                selfRef.rejectAllPending(new Error(err.message || 'Web worker error'));
            });
        }
        const id = this.requestCounter;
        this.requestCounter = this.requestCounter + 1;
        return new Promise(function (resolve, reject)
        {
            selfRef.pending.set(id, { resolve: resolve, reject: reject });
            selfRef.webWorker.postMessage({
                type: 'compile',
                id: id,
                version: version,
                compilerCode: compilerCode,
                inputJson: inputJson
            });
        });
    }

    /**
     * Rejects all queued worker promises.
     * @param {Error} err
     */
    rejectAllPending(err)
    {
        this.pending.forEach(function (entry)
        {
            entry.reject(err);
        });
        this.pending.clear();
    }

    /**
     * Fallback in-host execution if Blob Workers are blocked by browser CSP.
     * @param {string} version
     * @param {string} compilerCode
     * @param {string} inputJson
     * @param {Record<string, { content: string }>} sources
     * @returns {string}
     */
    runInHostFallback(version, compilerCode, inputJson, sources)
    {
        let wrapped = this.inHostSolcCache.get(version);
        if (!wrapped)
        {
            const moduleObj = { exports: {} };
            const factory = new Function('module', 'exports', 'globalThis', compilerCode + '\n;return module.exports || globalThis.Module;');
            const loaded = factory(moduleObj, moduleObj.exports, globalThis);
            let rawModule = moduleObj.exports;
            if (loaded && loaded.cwrap)
            {
                rawModule = loaded;
            }
            wrapped = WRAP_SOLC_MODULE(rawModule);
            this.inHostSolcCache.set(version, wrapped);
        }
        return wrapped.compile(inputJson, sources);
    }

    /**
     * Full compilation pipeline for a VS Code Solidity document.
     * @param {vscode.TextDocument} document
     * @returns {Promise<{ output: any, rootKey: string, sources: Record<string, { content: string }>, keyToUri: Map<string, vscode.Uri>, compilerVersion: string, missingImports: Array<{ importer: string, importPath: string }> }>}
     */
    async compileDocument(document)
    {
        const graph = await this.importResolver.collectImportGraph(document);
        const pragmas = this.collectSolidityPragmas(graph.sources);
        const build = await this.registry.resolveTargetBuild(pragmas);

        if (!build)
        {
            return {
                output: {
                    errors: [{
                        severity: 'warning',
                        errorCode: '0000',
                        message: 'Could not reach binaries.soliditylang.org/emscripten-wasm32/list.json. Running offline syntax analysis only.'
                    }]
                },
                rootKey: graph.rootKey,
                sources: graph.sources,
                keyToUri: graph.keyToUri,
                compilerVersion: 'offline',
                missingImports: graph.missing
            };
        }

        const compilerCode = await this.registry.getCompilerSource(build);
        const inputJson = BUILD_STANDARD_JSON_INPUT(graph.sources, build.version);
        let rawOutput = '';

        const nodeWt = TRY_GET_NODE_WORKER_THREADS();
        if (nodeWt)
        {
            rawOutput = await this.runInNodeWorker(build.longVersion, compilerCode, inputJson);
        }
        else
        {
            try
            {
                rawOutput = await this.runInWebWorker(build.longVersion, compilerCode, inputJson);
            }
            catch (workerErr)
            {
                this.output.appendLine('[compiler-host] Web Worker fallback triggered: ' + String(workerErr));
                rawOutput = this.runInHostFallback(build.longVersion, compilerCode, inputJson, graph.sources);
            }
        }

        let parsed = {};
        try
        {
            parsed = JSON.parse(rawOutput);
        }
        catch (parseErr)
        {
            parsed = {
                errors: [{
                    severity: 'error',
                    message: 'Failed to parse solc JSON output: ' + String(parseErr)
                }]
            };
        }

        return {
            output: parsed,
            rootKey: graph.rootKey,
            sources: graph.sources,
            keyToUri: graph.keyToUri,
            compilerVersion: build.longVersion,
            missingImports: graph.missing
        };
    }
}

module.exports = {
    CompilerHost,
    BUILD_STANDARD_JSON_INPUT
};

},
"src/core/constants.js": function(module, exports, __require) {
// @ts-check
'use strict';

const SOLIDITY_KEYWORDS = [
    'abstract', 'anonymous', 'as', 'assembly', 'at', 'break', 'calldata',
    'catch', 'constant', 'constructor', 'continue', 'contract', 'delete',
    'do', 'else', 'emit', 'enum', 'error', 'event', 'external', 'fallback',
    'false', 'for', 'from', 'function', 'global', 'if', 'immutable', 'import',
    'indexed', 'interface', 'internal', 'is', 'layout', 'library', 'mapping',
    'memory', 'modifier', 'new', 'override', 'payable', 'pragma', 'private',
    'public', 'pure', 'receive', 'return', 'returns', 'revert', 'storage',
    'struct', 'transient', 'true', 'try', 'type', 'unchecked', 'using',
    'view', 'virtual', 'while'
];

const SOLIDITY_TYPES = [
    'address', 'bool', 'string', 'bytes', 'uint', 'int',
    'uint8', 'uint16', 'uint24', 'uint32', 'uint40', 'uint48', 'uint56', 'uint64',
    'uint72', 'uint80', 'uint88', 'uint96', 'uint104', 'uint112', 'uint120', 'uint128',
    'uint136', 'uint144', 'uint152', 'uint160', 'uint168', 'uint176', 'uint184', 'uint192',
    'uint200', 'uint208', 'uint216', 'uint224', 'uint232', 'uint240', 'uint248', 'uint256',
    'int8', 'int16', 'int24', 'int32', 'int40', 'int48', 'int56', 'int64',
    'int72', 'int80', 'int88', 'int96', 'int104', 'int112', 'int120', 'int128',
    'int136', 'int144', 'int152', 'int160', 'int168', 'int176', 'int184', 'int192',
    'int200', 'int208', 'int216', 'int224', 'int232', 'int240', 'int248', 'int256',
    'bytes1', 'bytes2', 'bytes3', 'bytes4', 'bytes5', 'bytes6', 'bytes7', 'bytes8',
    'bytes9', 'bytes10', 'bytes11', 'bytes12', 'bytes13', 'bytes14', 'bytes15', 'bytes16',
    'bytes17', 'bytes18', 'bytes19', 'bytes20', 'bytes21', 'bytes22', 'bytes23', 'bytes24',
    'bytes25', 'bytes26', 'bytes27', 'bytes28', 'bytes29', 'bytes30', 'bytes31', 'bytes32'
];

const SOLIDITY_UNITS = [
    { name: 'wei', detail: '1 wei (base Ether unit)' },
    { name: 'gwei', detail: '1e9 wei' },
    { name: 'ether', detail: '1e18 wei' },
    { name: 'seconds', detail: '1 second' },
    { name: 'minutes', detail: '60 seconds' },
    { name: 'hours', detail: '3600 seconds' },
    { name: 'days', detail: '86400 seconds' },
    { name: 'weeks', detail: '604800 seconds' }
];

const GLOBAL_MEMBERS = {
    msg: [
        { name: 'sender', type: 'address', doc: 'Sender of the message (current call).' },
        { name: 'value', type: 'uint256', doc: 'Number of wei sent with the message.' },
        { name: 'data', type: 'bytes calldata', doc: 'Complete calldata.' },
        { name: 'sig', type: 'bytes4', doc: 'First four bytes of the calldata (function selector).' }
    ],
    block: [
        { name: 'basefee', type: 'uint256', doc: 'Current block base fee (EIP-3198 / EIP-1559).' },
        { name: 'blobbasefee', type: 'uint256', doc: 'Current block blob base fee (EIP-7516).' },
        { name: 'chainid', type: 'uint256', doc: 'Current chain ID.' },
        { name: 'coinbase', type: 'address payable', doc: 'Current block miner/validator address.' },
        { name: 'gaslimit', type: 'uint256', doc: 'Current block gas limit.' },
        { name: 'number', type: 'uint256', doc: 'Current block number.' },
        { name: 'prevrandao', type: 'uint256', doc: 'Random number provided by the beacon chain (EIP-4399).' },
        { name: 'timestamp', type: 'uint256', doc: 'Current block timestamp as seconds since Unix epoch.' }
    ],
    tx: [
        { name: 'gasprice', type: 'uint256', doc: 'Gas price of the transaction.' },
        { name: 'origin', type: 'address', doc: 'Original external sender of the transaction.' }
    ],
    abi: [
        { name: 'encode', type: 'abi.encode(...) returns (bytes memory)', doc: 'ABI-encodes the given arguments.', params: ['...args'] },
        { name: 'encodePacked', type: 'abi.encodePacked(...) returns (bytes memory)', doc: 'Tightly packed non-standard encoding of arguments.', params: ['...args'] },
        { name: 'encodeWithSelector', type: 'abi.encodeWithSelector(bytes4 selector, ...) returns (bytes memory)', doc: 'ABI-encodes arguments prepended with a 4-byte selector.', params: ['bytes4 selector', '...args'] },
        { name: 'encodeWithSignature', type: 'abi.encodeWithSignature(string memory sig, ...) returns (bytes memory)', doc: 'Equivalent to encodeWithSelector(bytes4(keccak256(bytes(sig))), ...).', params: ['string memory signature', '...args'] },
        { name: 'encodeCall', type: 'abi.encodeCall(functionPointer, (args...)) returns (bytes memory)', doc: 'Type-checked ABI encoding for a function call.', params: ['functionPointer', 'tuple args'] },
        { name: 'decode', type: 'abi.decode(bytes memory encodedData, (...types)) returns (...)', doc: 'ABI-decodes the given data using the provided types.', params: ['bytes memory encodedData', 'tuple types'] }
    ]
};

const BUILTIN_FUNCTIONS = {
    require: {
        sig: 'require(bool condition, string memory message | CustomError(...))',
        doc: 'Reverts state changes if condition is false. Supports custom errors since Solidity 0.8.26 (and 0.9.0).',
        params: ['bool condition', 'string memory message | error']
    },
    assert: {
        sig: 'assert(bool condition)',
        doc: 'Panics (Panic(0x01)) if condition evaluates to false. Reserve for internal invariants.',
        params: ['bool condition']
    },
    revert: {
        sig: 'revert(string memory reason) | revert CustomError(...)',
        doc: 'Aborts execution and reverts state changes.',
        params: ['string memory reason']
    },
    keccak256: {
        sig: 'keccak256(bytes memory) returns (bytes32)',
        doc: 'Computes the original Ethereum Keccak-256 hash (padding 0x01, NOT NIST SHA3-256).',
        params: ['bytes memory data']
    },
    sha256: {
        sig: 'sha256(bytes memory) returns (bytes32)',
        doc: 'Computes the SHA-256 hash via EVM precompile 0x02.',
        params: ['bytes memory data']
    },
    ripemd160: {
        sig: 'ripemd160(bytes memory) returns (bytes20)',
        doc: 'Computes the RIPEMD-160 hash via EVM precompile 0x03.',
        params: ['bytes memory data']
    },
    ecrecover: {
        sig: 'ecrecover(bytes32 hash, uint8 v, bytes32 r, bytes32 s) returns (address)',
        doc: 'Recovers the signer address from an elliptic curve signature (returns address(0) on error).',
        params: ['bytes32 hash', 'uint8 v', 'bytes32 r', 'bytes32 s']
    },
    addmod: {
        sig: 'addmod(uint256 x, uint256 y, uint256 k) returns (uint256)',
        doc: 'Computes (x + y) % k with arbitrary precision addition.',
        params: ['uint256 x', 'uint256 y', 'uint256 k']
    },
    mulmod: {
        sig: 'mulmod(uint256 x, uint256 y, uint256 k) returns (uint256)',
        doc: 'Computes (x * y) % k with arbitrary precision multiplication.',
        params: ['uint256 x', 'uint256 y', 'uint256 k']
    },
    gasleft: {
        sig: 'gasleft() returns (uint256)',
        doc: 'Returns the remaining gas.',
        params: []
    },
    blockhash: {
        sig: 'blockhash(uint256 blockNumber) returns (bytes32)',
        doc: 'Hash of the given block (only works for the 256 most recent blocks).',
        params: ['uint256 blockNumber']
    },
    blobhash: {
        sig: 'blobhash(uint256 index) returns (bytes32)',
        doc: 'Versioned hash of the index-th blob associated with the current transaction (EIP-4844).',
        params: ['uint256 index']
    }
};

const NATSPEC_TAGS = [
    { tag: '@title', doc: 'A title describing the contract or interface.' },
    { tag: '@author', doc: 'The author name.' },
    { tag: '@notice', doc: 'User-facing explanation of what the function/event/state variable does.' },
    { tag: '@dev', doc: 'Developer-focused implementation details.' },
    { tag: '@param', doc: 'Documents a single parameter (name followed by description).' },
    { tag: '@return', doc: 'Documents a return value.' },
    { tag: '@inheritdoc', doc: 'Copies all missing tags from the base contract function.' },
    { tag: '@custom:security-contact', doc: 'Custom NatSpec tag for security contact.' }
];

const ERROR_CODE_DOCS = {
    '1878': 'SPDX license identifier missing. Add `// SPDX-License-Identifier: MIT` (or UNLICENSED) at the top of the file.',
    '3420': 'Source file does not specify a compiler version pragma. Add `pragma solidity ^0.9.0;` (or matching range).',
    '4937': 'No visibility specified for function (deprecated in older versions, required since 0.5.0). Add `public`, `external`, `internal`, or `private`.',
    '2018': 'Function state mutability can be restricted to `view` or `pure`.',
    '6651': 'Data location must be specified (`memory`, `calldata`, or `storage`) for reference type parameters/variables.',
    '4334': 'Trying to override non-virtual function. Add `virtual` to the base contract function.',
    '9456': 'Overriding function is missing `override` specifier.',
    '4327': 'Contract must be marked as `abstract` because it contains unimplemented functions.',
    '3656': 'Contract should be marked as `abstract` (missing implementations of inherited functions).',
    '2072': 'Unused local variable. Remove it or comment it out.',
    '5667': 'Unused function parameter. Remove or comment out the parameter name.',
    '2519': 'Declaration shadows an existing declaration in an outer scope.',
    '5753': 'Internal function pointer comparison (`==` / `!=`) is removed in Solidity 0.9.0.',
    '7576': 'Undeclared identifier. Check spelling, scope, or missing import.',
    '6275': 'Source file not found during import resolution. Verify path, remappings, or remote import settings.',
    '9553': 'Invalid type for argument in function call. Check parameter types and implicit conversions.',
    '5333': 'Source file requires a different compiler version. Switch compiler version or update the pragma (e.g. `^0.9.0` or `>=0.8.24 <0.10.0`).',
    '2443': 'Virtual modifiers are removed in Solidity 0.9.0. Remove `virtual` / `override` and delegate to a virtual internal helper function.',
    '7920': 'Identifier not found or not unique.'
};

const REMOVED_EVM_VERSIONS_09 = ['homestead', 'tangerineWhistle', 'spuriousDragon', 'byzantium'];

const POPULAR_IMPORTS = [
    '@openzeppelin/contracts/token/ERC20/ERC20.sol',
    '@openzeppelin/contracts/token/ERC20/IERC20.sol',
    '@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol',
    '@openzeppelin/contracts/token/ERC721/ERC721.sol',
    '@openzeppelin/contracts/token/ERC721/IERC721.sol',
    '@openzeppelin/contracts/token/ERC1155/ERC1155.sol',
    '@openzeppelin/contracts/access/Ownable.sol',
    '@openzeppelin/contracts/access/AccessControl.sol',
    '@openzeppelin/contracts/utils/ReentrancyGuard.sol',
    '@openzeppelin/contracts/utils/Pausable.sol',
    '@openzeppelin/contracts/utils/cryptography/ECDSA.sol',
    '@openzeppelin/contracts/utils/cryptography/EIP712.sol',
    '@uniswap/v3-core/contracts/interfaces/IUniswapV3Pool.sol',
    '@uniswap/v3-core/contracts/interfaces/IUniswapV3Factory.sol',
    'forge-std/Test.sol',
    'forge-std/Script.sol',
    'forge-std/console.sol'
];

const YUL_OPCODE_DOCS = {
    sload: 'sload(p) -> storage[p] (persistent storage read)',
    sstore: 'sstore(p, v) -> storage[p] := v (persistent storage write)',
    tload: 'tload(p) -> transient[p] (EIP-1153 transient storage read)',
    tstore: 'tstore(p, v) -> transient[p] := v (EIP-1153 transient storage write)',
    mload: 'mload(p) -> mem[p..(p+32))',
    mstore: 'mstore(p, v) -> mem[p..(p+32)) := v',
    mstore8: 'mstore8(p, v) -> mem[p] := v & 0xff',
    mcopy: 'mcopy(t, f, s) -> copy s bytes from mem[f] to mem[t] (EIP-5656)',
    keccak256: 'keccak256(p, n) -> keccak256(mem[p..(p+n)))',
    call: 'call(g, a, v, in, insize, out, outsize) -> success',
    staticcall: 'staticcall(g, a, in, insize, out, outsize) -> success',
    delegatecall: 'delegatecall(g, a, in, insize, out, outsize) -> success',
    revert: 'revert(p, s) -> halt and revert with mem[p..(p+s))',
    return: 'return(p, s) -> halt and return mem[p..(p+s))',
    caller: 'caller() -> msg.sender',
    callvalue: 'callvalue() -> msg.value',
    calldataload: 'calldataload(p) -> 32 bytes from calldata at p',
    calldatasize: 'calldatasize() -> calldata byte length',
    blobhash: 'blobhash(i) -> versioned blob hash at index i (EIP-4844)',
    blobbasefee: 'blobbasefee() -> current blob base fee (EIP-7516)'
};

const SPDX_LICENSES = [
    'MIT',
    'UNLICENSED',
    'GPL-3.0',
    'GPL-3.0-or-later',
    'Apache-2.0',
    'BSD-3-Clause',
    'MPL-2.0',
    'LGPL-3.0-only'
];

module.exports = {
    SOLIDITY_KEYWORDS,
    SOLIDITY_TYPES,
    SOLIDITY_UNITS,
    GLOBAL_MEMBERS,
    BUILTIN_FUNCTIONS,
    NATSPEC_TAGS,
    ERROR_CODE_DOCS,
    REMOVED_EVM_VERSIONS_09,
    POPULAR_IMPORTS,
    YUL_OPCODE_DOCS,
    SPDX_LICENSES
};

},
"src/worker/solcWorkerSource.js": function(module, exports, __require) {
// @ts-check
'use strict';

/**
 * Returns self-contained worker JavaScript usable inside BOTH:
 * - Browser Blob Web Workers (`new Worker(blobUrl)`) on vscode.dev
 * - Node.js `worker_threads` (`new Worker(code, { eval: true })`) on VS Code Desktop
 * Zero external imports or relative requires.
 * @returns {string}
 */
function GET_SOLC_WORKER_SOURCE()
{
    return [
        "'use strict';",
        "let ACTIVE_VERSION = '';",
        "let ACTIVE_MODULE = null;",
        "let ACTIVE_COMPILE = null;",
        "function SETUP_WRAPPER(soljson)",
        "{",
        "    if (!soljson || typeof soljson.cwrap !== 'function') { return null; }",
        "    let compileFn = null;",
        "    if (soljson._solidity_compile)",
        "    {",
        "        compileFn = soljson.cwrap('solidity_compile', 'string', ['string', 'number', 'number']);",
        "    }",
        "    else if (soljson._compileStandard)",
        "    {",
        "        compileFn = soljson.cwrap('compileStandard', 'string', ['string', 'number']);",
        "    }",
        "    if (!compileFn) { return null; }",
        "    let resetFn = null;",
        "    if (soljson._solidity_reset) { resetFn = soljson.cwrap('solidity_reset', null, []); }",
        "    return function (inputJson)",
        "    {",
        "        try { return compileFn(inputJson, 0, 0); }",
        "        finally { if (resetFn) { try { resetFn(); } catch (_e) {} } }",
        "    };",
        "}",
        "async function LOAD_COMPILER(version, code)",
        "{",
        "    if (ACTIVE_VERSION === version && ACTIVE_COMPILE) { return; }",
        "    let loaded = null;",
        "    if (typeof self !== 'undefined' && typeof self.importScripts === 'function' && typeof Blob !== 'undefined' && typeof URL !== 'undefined')",
        "    {",
        "        globalThis.Module = {};",
        "        const compilerBlob = new Blob([code], { type: 'text/javascript' });",
        "        const compilerUrl = URL.createObjectURL(compilerBlob);",
        "        try { self.importScripts(compilerUrl); }",
        "        finally { URL.revokeObjectURL(compilerUrl); }",
        "        loaded = globalThis.Module;",
        "    }",
        "    else",
        "    {",
        "        const moduleObj = { exports: {} };",
        "        const factory = new Function('module', 'exports', 'globalThis', code + '\\n;if (typeof Module !== \"undefined\") { return Module; } return module.exports;');",
        "        loaded = factory(moduleObj, moduleObj.exports, globalThis);",
        "        if (loaded && typeof loaded.then === 'function') { loaded = await loaded; }",
        "        if ((!loaded || typeof loaded.cwrap !== 'function') && moduleObj.exports && typeof moduleObj.exports.cwrap === 'function')",
        "        {",
        "            loaded = moduleObj.exports;",
        "        }",
        "    }",
        "    if (loaded && loaded.ready && typeof loaded.ready.then === 'function') { loaded = await loaded.ready; }",
        "    ACTIVE_MODULE = loaded && typeof loaded.cwrap === 'function' ? loaded : globalThis.Module;",
        "    ACTIVE_COMPILE = SETUP_WRAPPER(ACTIVE_MODULE);",
        "    ACTIVE_VERSION = version;",
        "}",
        "async function HANDLE_MESSAGE(msg, postFn)",
        "{",
        "    try",
        "    {",
        "        if (!msg || msg.type !== 'compile') { return; }",
        "        await LOAD_COMPILER(msg.version, msg.compilerCode);",
        "        if (!ACTIVE_COMPILE)",
        "        {",
        "            postFn({ id: msg.id, error: 'Failed to initialize soljson cwrap interface.' });",
        "            return;",
        "        }",
        "        const rawOutput = ACTIVE_COMPILE(msg.inputJson);",
        "        postFn({ id: msg.id, output: rawOutput });",
        "    }",
        "    catch (err)",
        "    {",
        "        let errId = 0;",
        "        if (msg && msg.id) { errId = msg.id; }",
        "        let errText = String(err);",
        "        if (err && err.stack) { errText = String(err.stack); }",
        "        postFn({ id: errId, error: errText });",
        "    }",
        "}",
        "if (typeof self !== 'undefined' && typeof self.postMessage === 'function')",
        "{",
        "    self.addEventListener('message', function (ev) { HANDLE_MESSAGE(ev.data, function (r) { self.postMessage(r); }); });",
        "}",
        "else if (typeof require === 'function')",
        "{",
        "    const wt = require('node:worker_threads');",
        "    if (wt && wt.parentPort)",
        "    {",
        "        wt.parentPort.on('message', function (d) { HANDLE_MESSAGE(d, function (r) { wt.parentPort.postMessage(r); }); });",
        "    }",
        "}"
    ].join('\n');
}

module.exports = {
    GET_SOLC_WORKER_SOURCE
};

},
"src/compiler/solcWrapper.js": function(module, exports, __require) {
// @ts-check
'use strict';

/**
 * Allocates a null-terminated UTF-8 string inside Emscripten heap memory.
 * @param {any} soljson
 * @param {string} str
 * @returns {number}
 */
function ALLOC_EMSCRIPTEN_STRING(soljson, str)
{
    const encoder = new TextEncoder();
    const bytes = encoder.encode(str);
    const ptr = soljson._solidity_alloc(bytes.length + 1);
    soljson.HEAPU8.set(bytes, ptr);
    soljson.HEAPU8[ptr + bytes.length] = 0;
    return ptr;
}

/**
 * Pure-JS Emscripten soljson Module wrapper compatible with solc 0.4.x through 0.9.x.
 * Safely passes UTF-8 Standard JSON input and sync import callback (backed by preloaded sources map).
 * @param {any} soljson
 * @returns {{ version: function(): string, compile: function(string, Record<string, { content: string }>): string }}
 */
function WRAP_SOLC_MODULE(soljson)
{
    let getVersion = null;
    if (typeof soljson.cwrap === 'function')
    {
        if (soljson._solidity_version)
        {
            getVersion = soljson.cwrap('solidity_version', 'string', []);
        }
        else if (soljson._version)
        {
            getVersion = soljson.cwrap('version', 'string', []);
        }
    }

    let compileRaw = null;
    if (typeof soljson.cwrap === 'function')
    {
        if (soljson._solidity_compile)
        {
            compileRaw = soljson.cwrap('solidity_compile', 'string', ['string', 'number', 'number']);
        }
        else if (soljson._compileStandard)
        {
            compileRaw = soljson.cwrap('compileStandard', 'string', ['string', 'number']);
        }
    }

    const versionFn = function ()
    {
        if (getVersion)
        {
            return String(getVersion());
        }
        return 'unknown';
    };

    const compileFn = function (standardJsonString, fallbackSources)
    {
        if (!compileRaw)
        {
            return JSON.stringify({
                errors: [{
                    severity: 'error',
                    formattedMessage: 'Loaded soljson binary does not expose solidity_compile or compileStandard.',
                    message: 'Unsupported soljson binary interface.'
                }]
            });
        }

        let callbackPtr = 0;
        let resetFn = null;
        if (soljson._solidity_reset)
        {
            resetFn = soljson.cwrap('solidity_reset', null, []);
        }

        try
        {
            if (typeof soljson.addFunction === 'function' && soljson._solidity_alloc)
            {
                try
                {
                    callbackPtr = soljson.addFunction(function (contextPtr, kindPtr, dataPtr, contentsOutPtr, errorOutPtr)
                    {
                        const kind = soljson.UTF8ToString(kindPtr);
                        const path = soljson.UTF8ToString(dataPtr);
                        if (kind === 'source' && fallbackSources && fallbackSources[path])
                        {
                            const strPtr = ALLOC_EMSCRIPTEN_STRING(soljson, fallbackSources[path].content);
                            soljson.setValue(contentsOutPtr, strPtr, '*');
                            soljson.setValue(errorOutPtr, 0, '*');
                            return;
                        }
                        const errPtr = ALLOC_EMSCRIPTEN_STRING(soljson, 'File not found in preloaded sources: ' + path);
                        soljson.setValue(contentsOutPtr, 0, '*');
                        soljson.setValue(errorOutPtr, errPtr, '*');
                        void contextPtr;
                    }, 'viiiii');
                }
                catch (_ignoreCb)
                {
                    callbackPtr = 0;
                }
            }
            return compileRaw(standardJsonString, callbackPtr, 0);
        }
        finally
        {
            if (callbackPtr && typeof soljson.removeFunction === 'function')
            {
                try
                {
                    soljson.removeFunction(callbackPtr);
                }
                catch (_ignoreRm)
                {
                    // Ignore cleanup errors on older Emscripten builds.
                }
            }
            if (resetFn)
            {
                try
                {
                    resetFn();
                }
                catch (_ignoreReset)
                {
                    // Ignore reset error.
                }
            }
        }
    };

    return {
        version: versionFn,
        compile: compileFn
    };
}

module.exports = {
    WRAP_SOLC_MODULE
};

},
"src/compiler/flattener.js": function(module, exports, __require) {
// @ts-check
'use strict';

const { PARSE_IMPORTS, PARSE_PRAGMAS, FIND_SPDX_HEADER, STRIP_COMMENTS_KEEP_OFFSETS } = __require("src/core/lexer.js");
const { DIRNAME_POSIX_PATH, RESOLVE_POSIX_PATH, CANONICAL_SOURCE_KEY } = __require("src/core/posixPath.js");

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

},
"src/providers/diagnosticsProvider.js": function(module, exports, __require) {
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
} = __require("src/core/lexer.js");
const { CHECK_EIP55_CHECKSUM } = __require("src/core/hashUtils.js");
const { ERROR_CODE_DOCS } = __require("src/core/constants.js");
const { IS_SOLIDITY_09_OR_LATER } = __require("src/core/semverUtils.js");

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

},
"src/providers/completionProvider.js": function(module, exports, __require) {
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
} = __require("src/core/constants.js");
const { RELATIVE_POSIX_PATH, DIRNAME_POSIX_PATH } = __require("src/core/posixPath.js");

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

},
"src/providers/hoverProvider.js": function(module, exports, __require) {
// @ts-check
'use strict';

const vscode = require('vscode');
const { BUILTIN_FUNCTIONS, GLOBAL_MEMBERS, ERROR_CODE_DOCS, YUL_OPCODE_DOCS } = __require("src/core/constants.js");
const { CHECK_EIP55_CHECKSUM } = __require("src/core/hashUtils.js");
const { CANONICAL_SOURCE_KEY } = __require("src/core/posixPath.js");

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

},
"src/providers/navigationProviders.js": function(module, exports, __require) {
// @ts-check
'use strict';

const vscode = require('vscode');
const { PARSE_IMPORTS, BUILD_LINE_STARTS, OFFSET_TO_LINE_COL } = __require("src/core/lexer.js");
const { CANONICAL_SOURCE_KEY } = __require("src/core/posixPath.js");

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

},
"src/providers/hierarchyProviders.js": function(module, exports, __require) {
// @ts-check
'use strict';

const vscode = require('vscode');
const { CANONICAL_SOURCE_KEY } = __require("src/core/posixPath.js");
const { AST_RANGE_TO_VSCODE, KEY_TO_URI } = __require("src/providers/navigationProviders.js");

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

},
"src/providers/symbolProviders.js": function(module, exports, __require) {
// @ts-check
'use strict';

const vscode = require('vscode');
const { CANONICAL_SOURCE_KEY } = __require("src/core/posixPath.js");
const { AST_RANGE_TO_VSCODE, KEY_TO_URI } = __require("src/providers/navigationProviders.js");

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

},
"src/providers/codeActionProvider.js": function(module, exports, __require) {
// @ts-check
'use strict';

const vscode = require('vscode');
const { SPDX_LICENSES } = __require("src/core/constants.js");
const { CHECK_EIP55_CHECKSUM } = __require("src/core/hashUtils.js");

/**
 * Provides all classic Remix IDE Quick Fixes plus Solidity 0.9.0 migration actions:
 * - Missing SPDX license (1878)
 * - Missing pragma solidity (3420)
 * - Missing visibility (4937)
 * - State mutability restriction: view / pure (2018)
 * - Data location: memory / calldata / storage (6651)
 * - Add virtual / override (4334, 9456)
 * - Mark contract abstract (4327, 3656)
 * - Remove virtual/override from modifiers for 0.9.0 (2443)
 * - Remove deprecated pragma abicoder v1 / ABIEncoderV2 / SMTChecker (0.9.0)
 * - Fix EIP-55 address checksum
 * - Prefix unused parameter with '_' (5667)
 * - Generate NatSpec docstring skeleton
 */
class SolidityCodeActionProvider
{
    /**
     * @param {vscode.TextDocument} document
     * @param {vscode.Range} range
     * @param {vscode.CodeActionContext} context
     * @returns {Array<vscode.CodeAction>}
     */
    provideCodeActions(document, range, context)
    {
        /** @type {Array<vscode.CodeAction>} */
        const actions = [];
        const config = vscode.workspace.getConfiguration('openSolidity');
        const defaultLicense = String(config.get('defaultLicense', 'MIT'));

        for (let i = 0; i < context.diagnostics.length; i = i + 1)
        {
            const diag = context.diagnostics[i];
            const code = String(diag.code || '');
            const msg = diag.message || '';

            // 1. Missing SPDX (1878)
            if (code === '1878' || msg.includes('SPDX license identifier'))
            {
                const offered = [defaultLicense, 'MIT', 'UNLICENSED', 'GPL-3.0', 'Apache-2.0'];
                const unique = [];
                for (let u = 0; u < offered.length; u = u + 1)
                {
                    if (!unique.includes(offered[u]) && SPDX_LICENSES.includes(offered[u]))
                    {
                        unique.push(offered[u]);
                    }
                }
                for (let l = 0; l < unique.length; l = l + 1)
                {
                    const act = new vscode.CodeAction('Add SPDX-License-Identifier: ' + unique[l], vscode.CodeActionKind.QuickFix);
                    act.edit = new vscode.WorkspaceEdit();
                    act.edit.insert(document.uri, new vscode.Position(0, 0), '// SPDX-License-Identifier: ' + unique[l] + '\n');
                    act.diagnostics = [diag];
                    if (l === 0)
                    {
                        act.isPreferred = true;
                    }
                    actions.push(act);
                }
            }

            // 2. Missing pragma (3420)
            if (code === '3420' || msg.includes('compiler version'))
            {
                const candidates = ['^0.9.0', '>=0.8.24 <0.10.0', '^0.8.39'];
                for (let c = 0; c < candidates.length; c = c + 1)
                {
                    const act = new vscode.CodeAction('Add pragma solidity ' + candidates[c] + ';', vscode.CodeActionKind.QuickFix);
                    act.edit = new vscode.WorkspaceEdit();
                    let insertLine = 0;
                    if (document.lineAt(0).text.includes('SPDX-License-Identifier'))
                    {
                        insertLine = 1;
                    }
                    act.edit.insert(document.uri, new vscode.Position(insertLine, 0), 'pragma solidity ' + candidates[c] + ';\n');
                    act.diagnostics = [diag];
                    if (c === 0)
                    {
                        act.isPreferred = true;
                    }
                    actions.push(act);
                }
            }

            // 3. Solidity 0.9.0 removed pragmas
            if (code === '0900-abicoder' || code === '0900-abiev2' || code === '0900-smt' || msg.includes('ABIEncoderV2') || msg.includes('abicoder v1'))
            {
                const act = new vscode.CodeAction('Remove removed Solidity pragma line (0.9.0)', vscode.CodeActionKind.QuickFix);
                act.edit = new vscode.WorkspaceEdit();
                act.edit.delete(document.uri, document.lineAt(diag.range.start.line).rangeIncludingLineBreak);
                act.diagnostics = [diag];
                act.isPreferred = true;
                actions.push(act);
            }

            // 4. Solidity 0.9.0 removed virtual/override modifier
            if (code === '2443' || (msg.includes('Virtual') && msg.includes('modifier')))
            {
                const lineText = document.lineAt(diag.range.start.line).text;
                const replaced = lineText.replace(/\s*\b(virtual|override(?:\([^)]*\))?)\b/g, '');
                const act = new vscode.CodeAction('Remove virtual/override from modifier (Solidity 0.9.0)', vscode.CodeActionKind.QuickFix);
                act.edit = new vscode.WorkspaceEdit();
                act.edit.replace(document.uri, document.lineAt(diag.range.start.line).range, replaced);
                act.diagnostics = [diag];
                act.isPreferred = true;
                actions.push(act);
            }

            // 5. Missing visibility (4937)
            if (code === '4937' || msg.includes('No visibility specified'))
            {
                const visOptions = ['public', 'external', 'internal', 'private'];
                const lineText = document.lineAt(diag.range.start.line).text;
                const closeParen = lineText.indexOf(')');
                if (closeParen !== -1)
                {
                    for (let v = 0; v < visOptions.length; v = v + 1)
                    {
                        const act = new vscode.CodeAction('Add visibility: ' + visOptions[v], vscode.CodeActionKind.QuickFix);
                        act.edit = new vscode.WorkspaceEdit();
                        act.edit.insert(document.uri, new vscode.Position(diag.range.start.line, closeParen + 1), ' ' + visOptions[v]);
                        act.diagnostics = [diag];
                        actions.push(act);
                    }
                }
            }

            // 6. State mutability restriction (2018)
            if (code === '2018' || msg.includes('can be restricted to'))
            {
                const mutMatch = msg.match(/restricted to\s+(view|pure)/);
                if (mutMatch)
                {
                    const targetMut = mutMatch[1];
                    const lineText = document.lineAt(diag.range.start.line).text;
                    const returnsIdx = lineText.indexOf('returns');
                    let insertCol = lineText.indexOf('{');
                    if (returnsIdx !== -1)
                    {
                        insertCol = returnsIdx;
                    }
                    else if (insertCol === -1)
                    {
                        insertCol = lineText.length;
                    }
                    const act = new vscode.CodeAction('Add state mutability: ' + targetMut, vscode.CodeActionKind.QuickFix);
                    act.edit = new vscode.WorkspaceEdit();
                    act.edit.insert(document.uri, new vscode.Position(diag.range.start.line, insertCol), ' ' + targetMut + ' ');
                    act.diagnostics = [diag];
                    act.isPreferred = true;
                    actions.push(act);
                }
            }

            // 7. Data location (6651)
            if (code === '6651' || msg.includes('Data location must be'))
            {
                const locs = ['memory', 'calldata', 'storage'];
                for (let l = 0; l < locs.length; l = l + 1)
                {
                    const act = new vscode.CodeAction('Insert data location: ' + locs[l], vscode.CodeActionKind.QuickFix);
                    act.edit = new vscode.WorkspaceEdit();
                    act.edit.insert(document.uri, diag.range.end, ' ' + locs[l]);
                    act.diagnostics = [diag];
                    actions.push(act);
                }
            }

            // 8. Missing override (9456) / missing virtual (4334)
            if (code === '9456' || msg.includes('missing "override"'))
            {
                const lineText = document.lineAt(diag.range.start.line).text;
                const returnsIdx = lineText.indexOf('returns');
                let insertCol = lineText.length;
                if (returnsIdx !== -1)
                {
                    insertCol = returnsIdx;
                }
                const act = new vscode.CodeAction('Add override specifier', vscode.CodeActionKind.QuickFix);
                act.edit = new vscode.WorkspaceEdit();
                act.edit.insert(document.uri, new vscode.Position(diag.range.start.line, insertCol), ' override ');
                act.diagnostics = [diag];
                act.isPreferred = true;
                actions.push(act);
            }
            if (code === '4334' || msg.includes('non-virtual'))
            {
                const lineText = document.lineAt(diag.range.start.line).text;
                const returnsIdx = lineText.indexOf('returns');
                let insertCol = lineText.length;
                if (returnsIdx !== -1)
                {
                    insertCol = returnsIdx;
                }
                const act = new vscode.CodeAction('Add virtual specifier', vscode.CodeActionKind.QuickFix);
                act.edit = new vscode.WorkspaceEdit();
                act.edit.insert(document.uri, new vscode.Position(diag.range.start.line, insertCol), ' virtual ');
                act.diagnostics = [diag];
                actions.push(act);
            }

            // 9. Mark contract abstract (3656 / 4327)
            if (code === '3656' || code === '4327' || msg.includes('marked as abstract'))
            {
                const lineText = document.lineAt(diag.range.start.line).text;
                const cIdx = lineText.indexOf('contract ');
                if (cIdx !== -1 && !lineText.includes('abstract contract'))
                {
                    const act = new vscode.CodeAction('Mark contract as abstract', vscode.CodeActionKind.QuickFix);
                    act.edit = new vscode.WorkspaceEdit();
                    act.edit.insert(document.uri, new vscode.Position(diag.range.start.line, cIdx), 'abstract ');
                    act.diagnostics = [diag];
                    act.isPreferred = true;
                    actions.push(act);
                }
            }

            // 10. Unused parameter (5667)
            if (code === '5667' || msg.includes('Unused function parameter'))
            {
                const paramText = document.getText(diag.range);
                if (paramText && !paramText.startsWith('_'))
                {
                    const act = new vscode.CodeAction('Prefix unused parameter with _', vscode.CodeActionKind.QuickFix);
                    act.edit = new vscode.WorkspaceEdit();
                    act.edit.replace(document.uri, diag.range, '_' + paramText);
                    act.diagnostics = [diag];
                    actions.push(act);
                }
            }

            // 11. EIP-55 address checksum quick fix
            if (code === 'eip55')
            {
                const addrText = document.getText(diag.range);
                const info = CHECK_EIP55_CHECKSUM(addrText);
                if (info.checksummed)
                {
                    const act = new vscode.CodeAction('Fix EIP-55 checksum -> ' + info.checksummed, vscode.CodeActionKind.QuickFix);
                    act.edit = new vscode.WorkspaceEdit();
                    act.edit.replace(document.uri, diag.range, info.checksummed);
                    act.diagnostics = [diag];
                    act.isPreferred = true;
                    actions.push(act);
                }
            }
        }

        // Refactor Action: Generate NatSpec docstring on function line
        const currentLine = document.lineAt(range.start.line).text;
        const fnMatch = currentLine.match(/^(\s*)function\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*\(([^)]*)\)/);
        if (fnMatch)
        {
            const indent = fnMatch[1];
            const lines = [indent + '/// @notice TODO: Describe ' + fnMatch[2]];
            const rawParams = fnMatch[3].split(',');
            for (let p = 0; p < rawParams.length; p = p + 1)
            {
                const trimmed = rawParams[p].trim();
                if (!trimmed)
                {
                    continue;
                }
                const parts = trimmed.split(/\s+/);
                if (parts.length >= 2)
                {
                    lines.push(indent + '/// @param ' + parts[parts.length - 1] + ' Parameter description.');
                }
            }
            const retMatch = currentLine.match(/returns\s*\(([^)]*)\)/);
            if (retMatch)
            {
                lines.push(indent + '/// @return Return value description.');
            }
            const act = new vscode.CodeAction('Generate NatSpec docstring', vscode.CodeActionKind.Refactor);
            act.edit = new vscode.WorkspaceEdit();
            act.edit.insert(document.uri, new vscode.Position(range.start.line, 0), lines.join('\n') + '\n');
            actions.push(act);
        }

        return actions;
    }
}

module.exports = {
    SolidityCodeActionProvider
};

},
"src/providers/formattingProvider.js": function(module, exports, __require) {
// @ts-check
'use strict';

const vscode = require('vscode');

/**
 * Zero-dependency deterministic Solidity formatter respecting tabSize, insertSpaces,
 * and openSolidity.formatterBraceStyle ('same-line' or 'next-line').
 * @param {string} text
 * @param {vscode.FormattingOptions} options
 * @param {'same-line' | 'next-line'} braceStyle
 * @returns {string}
 */
function FORMAT_SOLIDITY_TEXT(text, options, braceStyle)
{
    let indentUnit = '	';
    if (options.insertSpaces)
    {
        indentUnit = ' '.repeat(options.tabSize);
    }
    const rawLines = text.split(/\r?\n/);
    const out = [];
    let level = 0;
    let inBlockComment = false;

    for (let i = 0; i < rawLines.length; i = i + 1)
    {
        const trimmed = rawLines[i].trim();
        if (!trimmed)
        {
            if (out.length > 0 && out[out.length - 1] !== '')
            {
                out.push('');
            }
            continue;
        }

        if (inBlockComment)
        {
            out.push(indentUnit.repeat(level) + ' ' + trimmed);
            if (trimmed.includes('*/'))
            {
                inBlockComment = false;
            }
            continue;
        }

        if (trimmed.startsWith('/*') && !trimmed.includes('*/'))
        {
            out.push(indentUnit.repeat(level) + trimmed);
            inBlockComment = true;
            continue;
        }

        if (trimmed.startsWith('}'))
        {
            level = Math.max(0, level - 1);
        }

        // Apply optional Allman next-line brace split on declarations/blocks
        if (braceStyle === 'next-line' && !trimmed.startsWith('//') && !trimmed.startsWith('*') && trimmed.endsWith('{') && trimmed.length > 1 && !trimmed.includes('{}'))
        {
            const head = trimmed.slice(0, trimmed.length - 1).trimEnd();
            if (!head.endsWith('=>'))
            {
                out.push(indentUnit.repeat(level) + head);
                out.push(indentUnit.repeat(level) + '{');
                level = level + 1;
                continue;
            }
        }

        out.push(indentUnit.repeat(level) + trimmed);

        if (!trimmed.startsWith('//') && !trimmed.startsWith('/*'))
        {
            const openCount = (trimmed.match(/\{/g) || []).length;
            const closeCount = (trimmed.match(/\}/g) || []).length;
            let adjustedClose = closeCount;
            if (trimmed.startsWith('}'))
            {
                adjustedClose = closeCount - 1;
            }
            level = Math.max(0, level + openCount - adjustedClose);
        }
    }

    return out.join('\n').replace(/\n+$/, '\n');
}

/**
 * Full Document, Range, and OnType formatting provider for Solidity.
 */
class SolidityFormattingProvider
{
    /**
     * @param {vscode.TextDocument} document
     * @param {vscode.FormattingOptions} options
     * @returns {Array<vscode.TextEdit>}
     */
    provideDocumentFormattingEdits(document, options)
    {
        const config = vscode.workspace.getConfiguration('openSolidity');
        const style = String(config.get('formatterBraceStyle', 'same-line'));
        let braceStyle = 'same-line';
        if (style === 'next-line')
        {
            braceStyle = 'next-line';
        }
        const formatted = FORMAT_SOLIDITY_TEXT(document.getText(), options, braceStyle);
        const fullRange = new vscode.Range(
            new vscode.Position(0, 0),
            document.lineAt(document.lineCount - 1).range.end
        );
        return [vscode.TextEdit.replace(fullRange, formatted)];
    }

    /**
     * @param {vscode.TextDocument} document
     * @param {vscode.Range} range
     * @param {vscode.FormattingOptions} options
     * @returns {Array<vscode.TextEdit>}
     */
    provideDocumentRangeFormattingEdits(document, range, options)
    {
        const config = vscode.workspace.getConfiguration('openSolidity');
        const style = String(config.get('formatterBraceStyle', 'same-line'));
        let braceStyle = 'same-line';
        if (style === 'next-line')
        {
            braceStyle = 'next-line';
        }
        const slice = document.getText(range);
        const formatted = FORMAT_SOLIDITY_TEXT(slice, options, braceStyle);
        return [vscode.TextEdit.replace(range, formatted)];
    }

    /**
     * @param {vscode.TextDocument} document
     * @param {vscode.Position} position
     * @param {string} ch
     * @param {vscode.FormattingOptions} options
     * @returns {Array<vscode.TextEdit>}
     */
    provideOnTypeFormattingEdits(document, position, ch, options)
    {
        if (ch !== '}')
        {
            return [];
        }
        const line = document.lineAt(position.line);
        const trimmed = line.text.trim();
        if (trimmed !== '}')
        {
            return [];
        }
        let indentUnit = '	';
    if (options.insertSpaces)
    {
        indentUnit = ' '.repeat(options.tabSize);
    }
        let depth = 0;
        for (let i = 0; i < position.line; i = i + 1)
        {
            const t = document.lineAt(i).text;
            depth = depth + (t.match(/\{/g) || []).length - (t.match(/\}/g) || []).length;
        }
        const targetIndent = indentUnit.repeat(Math.max(0, depth - 1));
        return [vscode.TextEdit.replace(line.range, targetIndent + '}')];
    }
}

module.exports = {
    SolidityFormattingProvider,
    FORMAT_SOLIDITY_TEXT
};

},
"src/providers/semanticTokensProvider.js": function(module, exports, __require) {
// @ts-check
'use strict';

const vscode = require('vscode');
const { CANONICAL_SOURCE_KEY } = __require("src/core/posixPath.js");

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
 * AST-backed SemanticTokensProvider giving Remix-plus semantic color accuracy.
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

},
"src/providers/editorEnhancements.js": function(module, exports, __require) {
// @ts-check
'use strict';

const vscode = require('vscode');
const { BUILTIN_FUNCTIONS } = __require("src/core/constants.js");
const { FIND_REGIONS, PARSE_IMPORTS, BUILD_LINE_STARTS, OFFSET_TO_LINE_COL } = __require("src/core/lexer.js");
const { CANONICAL_SOURCE_KEY, DIRNAME_POSIX_PATH, RELATIVE_POSIX_PATH } = __require("src/core/posixPath.js");
const { AST_RANGE_TO_VSCODE } = __require("src/providers/navigationProviders.js");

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

},
"src/providers/taskAndViewProvider.js": function(module, exports, __require) {
// @ts-check
'use strict';

const vscode = require('vscode');

/**
 * TaskProvider registering `openSolidity: compile` tasks for VS Code build workflows.
 */
class SolidityTaskProvider
{
    provideTasks()
    {
        const task = new vscode.Task(
            { type: 'openSolidity', action: 'compile' },
            vscode.TaskScope.Workspace,
            'Compile Workspace Solidity Contracts',
            'openSolidity',
            new vscode.CustomExecution(async function ()
            {
                return {
                    onDidWrite: new vscode.EventEmitter().event,
                    onDidClose: new vscode.EventEmitter().event,
                    open: function ()
                    {
                        vscode.commands.executeCommand('openSolidity.compileWorkspace');
                    },
                    close: function ()
                    {
                        // No cleanup needed.
                    }
                };
            })
        );
        return [task];
    }

    /**
     * @param {vscode.Task} task
     */
    resolveTask(task)
    {
        return task;
    }
}

/**
 * Remix-style Solidity Compiler Activity Bar Webview (pure HTML / native nested CSS / vanilla JS).
 */
class CompilerWebviewProvider
{
    /**
     * @param {vscode.ExtensionContext} context
     * @param {any} controller
     */
    constructor(context, controller)
    {
        this.context = context;
        this.controller = controller;
        /** @type {vscode.WebviewView | null} */
        this.view = null;
    }

    /**
     * Generates a cryptographic nonce for Content Security Policy.
     * @returns {string}
     */
    createNonce()
    {
        const bytes = new Uint8Array(16);
        if (globalThis.crypto && typeof globalThis.crypto.getRandomValues === 'function')
        {
            globalThis.crypto.getRandomValues(bytes);
        }
        let out = '';
        for (let i = 0; i < bytes.length; i = i + 1)
        {
            out = out + bytes[i].toString(16).padStart(2, '0');
        }
        return out;
    }

    /**
     * @param {vscode.WebviewView} webviewView
     */
    async resolveWebviewView(webviewView)
    {
        this.view = webviewView;
        webviewView.webview.options = {
            enableScripts: true,
            localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, 'webview')]
        };

        const htmlUri = vscode.Uri.joinPath(this.context.extensionUri, 'webview', 'panel.html');
        const cssUri = webviewView.webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'webview', 'panel.css'));
        const jsUri = webviewView.webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'webview', 'panel.js'));
        const rawBytes = await vscode.workspace.fs.readFile(htmlUri);
        const nonce = this.createNonce();
        const html = new TextDecoder('utf-8').decode(rawBytes)
            .replace(/\{\{CSP_SOURCE\}\}/g, webviewView.webview.cspSource)
            .replace(/\{\{NONCE\}\}/g, nonce)
            .replace(/\{\{STYLE_URI\}\}/g, cssUri.toString())
            .replace(/\{\{SCRIPT_URI\}\}/g, jsUri.toString());

        webviewView.webview.html = html;
        const selfRef = this;
        webviewView.webview.onDidReceiveMessage(function (msg)
        {
            selfRef.controller.handleWebviewMessage(msg);
        });
    }

    /**
     * Sends latest compiler state payload to the sidebar webview.
     * @param {any} payload
     */
    postState(payload)
    {
        if (this.view)
        {
            this.view.webview.postMessage(Object.assign({ type: 'state' }, payload));
        }
    }
}

module.exports = {
    SolidityTaskProvider,
    CompilerWebviewProvider
};

}
};
const __cache = Object.create(null);
function __require(id) {
  if (__cache[id]) return __cache[id].exports;
  const factory = __modules[id];
  if (!factory) throw new Error("Cannot find bundled module: " + id);
  const module = { exports: {} };
  __cache[id] = module;
  factory(module, module.exports, __require);
  return module.exports;
}
module.exports = __require("src/extension.js");
})();
