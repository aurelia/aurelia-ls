import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { digest, write } from './install.mjs';
import { inspectEditor } from './lsp.mjs';

test('a matching server alone cannot qualify a mixed or stale VSIX installation', async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'editor payload-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const extension = path.join(dir, 'installed');
  const manifest = { publisher: 'AureliaEffect', name: 'aurelia-2', version: '0.5.5',
    main: './dist/extension.cjs', activationEvents: ['onLanguage:html'] };
  const files = {
    'package.json': JSON.stringify(manifest),
    'dist/extension.cjs': 'client',
    'dist/server/main.cjs': 'server',
    'dist/node_modules/typescript/package.json': '{"main":"lib/typescript.js"}',
    'dist/node_modules/typescript/lib/typescript.js': 'exports.version = "fixture";',
    'dist/node_modules/typescript/lib/lib.es5.d.ts': 'interface Array<T> {}',
    'dist/schemas/config.json': '{}',
  };
  const JSZip = createRequire(new URL('../../packages/vscode/package.json', import.meta.url))('jszip');
  const zip = new JSZip();
  const entries = [];
  for (const [file, value] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(extension, file)), { recursive: true });
    writeFileSync(path.join(extension, file), value);
    zip.file('extension/' + file, value);
    entries.push({ path: 'extension/' + file, sha256: digest(value) });
  }
  const bytes = await zip.generateAsync({ type: 'nodebuffer' });
  const artifactPath = path.join(dir, 'test.vsix');
  writeFileSync(artifactPath, bytes);
  const receipt = path.join(dir, 'editor.json');
  write(receipt, { artifactPath, extension, rev: '0'.repeat(40), version: '1.151.0', inspection: {
    entries, identity: { ...manifest, id: 'AureliaEffect.aurelia-2' }, artifactSha256: digest(bytes),
  } });
  const pkg = path.join(extension, 'package.json');
  write(pkg, { ...manifest, __metadata: { installedTimestamp: 1234 } });
  const editor = await inspectEditor(receipt);
  assert.equal(editor.clientSha256, digest('client'));
  assert.equal(editor.installedFiles, entries.length);
  // Authenticate a relocated physical copy without changing the historical receipt.
  const relocated = path.join(realpathSync(dir), 'new root', 'installed');
  cpSync(extension, relocated, { recursive: true });
  const moved = await inspectEditor(receipt, { installedExtension: relocated });
  assert.deepEqual(moved, { ...editor, server: path.join(relocated, 'dist/server/main.cjs') });
  await assert.rejects(inspectEditor(receipt, { installedExtension: path.dirname(relocated) }), /Installation name changed/);
  writeFileSync(path.join(relocated, 'dist/extension.cjs'), 'stale');
  await assert.rejects(inspectEditor(receipt, { installedExtension: relocated }), /extension\.cjs/);
  const alias = path.join(dir, 'alias');
  symlinkSync(extension, alias, 'junction');
  await assert.rejects(inspectEditor(receipt, { installedExtension: alias }), /physical installation/);
  write(pkg, { ...manifest, activationEvents: [] });
  await assert.rejects(inspectEditor(receipt), /manifest differs/);
  write(pkg, manifest);
  for (const file of ['dist/extension.cjs', 'dist/node_modules/typescript/lib/lib.es5.d.ts', 'dist/schemas/config.json']) {
    writeFileSync(path.join(extension, file), 'stale');
    await assert.rejects(inspectEditor(receipt), error => error.message.includes(file));
    writeFileSync(path.join(extension, file), files[file]);
  }
  writeFileSync(path.join(extension, 'dist/leftover.cjs'), 'leftover');
  await assert.rejects(inspectEditor(receipt), /file set/);
});
