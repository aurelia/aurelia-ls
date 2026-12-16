import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { taskResult, verifyMenu, verifyRuntime } from './install.mjs';

test('same server name is not evidence of its mode; reject mixed, old and missing tools', () => {
  const tasks = ['map', 'explain', 'check', 'rename', 'framework', 'migration', 'find_guidance', 'read_guidance']
    .map(name => ({ name: 'aurelia_' + name }));
  const queries = [{ name: 'aurelia_app_query' }];
  verifyMenu(tasks, 'tasks');
  verifyMenu(queries, 'expert');
  verifyMenu(queries, 'published');
  assert.throws(() => verifyMenu(queries, 'tasks'));
  assert.throws(() => verifyMenu(tasks, 'expert'));
  assert.throws(() => verifyMenu([...queries, ...tasks], 'expert'));
  assert.throws(() => verifyMenu([...tasks, ...queries], 'tasks'));
  assert.throws(() => verifyMenu(tasks.slice(1), 'tasks'));
});

test('reject a picker, wrong file, tool error or missing delivery channel as a clean saved check', () => {
  const workspaceRoot = path.resolve('two apps');
  const args = { workspaceRoot, projectKey: 'beta', filePath: 'beta/app.html' };
  const clean = { projectKey: 'beta', filePath: path.join(workspaceRoot, 'beta/app.html'),
    templateScope: {}, typeScript: {}, rows: [] };
  const read = (value, extra) => taskResult('aurelia_check', args, {
    content: [{ type: 'text', text: 'Checked' }],
    structuredContent: { tool: 'aurelia_check', workspaceRoot, value: { result: 'answered', value } }, ...extra,
  });
  assert.deepEqual(read(clean).value.rows, []);
  assert.throws(() => read({ choices: [{ projectKey: 'alpha' }] }));
  assert.throws(() => read({ ...clean, projectKey: 'alpha' }));
  assert.throws(() => read({ ...clean, filePath: path.join(workspaceRoot, 'alpha/app.html') }));
  assert.throws(() => read(clean, { isError: true }));
  assert.throws(() => read(clean, { content: [] }));
  assert.throws(() => read(clean, { structuredContent: null }));
});

test('the installed launchers alone cannot vouch for a changed shared chunk', t => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'host payload-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const pkg = path.join(dir, 'package');
  mkdirSync(pkg);
  const write = name => writeFileSync(path.join(pkg, name), name);
  for (const name of ['package.json', 'au-mcp.js', 'au-query.js', 'au-core-ABC.js']) write(name);
  const artifact = { file: path.join(dir, 'runtime.tar') };
  execFileSync('tar', ['-cf', 'runtime.tar', 'package'], { cwd: dir, windowsHide: true });
  verifyRuntime(pkg, artifact);
  writeFileSync(path.join(pkg, 'au-core-ABC.js'), 'other implementation');
  assert.throws(() => verifyRuntime(pkg, artifact), /Installed bytes differ: au-core-ABC/);
  write('au-core-ABC.js');
  write('au-core-STALE.js');
  assert.throws(() => verifyRuntime(pkg, artifact));
});
