// @ts-check
'use strict';

const vscode = require('vscode');
const { AstIndex } = require('./core/astIndex');
const { KECCAK256_TEXT, COMPUTE_SELECTOR_HEX, COMPUTE_TOPIC0_HEX } = require('./core/hashUtils');
const { ImportResolver } = require('./compiler/importResolver');
const { SolcRegistry } = require('./compiler/solcRegistry');
const { CompilerHost } = require('./compiler/compilerHost');
const { FLATTEN_SOURCES } = require('./compiler/flattener');
const { SolidityFileDecorationProvider, APPLY_COMPILE_DIAGNOSTICS } = require('./providers/diagnosticsProvider');
const { SolidityCompletionProvider } = require('./providers/completionProvider');
const { SolidityHoverProvider } = require('./providers/hoverProvider');
const {
    SolidityDefinitionProvider,
    SolidityDeclarationProvider,
    SolidityTypeDefinitionProvider,
    SolidityImplementationProvider,
    SolidityReferenceProvider,
    SolidityDocumentHighlightProvider,
    SolidityDocumentLinkProvider
} = require('./providers/navigationProviders');
const { SolidityDocumentSymbolProvider, SolidityWorkspaceSymbolProvider } = require('./providers/symbolProviders');
const { SolidityCodeActionProvider } = require('./providers/codeActionProvider');
const { SolidityFormattingProvider } = require('./providers/formattingProvider');
const {
    SEMANTIC_TOKENS_LEGEND,
    SoliditySemanticTokensProvider
} = require('./providers/semanticTokensProvider');
const {
    SoliditySignatureHelpProvider,
    SolidityRenameProvider,
    SolidityFoldingRangeProvider
} = require('./providers/editorEnhancements');
const { SolidityTaskProvider, CompilerWebviewProvider } = require('./providers/taskAndViewProvider');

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
        this.semanticTokensProvider = new SoliditySemanticTokensProvider(this.astIndex, this.importResolver);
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
        this.compileCount = 0;
        this.lastCompileFailed = true;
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
            appendCBORMetadata: Boolean(cfg.get('appendCBORMetadata', true)),
            useIpfsHash: String(cfg.get('bytecodeHash', 'ipfs')) === 'ipfs'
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
                fileName: c.sourceKey.split('/').pop() || c.sourceKey,
                hasBytecode: Boolean(c.bytecode)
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
            compiling: this.compileCount > 0,
            compileFailed: this.lastCompileFailed,
            workspaceTrusted: vscode.workspace.isTrusted,
            contracts: contracts,
            diagnostics: this.lastDiagItems
        });
    }

    /**
     * Handles messages originating from the compiler sidebar webview.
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
        else if (msg.type === 'requestDeploymentArtifact')
        {
            this.sendDeploymentArtifact(msg.contractId);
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
        // Do no parsing, diagnostics, compiler work, or allocations on the typing path
        // unless the user explicitly opts into background compilation.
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
        this.compileCount = this.compileCount + 1;
        this.lastCompileFailed = true;
        this.lastStatusText = 'Compiling…';
        this.statusBar.text = '$(sync~spin) Compiling Solidity…';
        this.syncUi();
        try
        {
            const result = await this.compilerHost.compileDocument(document);
            this.lastCompile = result;
            this.astIndex.updateFromSolcOutput(result.output, result.sources, result.compilerVersion);
            this.semanticTokensProvider.refresh();
            const summary = APPLY_COMPILE_DIAGNOSTICS(this.diagnostics, this.fileDecorations, document, result);
            this.lastErrorCount = summary.errorCount;
            this.lastWarningCount = summary.warningCount;
            this.lastDiagItems = summary.items;
            this.lastCompileFailed = summary.errorCount > 0;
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
        finally
        {
            this.compileCount = Math.max(0, this.compileCount - 1);
            this.syncUi();
        }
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

    /**
     * Sends only the selected, successfully compiled creation artifact to the webview.
     * @param {string} contractId
     */
    sendDeploymentArtifact(contractId)
    {
        if (!vscode.workspace.isTrusted)
        {
            this.webviewProvider.postMessage({
                type: 'deploymentError',
                message: 'Trust this workspace before deploying a contract.'
            });
            return;
        }
        if (this.compileCount > 0)
        {
            this.webviewProvider.postMessage({
                type: 'deploymentError',
                message: 'Wait for compilation to finish before deploying.'
            });
            return;
        }
        if (this.lastCompileFailed || this.lastErrorCount > 0)
        {
            this.webviewProvider.postMessage({
                type: 'deploymentError',
                message: 'Compile successfully with no errors before deploying.'
            });
            return;
        }
        const contract = this.astIndex.compiledContracts.get(contractId);
        if (!contract || !contract.bytecode)
        {
            this.webviewProvider.postMessage({
                type: 'deploymentError',
                message: 'The selected contract has no deployable creation bytecode. Compile a concrete contract first.'
            });
            return;
        }
        this.webviewProvider.postMessage({
            type: 'deploymentArtifact',
            contractId: contract.id,
            name: contract.name,
            abi: contract.abi,
            bytecode: contract.bytecode
        });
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
        this.semanticTokensProvider.dispose();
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
        vscode.languages.registerDocumentSemanticTokensProvider(
            SOL_SELECTOR,
            controller.semanticTokensProvider,
            SEMANTIC_TOKENS_LEGEND
        ),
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
        }),
        vscode.workspace.onDidChangeWorkspaceTrust(function ()
        {
            controller.syncUi();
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
