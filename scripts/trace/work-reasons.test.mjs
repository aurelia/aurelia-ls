import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { instrumentOwner } from './build.mjs';
import { workReasons } from './work-reasons.mjs';
import { renewalReasons } from './renewal-reasons.mjs';
import { createRecorder } from './recorder.mjs';
import { account } from './account.mjs';

const read = key => readFileSync(new URL('../../packages/semantic-runtime/out/' + key + '.js', import.meta.url), 'utf8');
const code = key => instrumentOwner(key, read(key));
function part(text, from, until) {
  const start = text.indexOf(from), end = text.indexOf(until, start + from.length);
  assert(start >= 0 && end > start, 'Changed branch: ' + from);
  return text.slice(start, end);
}
function capture() {
  const hits = [];
  return { hits, mark: (...args) => hits.push(args), open() {}, close() {} };
}

test('the combined hooks still parse on every affected emitted owner; missing and repeated sites fail', () => {
  for (const hook of [workReasons, renewalReasons]) for (const key of hook.keys) {
    const source = code(key);
    const file = ts.createSourceFile(key, source, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS);
    assert.deepEqual(file.parseDiagnostics.map(d => d.messageText), [], key);
    assert.throws(() => hook.instrument(key, '', () => ''), /hook drift/);
    assert.throws(() => hook.instrument(key, read(key).repeat(2), () => ''), /hook drift/);
  }
});

test('one count per overlay category separates returns, declined offers, other ordinary and generated parses', () => {
  const text = code('type-system/project');
  const body = part(text, 'const __traceWork =', 'const host = measureTypeSystemProjectPhase(')
    + part(text, 'const matchedPackages = new WeakMap();', 'return source;\n        }') + 'return source; } };\n'
    + 'exercise(compilerHost.getSourceFile);\n'
    + part(text, 'if (templateImports != null) {\n__trace.mark', "const checker = measureTypeSystemProjectPhase(");
  let parses = 0, checks = 0;
  const script = { fileName: 'a', text: '' };
  const trace = capture();
  const env = {
    __trace: trace, compilerHost: {}, canonicalTypeSystemPath: x => x, scriptKindForTypeSystemPath: () => 3,
    programScriptParses: new Map([[script, { fileName: 'a' }]]),
    byPath: new Map([['a', script], ['b', { text: '' }]]), overlaySourcesByPath: new Map([['c', { text: '' }]]),
    templateImports: new Map([['a', script], ['b', 'b']]), sameScriptPackage: () => ++checks === 1,
    ts: { createSourceFile() { parses++; return {}; } },
    exercise(get) {
      assert.equal(get('a', {}), script);
      assert.notEqual(get('a', {}), script); // package changed
      assert.notEqual(get('a', {}, undefined, true), script); // force fresh, no package check
      get('b', {}); // name only
      get('c', {}); // template overlay
    },
  };
  Function(...Object.keys(env), body)(...Object.values(env));
  assert.equal(parses, 4);
  assert.equal(checks, 2);
  assert.deepEqual(trace.hits, [
    ['compiler.overlay.script-returned', 1], ['compiler.overlay.script-parsed', 3],
    ['compiler.overlay.offered-but-parsed', 2], ['compiler.overlay.generated-parsed', 1],
  ]);
});

test('connectivity depends on direct source count, not the number of sites or all syntax roots', () => {
  const source = code('configuration/application-entrypoint-preflight');
  const branch = part(source, 'const directActivations =', 'const origins = new Map(directActivations');
  for (const counts of [[0, 0], [3, 0], [3, 1]]) {
    let graphs = 0;
    const trace = capture();
    const env = {
      __trace: trace, normalizeModuleKey: x => x, summarizeApplicationEntrypoints() {},
      syntax: counts.map((authoredDirectApplicationEntrypointCount, sourcePath) =>
        ({ authoredDirectApplicationEntrypointCount, sourcePath })),
      project: {}, inputReadScope: {}, moduleResolutionPolicy: {},
      FileSystemEvaluationModuleSourceHost: { forProject() {} },
      buildEvaluationModuleGraphForEntries() { graphs++; return {}; },
    };
    Function(...Object.keys(env), branch)(...Object.values(env));
    const direct = counts.filter(Boolean).length;
    assert.equal(graphs, Number(direct > 1));
    assert.deepEqual(trace.hits, [['preflight.direct.sources', direct],
      ['preflight.direct.' + (graphs ? 'graph-built' : 'no-graph')]]);
  }
});

