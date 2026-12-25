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
