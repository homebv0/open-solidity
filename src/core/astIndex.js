// @ts-check
'use strict';

const { BUILD_LINE_STARTS, OFFSET_TO_LINE_COL, UTF8_BYTE_OFFSET_TO_CHAR_OFFSET, STRIP_COMMENTS_KEEP_OFFSETS } = require('./lexer');
const { BUILD_CANONICAL_SIGNATURE, COMPUTE_SELECTOR_HEX, COMPUTE_TOPIC0_HEX } = require('./hashUtils');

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
                        userdocByContract: userdocByContract,
                        parameterIds: new Set()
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
                            else if (metaMaps.parameterIds && metaMaps.parameterIds.has(node.id))
                            {
                                kind = 'parameter';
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
                            if (metaMaps.parameterIds)
                            {
                                const parameterLists = [node.parameters, node.returnParameters];
                                for (let parameterListIndex = 0; parameterListIndex < parameterLists.length; parameterListIndex = parameterListIndex + 1)
                                {
                                    const parameterList = parameterLists[parameterListIndex];
                                    if (parameterList && Array.isArray(parameterList.parameters))
                                    {
                                        for (let parameterIndex = 0; parameterIndex < parameterList.parameters.length; parameterIndex = parameterIndex + 1)
                                        {
                                            const parameter = parameterList.parameters[parameterIndex];
                                            if (parameter && typeof parameter.id === 'number')
                                            {
                                                metaMaps.parameterIds.add(parameter.id);
                                            }
                                        }
                                    }
                                }
                            }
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
