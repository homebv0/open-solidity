# Open Solidity 1.1 — Fast editor, Remix-style compiler

MIT-licensed Solidity extension for VS Code Desktop and VS Code Web. Version 1.1 prioritizes editor responsiveness: syntax highlighting is handled by VS Code's incremental TextMate tokenizer, while Solidity compilation is manual by default.

## Editor-first design

- TextMate syntax grammar for Solidity and embedded Yul; no AST parsing or solc execution while typing.
- No semantic-token provider, inline completion provider, CodeLens, or inlay-hint work on the normal editing path.
- Completion, hover, signature help, definition, references, rename, document symbols, formatting, folding and code actions remain available; AST-backed intelligence improves after compilation.
- No automatic compile on file focus, startup, text change, or save by default.

## Compile

Press **F5** or run **Solidity: Compile Active File**. Use **Ctrl+Shift+B** as an alternative. The compiler runs in a worker and diagnostics/artifacts are returned to the compiler panel.

Optional settings:

- `openSolidity.autoCompile`: opt into debounced compilation after edits (default `false`).
- `openSolidity.compileOnSave`: opt into compile-on-save (default `false`).
- `openSolidity.autoCompileDelayMs`: background compile debounce (default 1200 ms).

## Compiler

- Browser-compatible solc-js WebAssembly builds from `https://binaries.soliditylang.org/emscripten-wasm32`.
- Compiler SHA-256 / Keccak verification, cached compiler builds, import resolution and worker-based compilation.
- Optimizer, optimizer runs (0–4294967295), via-IR, EVM target, ABI, creation/runtime bytecode, storage layout, flattening and Keccak selector tools.

## Web support

The extension has separate desktop and web bundles. VS Code Web requires the compiler host to fetch the WASM compiler from a CORS-enabled endpoint.

## Build

```bash
npm run build
python3 package-vsix.py
```

## Research notes

The editor design was reviewed against [JuanBlanco/vscode-solidity](https://github.com/juanfranblanco/vscode-solidity), which documents its use of `solparse-exp-jb` as its parser and TextMate syntax highlighting. This release does not bundle that parser; it intentionally uses VS Code's native TextMate tokenizer for the hot typing path and reserves solc AST work for explicit compilation.
