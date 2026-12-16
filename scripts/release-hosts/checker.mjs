// Standalone: copy this directory to an isolated machine and use that
// distribution's Node/npm. No source workspace or LS build required.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { verifyCorpus } from './corpus.mjs';
import { archive, checkerInputs, connectMcp, inspect, install, npm, read, sha, verifyRuntime, write } from './install.mjs';

const { values, positionals: [file, hash, version, output] } = parseArgs({
  allowPositionals: true, options: {
    layout: { type: 'string', default: 'local' },
    offline: { type: 'boolean' }, reference: { type: 'string' },
    'check-guidance': { type: 'boolean' },
  },
});
const { layout, offline } = values;
assert.ok(['local', 'sidecar', 'dual', 'negative'].includes(layout));
const seven = ['7.0.2', '7.1.1-rc'].includes(version);
if (seven) assert.notEqual(layout, 'local');
else if (layout === 'negative') assert.equal(version, '5.8.3');
else assert.ok(/^([56])\.\d+\.\d+$/.test(version) && ['local', 'sidecar'].includes(layout));
assert.ok(output && !existsSync(output), 'Provide a fresh receipt path');
const artifact = archive(file, hash);
const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'aurelia host-')));
const app = path.join(base, 'app');
const tools = layout === 'sidecar' ? path.join(base, 'tools') : app;
const host = { platform: process.platform, arch: process.arch, release: os.release(), node: process.version,
  binary: sha(process.execPath), npm: npm(base, ['--version']).stdout.trim() };
const receipt = { host, layout, version, artifact, app, tools, checks: {} };
const record = (key, value) => { receipt.checks[key] = value; };
const make = (dir, dependencies) => {
  mkdirSync(dir, { recursive: true });
  write(path.join(dir, 'package.json'), { name: 'checker-case', private: true, type: 'module', dependencies });
};
const save = (relative, text) => writeFileSync(path.join(app, relative), text);
const dependency = { '@aurelia-ls/mcp': artifact.specifier };
const run = args => spawnSync(process.execPath, args, { cwd: app, windowsHide: true, encoding: 'utf8', timeout: 45_000 });

function negative() {
  make(app, { ...dependency, typescript: version });
  const entry = path.join(app, 'node_modules/@aurelia-ls/mcp/au-mcp.js');
  const absent = run([entry]);
  assert.notEqual(absent.status, 0);
  assert.match(absent.stderr, /MODULE_NOT_FOUND/);
  record('entry-absent', absent.status);
  const direct = npm(app, ['install', '--ignore-scripts', '--no-fund', '--no-audit',
    offline ? '--offline' : '--prefer-offline']);
  assert.notEqual(direct.status, 0);
  assert.match(direct.stderr, /ERESOLVE/);
  assert.match(direct.stderr, /typescript@">=5\.9 <7"/);
  assert.ok(!existsSync(entry));
  record('peer-refused', { status: direct.status, required: '>=5.9 <7', reason: 'ERESOLVE' });
  make(app, dependency);
  install(app, offline, ['--omit=peer']);
  assert.equal(read(path.join(app, 'package-lock.json')).packages['node_modules/@aurelia-ls/mcp'].integrity, artifact.integrity);
  assert.ok(existsSync(entry) && !existsSync(path.join(app, 'node_modules/typescript')));
  receipt.runtime = verifyRuntime(path.dirname(entry), artifact);
  const omitted = run([entry]);
  assert.match(omitted.stderr, /Cannot find (?:package|module) 'typescript'/);
  assert.notEqual(omitted.status, 0);
  assert.equal(omitted.stdout, '');
  record('checker-absent', { status: omitted.status, entry: sha(entry) });
  if (values['check-guidance']) {
    // Reproduce the runtime lookup after a warning-only install without
    // bypassing npm's direct peer check or changing the installed package.
    make(base, { typescript: version });
    install(base, offline);
    const local = createRequire(entry);
    const manifest = local.resolve('typescript/package.json');
    assert.equal(realpathSync(manifest), realpathSync(path.join(base, 'node_modules/typescript/package.json')));
    assert.equal(read(manifest).version, version);
    const ts = local('typescript');
    const hasCompiler = typeof ts.createProgram === 'function';
    record('parent-checker', { manifest, version: ts.version, hasCompiler });
    // Both sides violate the peer contract, but only the below-floor
    // compiler has a usable createProgram. Test the actual resolution.
    assert.equal(ts.version, version);
    assert.equal(hasCompiler, !seven);
    const refused = {};
    for (const name of ['au-mcp.js', 'au-query.js']) {
      const bin = path.join(path.dirname(entry), name);
      for (const flags of [[], ['--expert']]) {
        const result = run([bin, ...flags]);
        refused[[name, ...flags].join(' ')] = {
          entry: sha(bin), status: result.status, stdoutBytes: Buffer.byteLength(result.stdout), message: result.stderr.trim(),
        };
      }
    }
    record('unsupported-api', refused);
    assert.equal(Object.keys(refused).length, 4, 'Expected both launchers in both modes');
    for (const [command, result] of Object.entries(refused)) {
      assert.equal(result.status, 1, command + ': ' + result.message);
      assert.equal(result.stdoutBytes, 0, command);
      assert.match(result.message, /TypeScript compiler API \(>=5\.9 <7\)/);
      assert.match(result.message, /TypeScript 6 in a separate tools directory/);
      assert.doesNotMatch(result.message, /TypeError|at file:|node_modules/);
    }
  }
}

