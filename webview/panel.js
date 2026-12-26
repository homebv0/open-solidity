(function ()
{
    const DEPLOYMENT = require('./deployment');
    const VSCODE = acquireVsCodeApi();

    const COMPILER_SELECT = document.getElementById('compilerSelect');
    const REFRESH_BTN = document.getElementById('refreshVersionsBtn');
    const ACTIVE_LABEL = document.getElementById('activeCompilerLabel');
    const AUTO_COMPILE_CHK = document.getElementById('autoCompileChk');
    const OPTIMIZER_CHK = document.getElementById('optimizerChk');
    const RUNS_INPUT = document.getElementById('runsInput');
    const VIA_IR_CHK = document.getElementById('viaIrChk');
    const APPEND_CBOR_CHK = document.getElementById('appendCborChk');
    const IPFS_HASH_CHK = document.getElementById('ipfsHashChk');
    const EVM_SELECT = document.getElementById('evmSelect');
    const COMPILE_BTN = document.getElementById('compileBtn');
    const OK_BADGE = document.getElementById('okBadge');
    const ERR_BADGE = document.getElementById('errBadge');
    const WARN_BADGE = document.getElementById('warnBadge');
    const CONTRACT_SELECT = document.getElementById('contractSelect');
    const COPY_ABI_BTN = document.getElementById('copyAbiBtn');
    const COPY_BYTECODE_BTN = document.getElementById('copyBytecodeBtn');
    const COPY_RUNTIME_BTN = document.getElementById('copyRuntimeBtn');
    const FLATTEN_BTN = document.getElementById('flattenBtn');
    const DIAG_LIST = document.getElementById('diagList');
    const DEPLOY_BTN = document.getElementById('deployBtn');
    const DEPLOY_ARGS = document.getElementById('constructorArgsInput');
    const DEPLOY_STATUS = document.getElementById('deployStatus');
    const DEPLOY_RESULT = document.getElementById('deployResult');
    let pendingDeployment = null;
    let isCompiling = false;
    let compileFailed = true;
    let workspaceTrusted = false;

    function POST_SETTING(key, value)
    {
        VSCODE.postMessage({ type: 'updateSetting', key: key, value: value });
    }

    function RENDER_VERSIONS(versions, selected)
    {
        while (COMPILER_SELECT.options.length > 1)
        {
            COMPILER_SELECT.remove(1);
        }
        for (let i = 0; i < versions.length; i = i + 1)
        {
            const item = versions[i];
            const opt = document.createElement('option');
            opt.value = item.longVersion;
            opt.textContent = item.longVersion;
            COMPILER_SELECT.appendChild(opt);
        }
        if (selected)
        {
            COMPILER_SELECT.value = selected;
        }
    }

    function RENDER_CONTRACTS(contracts)
    {
        const previousValue = CONTRACT_SELECT.value;
        CONTRACT_SELECT.innerHTML = '';
        if (!contracts || contracts.length === 0)
        {
            const opt = document.createElement('option');
            opt.value = '';
            opt.textContent = 'No contract compiled yet';
            CONTRACT_SELECT.appendChild(opt);
            return;
        }
        for (let i = 0; i < contracts.length; i = i + 1)
        {
            const c = contracts[i];
            const opt = document.createElement('option');
            opt.value = c.id;
            opt.textContent = c.name + ' (' + c.fileName + ')';
            opt.dataset.hasBytecode = String(Boolean(c.hasBytecode));
            CONTRACT_SELECT.appendChild(opt);
        }
        if (contracts.some(function (c) { return c.id === previousValue; }))
        {
            CONTRACT_SELECT.value = previousValue;
        }
        UPDATE_DEPLOY_BUTTON();
    }

    function UPDATE_DEPLOY_BUTTON()
    {
        const selected = CONTRACT_SELECT.options[CONTRACT_SELECT.selectedIndex];
        DEPLOY_BTN.disabled = Boolean(pendingDeployment) || !workspaceTrusted || isCompiling || compileFailed ||
            !selected || selected.value === '' || selected.dataset.hasBytecode !== 'true';
        if (!workspaceTrusted)
        {
            DEPLOY_STATUS.textContent = 'Trust this workspace to enable deployment.';
        }
        else if (isCompiling)
        {
            DEPLOY_STATUS.textContent = 'Compilation in progress…';
        }
        else if (compileFailed)
        {
            DEPLOY_STATUS.textContent = 'Compile successfully with no errors to enable deployment.';
        }
        else if (!selected || selected.value === '' || selected.dataset.hasBytecode !== 'true')
        {
            DEPLOY_STATUS.textContent = 'The selected contract has no creation bytecode.';
        }
        else if (!pendingDeployment && DEPLOY_RESULT.hidden)
        {
            DEPLOY_STATUS.textContent = 'Ready. Constructor arguments are optional; use JSON strings for large integers.';
        }
    }

    function SHOW_DEPLOYMENT_ERROR(message)
    {
        pendingDeployment = null;
        DEPLOY_STATUS.textContent = 'Deployment failed';
        DEPLOY_RESULT.hidden = false;
        DEPLOY_RESULT.textContent = message;
        UPDATE_DEPLOY_BUTTON();
    }

    async function HANDLE_DEPLOYMENT_ARTIFACT(msg)
    {
        if (!pendingDeployment || pendingDeployment.contractId !== msg.contractId)
        {
            return;
        }
        const current = pendingDeployment;
        try
        {
            const result = await DEPLOYMENT.DEPLOY_COMPILED_CONTRACT(
                msg.abi,
                msg.bytecode,
                current.args,
                function (status) { DEPLOY_STATUS.textContent = status; }
            );
            DEPLOY_STATUS.textContent = 'Deployment confirmed';
            DEPLOY_RESULT.hidden = false;
            DEPLOY_RESULT.textContent = JSON.stringify(Object.assign({ contract: msg.name }, result), null, 2);
            pendingDeployment = null;
            UPDATE_DEPLOY_BUTTON();
        }
        catch (err)
        {
            SHOW_DEPLOYMENT_ERROR(err && err.message ? err.message : String(err));
        }
    }

    function HANDLE_DIAG_CLICK(event)
    {
        const target = event.currentTarget;
        const uri = target.getAttribute('data-uri');
        const line = Number(target.getAttribute('data-line') || '0');
        const col = Number(target.getAttribute('data-col') || '0');
        VSCODE.postMessage({ type: 'openDiagnostic', uri: uri, line: line, col: col });
    }

    function RENDER_DIAGNOSTICS(items)
    {
        DIAG_LIST.innerHTML = '';
        if (!items || items.length === 0)
        {
            const empty = document.createElement('li');
            empty.className = 'diag-empty';
            empty.textContent = 'No errors or warnings.';
            DIAG_LIST.appendChild(empty);
            return;
        }
        for (let i = 0; i < items.length; i = i + 1)
        {
            const d = items[i];
            const li = document.createElement('li');
            if (d.severity === 'warning')
            {
                li.className = 'diag-item warning';
            }
            else
            {
                li.className = 'diag-item';
            }
            let prefix = '';
            if (d.code)
            {
                prefix = '[' + d.code + '] ';
            }
            li.textContent = prefix + d.message;
            if (d.uri)
            {
                li.setAttribute('data-uri', d.uri);
                li.setAttribute('data-line', String(d.line || 0));
                li.setAttribute('data-col', String(d.col || 0));
                li.addEventListener('click', HANDLE_DIAG_CLICK);
            }
            DIAG_LIST.appendChild(li);
        }
    }

    function HANDLE_MESSAGE(event)
    {
        const msg = event.data;
        if (!msg || !msg.type)
        {
            return;
        }
        if (msg.type === 'state')
        {
            AUTO_COMPILE_CHK.checked = Boolean(msg.settings.autoCompile);
            OPTIMIZER_CHK.checked = Boolean(msg.settings.optimizerEnabled);
            RUNS_INPUT.value = String(msg.settings.optimizerRuns);
            VIA_IR_CHK.checked = Boolean(msg.settings.viaIR);
            APPEND_CBOR_CHK.checked = Boolean(msg.settings.appendCBORMetadata);
            IPFS_HASH_CHK.checked = Boolean(msg.settings.useIpfsHash);
            EVM_SELECT.value = msg.settings.evmVersion || 'auto';
            if (msg.versions)
            {
                RENDER_VERSIONS(msg.versions, msg.settings.compilerVersion || 'auto');
            }
            ACTIVE_LABEL.textContent = 'Active: ' + (msg.activeCompiler || 'pending…');
            OK_BADGE.textContent = msg.statusText || 'Ready';
            ERR_BADGE.textContent = String(msg.errorCount || 0) + ' errors';
            WARN_BADGE.textContent = String(msg.warningCount || 0) + ' warnings';
            isCompiling = Boolean(msg.compiling);
            compileFailed = Boolean(msg.compileFailed);
            workspaceTrusted = Boolean(msg.workspaceTrusted);
            RENDER_CONTRACTS(msg.contracts);
            UPDATE_DEPLOY_BUTTON();
            RENDER_DIAGNOSTICS(msg.diagnostics);
        }
        else if (msg.type === 'deploymentArtifact')
        {
            void HANDLE_DEPLOYMENT_ARTIFACT(msg);
        }
        else if (msg.type === 'deploymentError')
        {
            SHOW_DEPLOYMENT_ERROR(msg.message || 'Unable to prepare deployment.');
        }
    }

    COMPILER_SELECT.addEventListener('change', function ()
    {
        POST_SETTING('compilerVersion', COMPILER_SELECT.value);
    });
    REFRESH_BTN.addEventListener('click', function ()
    {
        VSCODE.postMessage({ type: 'refreshVersions' });
    });
    AUTO_COMPILE_CHK.addEventListener('change', function ()
    {
        POST_SETTING('autoCompile', AUTO_COMPILE_CHK.checked);
    });
    OPTIMIZER_CHK.addEventListener('change', function ()
    {
        POST_SETTING('optimizerEnabled', OPTIMIZER_CHK.checked);
    });
    RUNS_INPUT.addEventListener('change', function ()
    {
        POST_SETTING('optimizerRuns', Number(RUNS_INPUT.value || '200'));
    });
    VIA_IR_CHK.addEventListener('change', function ()
    {
        POST_SETTING('viaIR', VIA_IR_CHK.checked);
    });
    APPEND_CBOR_CHK.addEventListener('change', function ()
    {
        POST_SETTING('appendCBORMetadata', APPEND_CBOR_CHK.checked);
    });
    IPFS_HASH_CHK.addEventListener('change', function ()
    {
        POST_SETTING('bytecodeHash', IPFS_HASH_CHK.checked ? 'ipfs' : 'none');
    });
    EVM_SELECT.addEventListener('change', function ()
    {
        POST_SETTING('evmVersion', EVM_SELECT.value);
    });
    COMPILE_BTN.addEventListener('click', function ()
    {
        VSCODE.postMessage({ type: 'compileActive' });
    });
    COPY_ABI_BTN.addEventListener('click', function ()
    {
        VSCODE.postMessage({ type: 'copyAbi', contractId: CONTRACT_SELECT.value });
    });
    COPY_BYTECODE_BTN.addEventListener('click', function ()
    {
        VSCODE.postMessage({ type: 'copyBytecode', contractId: CONTRACT_SELECT.value });
    });
    COPY_RUNTIME_BTN.addEventListener('click', function ()
    {
        VSCODE.postMessage({ type: 'copyRuntime', contractId: CONTRACT_SELECT.value });
    });
    FLATTEN_BTN.addEventListener('click', function ()
    {
        VSCODE.postMessage({ type: 'flattenActive' });
    });
    CONTRACT_SELECT.addEventListener('change', function ()
    {
        DEPLOY_RESULT.hidden = true;
        DEPLOY_RESULT.textContent = '';
        UPDATE_DEPLOY_BUTTON();
    });
    DEPLOY_BTN.addEventListener('click', function ()
    {
        if (pendingDeployment || DEPLOY_BTN.disabled)
        {
            return;
        }
        try
        {
            const args = DEPLOYMENT.PARSE_CONSTRUCTOR_ARGS(DEPLOY_ARGS.value);
            pendingDeployment = { contractId: CONTRACT_SELECT.value, args: args };
            DEPLOY_RESULT.hidden = true;
            DEPLOY_RESULT.textContent = '';
            DEPLOY_STATUS.textContent = 'Preparing deployment…';
            UPDATE_DEPLOY_BUTTON();
            VSCODE.postMessage({
                type: 'requestDeploymentArtifact',
                contractId: pendingDeployment.contractId
            });
        }
        catch (err)
        {
            SHOW_DEPLOYMENT_ERROR(err && err.message ? err.message : String(err));
        }
    });

    window.addEventListener('message', HANDLE_MESSAGE);
    VSCODE.postMessage({ type: 'ready' });
}());
