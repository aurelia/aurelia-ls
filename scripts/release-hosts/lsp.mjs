import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { digest, read, sha } from './install.mjs';

// Only the protocol client comes from the source checkout. Never start out/
// or a source-built server in place of the requested installation.
const protocol = createRequire(new URL('../../packages/language-server/package.json', import.meta.url))('vscode-languageserver/node');
export const uri = file => pathToFileURL(file).href;
export const text = file => readFileSync(file, 'utf8');

export async function inspectEditor(receipt) {
  const { artifactPath, extension, inspection, rev, version } = read(receipt);
  assert.match(rev, /^[0-9a-f]{40}$/);
  assert.match(version, /^\d+\.\d+\.\d+$/);
  assert.equal(inspection.identity.id, 'AureliaEffect.aurelia-2');
  const archive = readFileSync(artifactPath);
  assert.equal(digest(archive), inspection.artifactSha256);
  const jszip = createRequire(new URL('../../packages/vscode/package.json', import.meta.url))('jszip');
  const zip = await jszip.loadAsync(archive, { checkCRC32: true });
  const manifest = JSON.parse(await zip.file('extension/package.json').async('string'));
  const installed = read(path.join(extension, 'package.json'));
  for (const key of ['publisher', 'name', 'version', 'main']) {
    assert.equal(manifest[key], inspection.identity[key]);
    assert.equal(installed[key], manifest[key]);
  }
  const check = async relative => {
    const entry = inspection.entries.find(row => row.path === 'extension/' + relative);
    const file = realpathSync(path.join(extension, relative));
    assert.equal(digest(await zip.file(entry.path).async('nodebuffer')), entry.sha256, relative);
    assert.equal(sha(file), entry.sha256, relative);
    return file;
  };
  const server = await check('dist/server/main.cjs');
  const local = createRequire(server);
  assert.equal(realpathSync(local.resolve('typescript/package.json')), await check('dist/node_modules/typescript/package.json'));
  assert.equal(realpathSync(local.resolve('typescript')), await check('dist/node_modules/typescript/lib/typescript.js'));
  return { server, extensionVersion: inspection.identity.version, editor: version, rev,
    archive: inspection.artifactSha256, sha256: sha(server), analyzer: local('typescript').version };
}

export async function connectEditor(editor, root) {
  const child = spawn(process.execPath, [editor.server, '--stdio'], { cwd: root, windowsHide: true, stdio: 'pipe' });
  const exit = once(child, 'exit');
  child.stderr.resume();
  const connection = protocol.createMessageConnection(
    new protocol.StreamMessageReader(child.stdout), new protocol.StreamMessageWriter(child.stdin));
  connection.onNotification(() => {});
  for (const method of ['client/registerCapability', 'workspace/diagnostic/refresh', 'workspace/inlayHint/refresh']) {
    connection.onRequest(method, () => null);
  }
  connection.listen();
  const send = (method, params) => connection.sendNotification(method, params);
  async function ask(method, params) {
    let timer;
    try {
      return await Promise.race([
        connection.sendRequest(method, params),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('No response: ' + method)), 90_000); }),
      ]);
    } finally { clearTimeout(timer); }
  }
  let ready = false;
  async function close() {
    try {
      if (ready && child.exitCode == null) {
        await ask('shutdown', null);
        await send('exit');
      }
    } finally {
      connection.dispose();
      const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
      try {
        const [code] = await exit;
        if (ready) assert.equal(code, 0, 'Unexpected stdio server exit');
      } finally { clearTimeout(timer); }
    }
  }
  try {
    const response = await ask('initialize', {
      processId: process.pid, rootUri: uri(root),
      initializationOptions: { typeScriptProgramDiagnostics: 'client' },
      capabilities: {
        workspace: { diagnostics: { refreshSupport: true }, workspaceEdit: { documentChanges: true } },
        textDocument: { diagnostic: { relatedInformation: true, dataSupport: true }, definition: { linkSupport: true } },
      },
    });
    assert.ok(response.capabilities);
    ready = true;
    await send('initialized', {});
  } catch (error) { await close(); throw error; }
  const versions = new Map();
  const params = file => ({ uri: uri(file), documentVersion: versions.get(file) });
  async function open(file) {
    const version = (versions.get(file) ?? 0) + 1;
    versions.set(file, version);
    await send('textDocument/didOpen', { textDocument: {
      uri: uri(file), languageId: file.endsWith('.html') ? 'html' : 'typescript', version, text: text(file),
    } });
  }
  async function change(file, contents) {
    assert.ok(versions.has(file));
    const version = versions.get(file) + 1;
    versions.set(file, version);
    await send('textDocument/didChange', { textDocument: { uri: uri(file), version }, contentChanges: [{ text: contents }] });
  }
  const save = file => send('textDocument/didSave', { textDocument: { uri: uri(file) } });
  const diagnostics = file => ask('textDocument/diagnostic', { textDocument: { uri: uri(file) }, identifier: 'aurelia' });
  return { ask, send, close, params, open, change, save, diagnostics, pid: child.pid };
}
