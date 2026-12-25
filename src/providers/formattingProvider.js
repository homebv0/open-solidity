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
