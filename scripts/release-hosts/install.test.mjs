import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { Dirent, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { archive, checkerInputs, connectMcp, filesUnder, sha, taskResult, verifyMenu, verifyRuntime } from './install.mjs';

test('release inventories keep deduplicated regular files but refuse real links', t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dedup fixture-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, 'installed');
  mkdirSync(root);
  writeFileSync(path.join(root, 'payload.js'), 'content');
  t.mock.method(Dirent.prototype, 'isFile', () => false);
  t.mock.method(Dirent.prototype, 'isSymbolicLink', () => true);
  assert.deepEqual(filesUnder(root), ['payload.js']);
  const outside = path.join(dir, 'outside');
  mkdirSync(outside);
  symlinkSync(outside, path.join(root, 'redirect'), 'junction');
  assert.throws(() => filesUnder(root), /Unexpected link or non-file: redirect/);
});

test('same server name is not evidence of its mode; reject mixed, old and missing tools', () => {
  const tasks = ['map', 'explain', 'check', 'rename', 'framework', 'migration', 'find_guidance', 'read_guidance']
    .map(name => ({ name: 'aurelia_' + name }));
  const queries = [{ name: 'aurelia_app_query' }, { name: 'aurelia_workspace_overview' }];
  verifyMenu(tasks, 'tasks');
  verifyMenu(queries, 'expert');
  verifyMenu(queries, 'published');
  assert.throws(() => verifyMenu(queries, 'tasks'));
  assert.throws(() => verifyMenu(tasks, 'expert'));
  assert.throws(() => verifyMenu([...queries, ...tasks], 'expert'));
  assert.throws(() => verifyMenu([...tasks, ...queries], 'tasks'));
  assert.throws(() => verifyMenu(tasks.slice(1), 'tasks'));
  assert.throws(() => verifyMenu(queries.slice(0, 1), 'expert'));
});

test('reject a picker, wrong file, tool error or missing delivery channel as a clean saved check', () => {
  const workspaceRoot = path.resolve('two apps');
  const args = { workspaceRoot, projectKey: 'beta', filePath: 'beta/app.html' };
  const clean = { projectKey: 'beta', filePath: path.join(workspaceRoot, 'beta/app.html'),
    templateScope: { request: 'template-file', representation: 'represented', representedFiles: 1 }, typeScript: {}, rows: [] };
  const read = (value, extra) => taskResult('aurelia_check', args, {
    content: [{ type: 'text', text: 'Checked' }],
    structuredContent: { tool: 'aurelia_check', workspaceRoot, value: { result: 'answered', coverage: 'complete', value } }, ...extra,
  });
  assert.deepEqual(read(clean).value.rows, []);
  assert.throws(() => read({ choices: [{ projectKey: 'alpha' }] }));
  assert.throws(() => read({ ...clean, projectKey: 'alpha' }));
  assert.throws(() => read({ ...clean, templateScope: { ...clean.templateScope, representation: 'unrepresented' } }));
  assert.throws(() => read({ ...clean, templateScope: { ...clean.templateScope, representedFiles: 0 } }));
  assert.throws(() => read({ ...clean, filePath: path.join(workspaceRoot, 'alpha/app.html') }));
  assert.throws(() => read(clean, { isError: true }));
  assert.throws(() => read(clean, { content: [] }));
  assert.throws(() => read(clean, { structuredContent: null }));
});

test('the installed launchers alone cannot vouch for a changed shared chunk or archive', async t => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'host payload-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const pkg = path.join(dir, 'package');
  mkdirSync(pkg);
  const write = name => writeFileSync(path.join(pkg, name), name);
  for (const name of ['package.json', 'au-mcp.js', 'au-query.js', 'au-core-ABC.js']) write(name);
  const file = path.join(dir, 'runtime.tar');
  execFileSync('tar', ['-cf', 'runtime.tar', 'package'], { cwd: dir, windowsHide: true });
  const artifact = archive(file, sha(file));
  assert.equal(verifyRuntime(pkg, artifact)['au-core-ABC.js'], sha(path.join(pkg, 'au-core-ABC.js')));
  await assert.rejects(connectMcp({ archive: 'other' }, dir, artifact), /does not match/);
  writeFileSync(path.join(pkg, 'au-core-ABC.js'), 'other implementation');
  assert.throws(() => verifyRuntime(pkg, artifact), /Installed bytes differ: au-core-ABC/);
  write('au-core-ABC.js');
  write('au-core-STALE.js');
  assert.throws(() => verifyRuntime(pkg, artifact));
  execFileSync('tar', ['-cf', 'runtime.tar', 'package'], { cwd: dir, windowsHide: true });
  assert.throws(() => verifyRuntime(pkg, artifact), /Changed MCP archive/);
});

test('checker handoff binds same-length changes, mapped source additions and config changes', t => {
  const app = mkdtempSync(path.join(tmpdir(), 'checker fixture-'));
  t.after(() => rmSync(app, { recursive: true, force: true }));
  const put = (file, value = file) => {
    mkdirSync(path.dirname(path.join(app, file)), { recursive: true });
    writeFileSync(path.join(app, file), value);
  };
  for (const file of ['package.json', 'package-lock.json', 'tsconfig.json', 'node_modules/typescript/package.json',
    'node_modules/typescript/bin/tsc', 'node_modules/@typescript/native/bin/tsc', 'src/app.ts', 'src/app.html']) put(file);
  const expected = checkerInputs(app, 'sidecar');
  assert.notDeepEqual(checkerInputs(app, 'dual'), expected);
  for (const file of ['src/app.ts', 'src/app.html', 'tsconfig.json', 'node_modules/typescript/package.json']) {
    put(file, file.toUpperCase());
    assert.notDeepEqual(checkerInputs(app, 'sidecar'), expected);
    put(file);
    assert.deepEqual(checkerInputs(app, 'sidecar'), expected);
  }
  put('src/override.ts');
  assert.notDeepEqual(checkerInputs(app, 'sidecar'), expected);
});