test('skipping source recognition does not lose foreign invocations or include non-evaluated rows', () => {
  const source = code('configuration/application-entrypoint-preflight');
  const loop = part(source, 'let __traceWorkSkipped =', "return summarizeApplicationEntrypoints(activationSources, 'evaluated-closed'");
  const skipped = { text: '' };
  let reads = 0, calls = 0;
  const trace = capture();
  const row = (sourceFile, invocations = []) => ({ sourceFile, evaluation: { invocations }, admission: {} });
  const evaluation = {
    sources: [null, row(skipped), row({ text: 'app' }), row({ text: '' }, [
      { node: { getSourceFile() { reads++; return skipped; } } },
    ])],
    readUnresolvedModules: () => [], readGraphOpenValues: () => [],
  };
  const env = {
    __trace: trace, evaluation, sourceIndex: {}, isEvaluatedProjectSource: Boolean,
    recognition: { recognize() { calls++; return []; } },
    ConfigurationRecognitionContext: class {}, StaticModuleEvaluationExpressionReader: class {},
  };
  Function(...Object.keys(env), loop)(...Object.values(env));
  assert.equal(reads, 1);
  assert.equal(calls, 2);
  assert.deepEqual(trace.hits, [['preflight.evaluated.skipped', 1], ['preflight.evaluated.scanned', 2]]);
});

test('a document can defer observation, install a proven supplement or expand it, never try twice', () => {
  const source = code('configuration/app-world-project-pass');
  const branch = part(source, 'if (!preTemplate.computedObserverSources) {',
    "const inputs = this.project.inputGeneration.createReadScope('aurelia-app-analysis:template-runtime');");
  const run = Function('__trace', 'preTemplate', 'phase', 'AureliaAppAnalysisPhaseLocus', 'AureliaAppAnalysisPhase', 'frontDoor', branch);
  for (const [hasPrior, install, accessor] of [[false, false, false], [false, false, true], [true, true, true], [true, false, false]]) {
    const trace = capture();
    const preTemplate = { appWorld: {}, resourceIndex: {} }, prior = {}, fresh = {};
    const frontDoor = { authoringCompilations: [] };
    let attempts = 0, expands = 0;
    const pass = {
      project: {}, documentProjection: true, incumbent: { preTemplate, observerSupplement: hasPrior ? prior : null },
      expectsAuthoringAccessor(resources, selected) {
        assert(!hasPrior);
        assert.equal(resources, preTemplate.resourceIndex);
        assert.equal(selected, frontDoor.authoringCompilations);
        return accessor;
      },
      publication: { tryInstallChild() { attempts++; return install ? {} : null; } },
      expandObservation() { expands++; return fresh; },
    };
    run.call(pass, trace, preTemplate, {}, class {}, {}, frontDoor);
    const deferred = !hasPrior && !accessor;
    assert.equal(attempts, Number(hasPrior));
    assert.equal(expands, Number(!deferred && !install));
    assert.equal(pass.observerSupplement, deferred ? undefined : install ? prior : fresh);
    assert.deepEqual(trace.hits, deferred ? [['observers.document-only']] : install ? [['observers.supplement-installed']] : []);
  }
});

test('origin counts follow actual callbacks, not duplicate edges or distinct modules', () => {
  const method = part(code('evaluation/module-graph'), 'visitEntryOrigins(entries, accept) {', '\n    withHtmlSources(');
  const trace = capture();
  const visit = Function('__trace', 'normalizeModuleKey', 'return ({' + method + '}).visitEntryOrigins;')(trace, x => x);
  const a = new Map([['x', 'b'], ['y', 'b']]), b = new Map([['z', 'a']]);
  const pairs = [];
  visit.call({ resolvedEdges: new Map([['a', a], ['b', b]]) }, ['a', 'b', 'a'], (x, y) => pairs.push(x + y));
  assert.deepEqual(pairs, ['aa', 'ab', 'bb', 'ba']);
  assert.deepEqual(trace.hits, [['graph.entry-module-pairs', 4]]);
});

test('counted decisions preserve zero, reject payloads and coexist with legacy uncounted marks', () => {
  const rec = createRecorder({ capacity: 2 });
  rec.close(rec.open('work'));
  rec.mark('one');
  rec.mark('two', 0);
  const trace = rec.snapshot();
  const { decisions } = account(trace).unowned;
  assert.equal('count' in decisions[0], false);
  assert.equal(decisions[1].count, 0);
  trace.decisions[1].count = -1;
  assert.throws(() => account(trace), /Invalid decision count/);
  const bad = createRecorder({ capacity: 2 });
  bad.mark('three', 'not-a-count');
  assert.equal(bad.snapshot().dropped.decisions, 1);
});
