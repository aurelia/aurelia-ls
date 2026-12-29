// Produce two siblings from the same emitted tree. The extension's recipe
// is the control; all recorder imports and probes are lab-only transforms.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import ts from 'typescript';
import { bundleOptions } from '../../packages/vscode/scripts/bundle-options.mjs';
import { phaseNames, sites } from './sites.mjs';
import { evaluationReasons } from './evaluation-reasons.mjs';
import { recognitionReasons } from './recognition-reasons.mjs';
import { widthHook } from './width-reasons.mjs';
import { inputReasons } from './input-reasons.mjs';
import { compilerReasons } from './compiler-reasons.mjs';
import { workReasons } from './work-reasons.mjs';
import { renewalReasons } from './renewal-reasons.mjs';
import { EDITOR_READ_METHODS } from '../../packages/language-server/out/worker-request-protocol.js';

export const root = path.resolve(import.meta.dirname, '../..');
const vscode = path.join(root, 'packages/vscode');
const requireEditor = createRequire(path.join(vscode, 'package.json'));
export const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const esbuild = requireEditor('esbuild');
const special = ['telemetry/phase', 'worker-request-timing', 'transport'];
const methods = [...EDITOR_READ_METHODS, 'initialize', 'initialized', 'shutdown', 'exit',
  'textDocument/didOpen', 'textDocument/didChange', 'textDocument/didClose', '$/cancelRequest',
  'textDocument/documentSymbol', 'textDocument/selectionRange', 'textDocument/codeLens',
  'textDocument/linkedEditingRange', 'textDocument/documentLink', 'textDocument/documentColor',
  'textDocument/semanticTokens/range', 'workspace/didChangeWatchedFiles', 'aurelia/supportSnapshot'];

// No silent drift into a no-op probe. Attach to emitted JS, never the active
// source or outputs in the checkout, and match the actual call sites once.
function once(code, from, to) {
  assert.equal(code.split(from).length, 2, 'Trace point changed: ' + from);
  return code.replace(from, () => to);
}

function instrumentTransport(key, code) {
  if (key === 'telemetry/phase') return code + '\nobserveSemanticRuntimePhases(__trace.phase);\n';
  if (key === 'transport') return once(code, 'return createConnection();',
    'return createConnection({ messageStrategy: __trace.strategy });');
  if (key !== 'worker-request-timing') return code;
  // Notifications and methods not covered by the shipped timing scheme
  // also occupy the port. They have no product sequence/receipt timestamp.
  code = once(code, 'return next(message);', 'return __trace.strategy.handleMessage(message, next);');
  const start = 'const request = new TimedRequest(message.id);';
  code = once(code, start, start + '\n__trace.onWorker(request, message, arrival, start, () => current.getStore());');
  return once(code, 'request.done = true;', '__trace.finishWorker(request); request.done = true;');
}

// Record decisions at the branch that spends them. No extra selection,
// validation or callback: the evidence mustn't change the query shape.
const forks = {
  'configuration/app-world-project-pass': 'evaluation.forkSession()',
  'di/world-constructor': 'evaluation.forkSession()',
  'template/template-compilation-project-pass': 'options.evaluation?.forkSession()',
  'resources/resource-convention-transform-admission': 'evaluationAccess.forkSession()',
  'resources/vite-build-profile': 'generation.forkSession(validation)',
  'router/imperative-receivers': 'app.evaluation.forkSession()',
};
const selectionReasons = {
  keys: ['api/runtime', 'api/managed-workspace-session', 'configuration/app-analysis-computation', ...Object.keys(forks)],
  instrument(key, body, mark) {
    // Keep the receiver and any optional/conditional evaluation intact.
    // A site can be reached without ultimately producing a fork.
    const fork = (prefix, call, tag) => {
      body = once(body, prefix + call, prefix + '(' + mark('fork-site.' + tag).slice(0, -1) + ', ' + call + ')');
    };
    if (forks[key]) fork('', forks[key], path.basename(key));
    if (key === 'configuration/app-analysis-computation') {
      fork('activateNominatedSemanticAppEntry(', 'appEvaluationAccess.forkSession()', 'nominated');
      fork('nominatedEvaluation ?? ', 'appEvaluationAccess.forkSession()', 'app');
    }
    const after = (anchor, statement) => { body = once(body, anchor, anchor + '\n' + statement); };
    const before = (anchor, statement) => { body = once(body, anchor, statement + '\n' + anchor); };
    if (key === 'api/runtime') {
      after('const candidate = preflight.proposal;', mark('selection.proposed'));
      after('if (trial?.value != null) {', mark('selection.accepted'));
      after('recheck = error.changedReadKeys;', mark('selection.changed-input'));
      before('return answer(acquire(recheck));', mark('selection.reacquire'));
    } else if (key === 'api/managed-workspace-session') {
      const decision = label => 'if (kind === "hover") { ' + mark('hover.' + label) + ' } else { ' + mark('completion.' + label) + ' }';
      before('const value = present(candidate.cursor);', decision('prepared'));
      const release = body.match(/if \(value !== undefined && !candidate\.accept\(\)\)\s+return;/g);
      assert.equal(release?.length, 1, 'Expected one immediate hover acceptance');
      after(release[0], 'if (value === undefined) { ' + decision('refused') + ' } else { ' + decision('validated') + ' }');
    } else if (key === 'template/template-compilation-project-pass') {
      before('cohortResources.push(...render());', mark('group.unsegmented'));
      before('cohortResources.push(...fresh);', mark('group.executed'));
      before('cohortResources.push(previous[cohortResources.length].forCarriedGeneration(',
        mark('group.carried-resource'));
    }
    return body;
  },
};