const valid = '<template>🚢 <span>${greeting}</span> <b>${delivery.label}</b></template>\r\n';
const typo = valid.replace('greeting', 'greting');
const options = { module: 'ESNext', moduleResolution: 'Bundler', target: 'ES2022',
  strict: true, types: [], skipLibCheck: true, noEmit: true,
  paths: { '@delivery': ['./src/override', './src/default'] } };
const code = `import Aurelia, { customElement } from 'aurelia';
import type { Delivery } from '@delivery';
import template from './app.html';
@customElement({ name: 'app-root', template })
export class App {
  greeting = 'Hello';
  declare delivery: Delivery;
}
void Aurelia.app({ host: document.body, component: App }).start();
`;

async function supported() {
  const clientDeps = layout === 'dual'
    ? { typescript: 'npm:@typescript/typescript6@6.0.2', '@typescript/native': 'npm:typescript@' + version }
    : { typescript: version };
  make(app, { ...clientDeps, aurelia: '2.0.0-rc.2', ...(tools === app ? dependency : {}) });
  mkdirSync(path.join(app, 'src'));
  save('src/app.ts', code);
  save('src/app.html', typo);
  save('src/default.ts', 'export interface Delivery { label: string }\n');
  save('src/views.d.ts', "declare module '*.html' { const text: string; export default text; }\n");
  // Neither mapping candidate is a root. --listFilesOnly then independently
  // reveals which module was actually admitted via the import.
  write(path.join(app, 'tsconfig.json'), { compilerOptions: options, files: ['src/app.ts', 'src/views.d.ts'] });
  if (tools !== app) make(tools, { ...dependency, typescript: '6.0.3' });
  install(tools, offline);
  const installed = receipt.installed = inspect(tools, artifact);
  if (layout === 'dual') {
    // The pinned compatibility package advertises 6.0.2 while exporting
    // the 6.0.3 compiler API. Neither identifies the separate native CLI.
    const alias = read(installed.checker);
    const native = read(path.join(app, 'node_modules/@typescript/native/package.json'));
    assert.equal(alias.name, '@typescript/typescript6');
    assert.equal(alias.version, '6.0.2');
    assert.equal(installed.analyzer, '6.0.3');
    assert.equal(native.name, 'typescript');
    assert.equal(native.version, version);
    record('compatibility-alias', { package: alias.name, manifest: alias.version, api: installed.analyzer, native: native.version });
  }
  if (values.reference) receipt.corpus = verifyCorpus(installed.pkg, read(values.reference));
  const hosts = await connectMcp(installed, tools, artifact);
  receipt.menus = hosts.menus;
  const { expert: connection, tasks } = hosts;
  const query = async (queryKind, sourceFilePath, size = 50) => {
    const reply = await connection.call('aurelia_app_query', {
      workspaceRoot: app, queryKind, sourceFilePath, page: { size },
    });
    assert.ok(!reply.isError, reply.content[0]?.text);
    assert.ok(reply.structuredContent?.value);
    const result = reply.structuredContent.value;
    assert.equal(result.result, 'answered', result.summary);
    if (values['check-guidance']) {
      const { typeScript: env, displayText } = result.value;
      const line = displayText.split('\n').find(row => row.startsWith('TypeScript:'));
      assert.ok(line?.includes('analyzer=' + env.analyzer.version), displayText);
      assert.ok(line.includes('workspace=' + (env.workspace?.version ?? 'not-found')), displayText);
      assert.ok(line.includes('relation=' + env.versionRelation), displayText);
      assert.ok(reply.content.some(item => item.type === 'text' && item.text.includes(line)), queryKind);
      assert.doesNotMatch(displayText, /align the MCP install|prefer a project-local MCP install|same priority as tsc/);
      if (env.versionRelation === 'different-version') {
        assert.match(line, /workspace manifest/);
        assert.match(line, /app's build/);
      } else {
        assert.doesNotMatch(line, /before editing/);
      }
      (receipt.guidance ??= {})[queryKind] = line;
    }
    return result.value;
  };
  async function diagnostics(phase, html, expected) {
    save('src/app.html', html);
    const result = await query('app-diagnostics', 'src/app.html');
    const rows = result.rows.map(row => ({ kind: row.diagnosticKind, path: row.source.path, start: row.source.start, end: row.source.end }));
    record(phase, rows);
    // The raw app query retains the TS projection of a missing typed
    // submember as well as the Aurelia fact. This is not a Problems count.
    const kinds = ['missing-expression-member'];
    if (expected.length && expected[0] !== 'greting') kinds.push('template-expression-typescript-diagnostic');
    assert.deepEqual(rows, expected.flatMap(token => kinds.map(kind => ({
      kind, path: 'src/app.html', start: html.indexOf(token), end: html.indexOf(token) + token.length,
    }))));
    if (tasks) {
      const { answer, value } = await tasks.task('aurelia_check', { workspaceRoot: app, filePath: 'src/app.html' });
      assert.equal(answer.page.exhausted, true);
      assert.deepEqual(value.rows.map(row => ({ kind: row.diagnosticKind, path: row.source.path,
        start: row.source.start, end: row.source.end })), rows);
      assert.deepEqual(value.typeScript, result.typeScript);
      assert.deepEqual(value.projectCheckCall, { name: 'aurelia_check',
        arguments: { workspaceRoot: app, projectKey: value.projectKey } });
    }
  }
  const cli = path.join(app, 'node_modules', layout === 'dual' ? '@typescript/native' : 'typescript', 'bin/tsc');
  const compile = (...extra) => run([cli, '--pretty', 'false', '--noEmit', ...extra]);
  try {
    const docs = await (tasks ?? connection).answer(tasks ? 'aurelia_find_guidance' : 'aurelia_docs_search',
      { query: 'route parameters loading', page: { size: 5 } });
    const item = docs.items.find(row => row.documentPath === 'router/route-parameters.md');
    assert.ok(item);
    const section = await (tasks ?? connection).answer(tasks ? 'aurelia_read_guidance' : 'aurelia_docs_fetch', {
      documentPath: item.documentPath, sectionAnchor: item.sectionAnchor, maxChars: 4000,
    });
    assert.equal(section.mode, 'section');
    assert.equal(section.documentPath, item.documentPath);
    const body = section.sections[0];
    assert.equal(body.sectionAnchor, item.sectionAnchor);
    assert.match(body.prose, /Nested routes.*parent and child IDs/);
    assert.ok(body.codeFences.some(fence => fence.code.includes('getRouteParameters')));
    record('bundled-docs', { tools: (tasks ?? connection).menu.length, document: item.documentPath, anchor: item.sectionAnchor,
      lines: [body.startLine, body.endLine] });
    if (tools !== app) {
      const missing = await query('typescript-diagnostics', 'src/app.ts');
      record('missing-packages', { typeScript: missing.typeScript, codes: missing.rows.map(row => row.code) });
      assert.equal(missing.typeScript.versionRelation, 'workspace-not-found');
      assert.ok(missing.rows.some(row => row.code === 2307 && row.message.includes('aurelia')));
      await diagnostics('independent-typo', typo, ['greting']);
      install(app, offline);
    }
    const announced = run([cli, '--version']);
    assert.equal(announced.stdout.trim(), 'Version ' + version, announced.stderr);
    const ok = compile();
    assert.equal(ok.status, 0, ok.stdout + ok.stderr);
    const types = await query('typescript-diagnostics', 'src/app.ts');
    const env = types.typeScript;
    record('identity', { compiler: announced.stdout.trim(), cli: sha(cli), analyzerApi: installed.analyzer, typeScript: env });
    assert.deepEqual(types.rows, []);
    assert.equal(env.analyzer.version, installed.analyzer);
    assert.equal(realpathSync(env.analyzer.packageJsonPath), installed.checker);
    assert.equal(realpathSync(env.workspace.packageJsonPath), realpathSync(path.join(app, 'node_modules/typescript/package.json')));
    assert.equal(env.workspace.version, layout === 'dual' ? '6.0.2' : version);
    assert.equal(env.versionRelation, layout === 'local' ? 'same-package'
      : installed.analyzer === env.workspace.version ? 'same-version-different-package' : 'different-version');
    if (tasks) {
      const { value, text } = await tasks.task('aurelia_check', { workspaceRoot: app, view: 'summary' });
      assert.deepEqual(value.typeScript, env);
      assert.ok(value.totalDiagnosticRows > 0 && value.groups.length > 0, 'Saved typo absent from project summary');
      assert.deepEqual(value.rowsCall, { name: 'aurelia_check', arguments: { workspaceRoot: app, projectKey: value.projectKey } });
      const line = text.split('\n').find(row => row.startsWith('TypeScript:'));
      assert.ok(line?.includes('analyzer=' + env.analyzer.version) && line.includes('workspace=' + env.workspace.version)
        && line.includes('relation=' + env.versionRelation), text);
      if (values['check-guidance']) assert.equal(line, receipt.guidance['typescript-diagnostics']);
      record('default-summary', { projectKey: value.projectKey, total: value.totalDiagnosticRows, checker: line });
    }
    if (values['check-guidance']) await query('typescript-diagnostic-summary', 'src/app.ts');
    await diagnostics('installed-typo', typo, ['greting']);
    await diagnostics('repaired', valid, []);
    if (layout !== 'local') {
      const modules = () => compile('--listFilesOnly').stdout.split(/\r?\n/).filter(f => /[\\/]src[\\/](default|override)\.ts$/.test(f))
        .map(f => path.basename(f));
      assert.deepEqual(modules(), ['default.ts']);
      save('src/override.ts', 'export interface Delivery { title: string }\n');
      assert.deepEqual(modules(), ['override.ts']);
      await diagnostics('mapped-replacement', valid, ['label']);
      unlinkSync(path.join(app, 'src/override.ts'));
      assert.deepEqual(modules(), ['default.ts']);
      await diagnostics('mapped-restoration', valid, []);
    }
    if (seven) {
      // Exercise the real CLIs, not an analyzer's report about a package.
      const flags = ['--baseUrl', '.', '--ignoreDeprecations', '6.0'];
      const removed = compile(...flags);
      assert.notEqual(removed.status, 0);
      assert.match(removed.stdout, /TS5102: Option 'baseUrl' has been removed/);
      const js = path.join(tools, 'node_modules/typescript/bin', layout === 'dual' ? 'tsc6' : 'tsc');
      const allowed = run([js, '--noEmit', ...flags]);
      assert.equal(allowed.status, 0, allowed.stdout + allowed.stderr);
      record('baseUrl', { native: 5102, checker: allowed.status });
      const rename = await connection.answer('aurelia_app_query', {
        workspaceRoot: app, queryKind: 'template-rename-from-typescript',
        cursor: { filePath: 'src/app.ts', line: 5, character: 4 }, newName: 'welcome',
      });
      assert.equal(rename.value.status, 'available');
      const edits = rename.value.edits.map(({ source, oldText, newText }) =>
        [source.path, source.start, source.end, oldText, newText]);
      assert.deepEqual(edits, [['src/app.html', valid], ['src/app.ts', code]].map(([file, source]) =>
        [file, source.indexOf('greeting'), source.indexOf('greeting') + 8, 'greeting', 'welcome']));
      if (tasks) {
        const { value } = await tasks.task('aurelia_rename', {
          workspaceRoot: app, filePath: 'src/app.ts', line: 5, character: 4, newName: 'welcome',
        });
        assert.equal(value.status, 'available');
        assert.equal(value.editCount, edits.length);
        assert.deepEqual(value.edits, rename.value.edits);
      }
      record('rename', edits);
      const html = valid.replace('delivery.label', 'choice.nativeOnly');
      const source = code.replace('declare delivery: Delivery;', 'declare choice: Choice;') +
        'type Head<T extends string> = T extends `${infer First}${infer Rest}` ? First : never;\n' +
        "type Choice = Head<'😀 lamp'> extends '😀' ? { nativeOnly: string } : { checkerOnly: string };\n" +
        "export const witness: Head<'😀 lamp'> = '😀';\n";
      for (const [phase, image] of [['unicode', source], ['ascii', source.replaceAll('😀', 'A')], ['reverted', source]]) {
        save('src/app.ts', image);
        const native = compile();
        const api = await query('typescript-diagnostics', 'src/app.ts');
        record(phase, { native: native.status, analyzer: api.rows.map(row => row.code) });
        assert.equal(native.status, 0, native.stdout + native.stderr);
        assert.deepEqual(api.rows.map(row => row.code), phase === 'ascii' ? [] : [2322]);
        if (values['check-guidance'] && phase === 'unicode') {
          // The published setup instructions ask for this page to identify
          // the checker. A zero-sized page must not hide a nonzero error total.
          const setup = await query('typescript-diagnostic-summary', 'src/app.ts', 0);
          assert.equal(setup.totalDiagnosticRows, 1);
          assert.deepEqual(setup.rows, []);
          assert.match(setup.displayText, /covering 0 of 1/);
          assert.match(setup.displayText, /Severity \(all diagnostic rows\): error=1/);
          assert.doesNotMatch(setup.displayText, /Clusters:/);
          record('setup-summary', setup.displayText);
        }
        await diagnostics(phase + '-view', html, phase === 'ascii' ? [] : ['nativeOnly']);
        if (phase === 'unicode') receipt.inputs = checkerInputs(app, layout);
        if (phase === 'reverted') assert.deepEqual(checkerInputs(app, layout), receipt.inputs);
      }
    }
  } finally { await hosts.close(); }
}

try {
  if (layout === 'negative') negative();
  else await supported();
  receipt.verified = true;
} finally {
  write(output, receipt);
  console.log(JSON.stringify({ node: host.node, platform: host.platform, layout, version, verified: !!receipt.verified, output }));
}
