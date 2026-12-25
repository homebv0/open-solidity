// @ts-check
'use strict';

const vscode = require('vscode');
const { SPDX_LICENSES } = require('../core/constants');
const { CHECK_EIP55_CHECKSUM } = require('../core/hashUtils');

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
