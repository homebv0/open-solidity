# Open Solidity — Solidity language support and compiler

MIT-licensed Solidity extension for VS Code Desktop and VS Code Web. Version 1.1 prioritizes editor responsiveness: syntax highlighting is handled by VS Code's incremental TextMate tokenizer, while Solidity compilation is manual by default.

## Editor-first design

- TextMate syntax grammar for Solidity and embedded Yul; no AST parsing or solc execution while typing.
- C#-compatible semantic scope mappings for Solidity contracts, types, functions, events, parameters, and properties; `memory`, `storage`, and `calldata` use a distinct data-location accent.
- No AST parsing or compiler work while typing. Semantic symbol colors refresh from the compiled AST; the TextMate grammar provides initial highlighting.
- Completion, hover, signature help, definition, references, rename, document symbols, formatting, folding and code actions remain available; AST-backed intelligence improves after compilation.
- No automatic compile on file focus, startup, text change, or save by default.

## Compile

Press **F5** or run **Solidity: Compile Active File**. Use **Ctrl+Shift+B** as an alternative. The compiler runs in a worker and diagnostics/artifacts are returned to the compiler panel.

Optional settings:

- `openSolidity.autoCompile`: opt into debounced compilation after edits (default `false`).
- `openSolidity.compileOnSave`: opt into compile-on-save (default `false`).
- `openSolidity.autoCompileDelayMs`: background compile debounce (default 1200 ms).

## Compiler

- Downloads the selected solc-js compiler build from `https://binaries.soliditylang.org/emscripten-wasm32`, verifies its published SHA-256 and Keccak hashes, and runs compilation locally in a worker.
- Remote Solidity imports can be resolved from HTTPS, GitHub, IPFS, and npm sources. They are enabled by default in trusted workspaces and can be disabled with `openSolidity.enableRemoteImports`.
- Optimizer, optimizer runs (0–4294967295), via-IR, EVM target, ABI, creation/runtime bytecode, storage layout, flattening and Keccak selector tools.
- Optional deployment for a successfully compiled contract through an injected EIP-1193 wallet; constructor arguments are JSON and every transaction is reviewed in the wallet before signing. Deployment is disabled in untrusted workspaces.

## Network and wallet behavior

Compilation runs locally; contract source is not uploaded to a compiler service. Compiler builds are downloaded from the official Solidity binary host and cached in extension storage after hash verification. Remote imports make requests to the source or gateway named by the import/configuration. Deployment requests the connected wallet to send a transaction only after the user selects **Deploy** and approves it in the wallet; the extension does not request or store private keys.

## Web support

The extension has separate desktop and web bundles. VS Code Web requires the compiler host to fetch the WASM compiler from a CORS-enabled endpoint.

## Build

```bash
npm run package
```
