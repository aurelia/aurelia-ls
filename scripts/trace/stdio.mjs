// One fresh service, an ordinary LSP connection and a distinct sideband
// for export after the final answer. Only local scenario names, the wire
// sequence and result digests are retained, not parameters or responses.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { root } from './build.mjs';
import { play } from './history.mjs';

const protocol = createRequire(path.join(root, 'packages/language-server/package.json'))('vscode-languageserver/node');
const now = () => Number(process.hrtime.bigint()) / 1e6;

async function bounded(promise, operation, limit = 120_000) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('Timed out: ' + operation)), limit);
    })]);
  } finally { clearTimeout(timer); }
}

export async function serve({ server, fixture, scenario, mode }) {
  const sampling = mode === 'cpu' || mode === 'allocation';
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^(NODE_OPTIONS|NODE_COMPILE_CACHE|ELECTRON_RUN_AS_NODE|AURELIA_LS_|LS_LAB_)/i.test(key)) delete env[key];
  }
  if (sampling) env.LS_LAB_SAMPLE = mode;
  const args = sampling ? ['--import', new URL('./sample-process.mjs', import.meta.url).href] : [];
  const launched = now();
  const child = spawn(process.execPath, [...args, server, '--stdio'], {
    env, cwd: fixture.root, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe', 'ipc'],
  });
  const exit = once(child, 'exit');
  let errorBytes = 0;
  child.stderr.on('data', chunk => { errorBytes += chunk.length; });
  const writer = new protocol.StreamMessageWriter(child.stdin);
  const channel = protocol.createMessageConnection(new protocol.StreamMessageReader(child.stdout), writer);
  const requests = [];
  const waiting = [];
  const write = writer.write.bind(writer);
  writer.write = message => {
    if (message.method && Number.isSafeInteger(message.id)) {
      const row = waiting.shift();
      assert.equal(row?.method, message.method);
      row.id = message.id;
      row.sent = now();
    }
    return write(message);
  };
  const send = (method, params) => channel.sendNotification(method, params);
  const start = (method, params, step) => {
    const row = { step, method, start: now() };
    requests.push(row);
    waiting.push(row);
    const source = new protocol.CancellationTokenSource();
    const reply = bounded(channel.sendRequest(method, params, source.token), step)
      .then(result => { row.end = now(); return result; }, error => {
        row.end = now();
        row.code = error.code;
        throw error;
      }).finally(() => source.dispose());
    return { reply, cancel() { row.cancel = now(); source.cancel(); } };
  };
  const ask = (...args) => start(...args).reply;
  try {
    channel.onNotification(() => {});
    for (const name of ['client/registerCapability', 'workspace/diagnostic/refresh', 'workspace/inlayHint/refresh']) {
      channel.onRequest(name, () => null);
    }
    channel.listen();
    const init = await ask('initialize', {
      processId: process.pid, rootUri: pathToFileURL(fixture.root).href,
      initializationOptions: { typeScriptProgramDiagnostics: 'client' },
      capabilities: {
        workspace: { diagnostics: { refreshSupport: true } },
        textDocument: { diagnostic: { dataSupport: true, relatedInformation: true }, definition: { linkSupport: true } },
      },
    }, 'initialize');
    assert(init.capabilities);
    await send('initialized', {});
    const results = await play({ ask, start, send }, fixture, scenario);
    const finished = now();
    const observed = mode === 'trace';
    let extra;
    if (observed || sampling) {
      const response = once(child, 'message');
      child.send(observed ? 'export-trace' : 'export-samples');
      [extra] = await bounded(response, 'export', 30_000);
    }
    await ask('shutdown', null, 'shutdown');
    await send('exit');
    const [code, signal] = await bounded(exit, 'exit', 10_000);
    assert.deepEqual([code, signal], [0, null]);
    assert(!waiting.length && requests.every(t => Number.isSafeInteger(t.id)));
    return {
      launched, finished, mode, scenario, results, requests: requests.slice(0, -1), errorBytes,
      trace: observed ? extra : undefined, samples: sampling ? extra : undefined,
    };
  } finally {
    channel.dispose();
    if (child.exitCode == null && child.signalCode == null) {
      child.kill();
      await exit;
    }
  }
}