export function instrumentScopes(key, code, wanted) {
  if (!wanted?.length) return code;
  const file = ts.createSourceFile(key, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const changes = [], matched = [];
  function visit(node) {
    if ((ts.isMethodDeclaration(node) || ts.isFunctionDeclaration(node)) && node.body && node.name) {
      const owner = node.parent.name?.text ?? path.basename(key);
      const label = owner + '.' + node.name.text;
      if (wanted.includes(label)) {
        assert(!node.asteriskToken, 'A generator is not one synchronous scope');
        const async = node.modifiers?.some(t => t.kind === ts.SyntaxKind.AsyncKeyword);
        const measuring = /^measure\w+Phase$/.test(node.name.text);
        if (measuring) assert.equal(node.parameters[1].name.text, 'name');
        const name = measuring ? JSON.stringify(label + ':') + '+__trace.measured(name)' : JSON.stringify(label);
        matched.push(label);
        const local = '__traceToken' + matched.length;
        changes.push([node.body.getStart(file) + 1,
          'const ' + local + '=__trace.open(' + name + ',"' + (async ? 'async' : 'scope') + '");try{']);
        changes.push([node.body.end - 1, '}finally{__trace.close(' + local + ')}']);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  assert.deepEqual(matched.sort(), [...wanted].sort(), 'Trace sites drifted in ' + key);
  for (const [at, text] of changes.sort(([a], [b]) => b - a)) code = code.slice(0, at) + text + code.slice(at);
  return code;
}

const reasons = [evaluationReasons, recognitionReasons, compilerReasons, selectionReasons, widthHook, inputReasons, workReasons, renewalReasons];

export function instrumentOwner(key, source, hooks = reasons) {
  let body = instrumentTransport(key, source.replaceAll('\r\n', '\n'));
  for (const hook of hooks) if (hook.keys.includes(key)) {
    body = hook.instrument(key, body, (reason, count) => {
      assert.match(reason, /^[a-z0-9._:-]+$/i);
      if (count !== undefined) assert.match(count, /^[a-zA-Z_]+(?:\.[a-zA-Z_]+)?$/);
      return '__trace.mark(' + JSON.stringify(reason) + (count === undefined ? '' : ', ' + count) + ');';
    });
  }
  return instrumentScopes(key, body, sites.get(key));
}

function probes(foundation, hooks) {
  const found = new Set();
  return { name: 'execution-accounting', setup(build) {
    build.onResolve({ filter: /^aurelia-trace-clock$/ }, () => ({ path: 'clock', namespace: 'trace' }));
    build.onLoad({ filter: /.*/, namespace: 'trace' }, () => ({
      resolveDir: import.meta.dirname, loader: 'js',
      contents: "import { install } from './install.mjs'; export const clock = install(" + JSON.stringify(foundation) + ');',
    }));
    build.onLoad({ filter: /[/\\]out[/\\].*\.js$/ }, ({ path: file }) => {
      const key = file.replaceAll('\\', '/').match(/packages\/(?:language-server|semantic-runtime)\/out\/(.+)\.js$/)?.[1];
      if (!key || !(sites.has(key) || special.includes(key) || hooks.some(h => h.keys.includes(key)))) return;
      assert(!found.has(key), 'Duplicate instrumented module: ' + key);
      found.add(key);
      const body = instrumentOwner(key, readFileSync(file, 'utf8'), hooks);
      return { contents: "import { clock as __trace } from 'aurelia-trace-clock';\n" + body, loader: 'js' };
    });
    build.onEnd(result => {
      if (!result.errors.length) for (const key of [...special, ...sites.keys(), ...hooks.flatMap(h => h.keys)]) {
        assert(found.has(key), 'No such trace module in build: ' + key);
      }
    });
  } };
}

async function emit(directory, plugins) {
  mkdirSync(directory);
  const { serverOptions } = bundleOptions(vscode, directory, true);
  mkdirSync(path.dirname(serverOptions.outfile));
  const build = await esbuild.build({ ...serverOptions, write: false, logLevel: 'silent', plugins });
  for (const f of build.outputFiles) writeFileSync(f.path, f.contents, { flag: 'wx' });
  return serverOptions.outfile;
}

export async function buildPair(directory, {
  workerDirectory, capacity, files = true, hooks = [], expectHash,
} = {}) {
  directory = realpathSync.native(directory);
  const control = await emit(path.join(directory, 'control'), []);
  const base = digest(readFileSync(control));
  if (expectHash != null) assert.equal(base, expectHash, 'Not the requested unmodified server');
  const foundation = { methods, phaseNames, capacity, files, marker: workerDirectory ? realpathSync.native(workerDirectory) : null };
  const server = await emit(path.join(directory, 'observed'), [
    probes(foundation, [...reasons, ...hooks]),
  ]);
  const hashes = { control: base, controlMap: digest(readFileSync(control + '.map')), server: digest(readFileSync(server)),
    map: digest(readFileSync(server + '.map')), esbuild: esbuild.version };
  return { control, server, hashes };
}
