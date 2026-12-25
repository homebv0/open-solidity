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
 * Solidity Compiler Activity Bar Webview.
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
        const jsUri = webviewView.webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'webview', 'panel.bundle.js'));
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
        this.postMessage(Object.assign({ type: 'state' }, payload));
    }

    /**
     * Sends a message to the active compiler panel.
     * @param {Record<string, any>} message
     */
    postMessage(message)
    {
        if (this.view)
        {
            this.view.webview.postMessage(message);
        }
    }
}

module.exports = {
    SolidityTaskProvider,
    CompilerWebviewProvider
};
