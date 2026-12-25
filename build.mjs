import fs from 'node:fs';
import path from 'node:path';
import { build as BUILD } from 'esbuild';

const ROOT = process.cwd();
const ENTRY = 'src/extension.js';
const TARGETS = ['desktop', 'web'];
const MODULES = new Map();

function NORMALIZE_ID(value)
{
    return value.split(path.sep).join('/');
}

function RESOLVE_LOCAL(fromId, specifier)
{
    const base = path.resolve(ROOT, path.dirname(fromId), specifier);
    const candidates = [base, base + '.js', path.join(base, 'index.js')];
    for (const candidate of candidates)
    {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile())
        {
            return NORMALIZE_ID(path.relative(ROOT, candidate));
        }
    }
    throw new Error('Cannot resolve ' + specifier + ' from ' + fromId);
}

function LOAD_MODULE(id)
{
    if (MODULES.has(id)) return;
    const absolute = path.join(ROOT, id);
    let source = fs.readFileSync(absolute, 'utf8');
    const dependencies = [];
    source = source.replace(/require\((['"])(\.{1,2}\/[^'"]+)\1\)/g, function (_match, _quote, specifier)
    {
        const resolved = RESOLVE_LOCAL(id, specifier);
        dependencies.push(resolved);
        return '__require(' + JSON.stringify(resolved) + ')';
    });
    MODULES.set(id, source);
    for (const dependency of dependencies) LOAD_MODULE(dependency);
}

function BUILD_TARGET(target)
{
    MODULES.clear();
    LOAD_MODULE(ENTRY);
    const moduleEntries = [];
    for (const [id, source] of MODULES.entries())
    {
        moduleEntries.push(JSON.stringify(id) + ': function(module, exports, __require) {\n' + source + '\n}');
    }
    const output = [
        "'use strict';",
        '(function () {',
        'const __modules = {',
        moduleEntries.join(',\n'),
        '};',
        'const __cache = Object.create(null);',
        'function __require(id) {',
        '  if (__cache[id]) return __cache[id].exports;',
        '  const factory = __modules[id];',
        '  if (!factory) throw new Error("Cannot find bundled module: " + id);',
        '  const module = { exports: {} };',
        '  __cache[id] = module;',
        '  factory(module, module.exports, __require);',
        '  return module.exports;',
        '}',
        'module.exports = __require(' + JSON.stringify(ENTRY) + ');',
        '})();',
        ''
    ].join('\n');

    const outDir = path.join(ROOT, 'dist', target);
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, 'extension.js'), output);
    console.log('Built ' + target + ': ' + MODULES.size + ' bundled modules');
}

for (const target of TARGETS) BUILD_TARGET(target);

await BUILD({
    entryPoints: [path.join(ROOT, 'webview', 'panel.js')],
    outfile: path.join(ROOT, 'webview', 'panel.bundle.js'),
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: 'es2020',
    minify: true,
    legalComments: 'inline'
});
