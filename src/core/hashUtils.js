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
