import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { renewalReasons } from './renewal-reasons.mjs';

// Exercise the emitted decision branches, not hand-written predicates.
function controls(key) {
  const events = [];
  const text = readFileSync(new URL('../../packages/semantic-runtime/out/' + key + '.js', import.meta.url),
    'utf8').replaceAll('\r\n', '\n');
  const code = renewalReasons.instrument(key, text, (reason, count) =>
    'emit(' + JSON.stringify(reason) + (count ? ', ' + count : '') + ');');
  const method = (name, env = {}) => {
    const owner = code.indexOf(key.startsWith('kernel/') ? 'export class ComputationRun {' : 'export class AureliaAppWorldProjectPass {');
    const start = code.indexOf('\n    ' + name + '(', owner), end = code.indexOf('\n    }', start);
    assert(owner >= 0 && start > owner && end > start);
    const expression = 'return ({' + code.slice(start, end) + '}}).' + name + ';';
    return Function('emit', ...Object.keys(env), expression)((...args) => events.push(args), ...Object.values(env));
  };
  return { method, events, code };
}

test('active recognition counts work actually entered, even on a failed replay', () => {
  const { code, events } = controls('resources/resource-recognition-project-pass');
  const start = code.indexOf('function verifyActiveConsumers(');
  const end = code.lastIndexOf('\n}', code.indexOf('function sameCarrier(', start));
  assert(start > 0 && end > start);
  const failure = new Error('injected consumer failure');
  const env = {
    RecognitionActivity: class { reads = []; },
    ResourceRecognitionContextIndex: class {
      readModuleContext() { return { sourceFileAddressHandle: 1 }; }
    },
    ResourceRecognitionPass: class { recognize() { throw failure; } },
    ResourceDefinitionConverger: class {},
    AuthoredSourceTextCache: class {},
  };
  const replay = Function('emit', ...Object.keys(env), 'return ' + code.slice(start, end + 2))(
    (...args) => events.push(args), ...Object.values(env));
  const prior = { recipes: new Map(), reads: [{ driver: 'a' }, { driver: 'b' }],
    bridges: { observationsForContext: () => [] } };
  const project = { inputGeneration: {} };
  const current = { evaluation: { readEvaluatedSources: () => [] } };
  assert.equal(replay(prior, project, [], current), false);
  const sources = ['skip', 'a', 'b'].map(moduleKey => ({ moduleKey, admission: { addressHandle: 1 } }));
  assert.throws(() => replay(prior, project, sources, current), error => error === failure);
  assert.deepEqual(events, [
    ['active.source', 0], ['active.operation', 0],
    ['active.source', 1], ['active.operation', 0],
  ]);
});

test('renewal stops at the actual first refusal and preserves its short circuit', () => {
  const { method, events } = controls('configuration/app-world-project-pass');
  const renew = method('tryRenewResources');
  let reads = 0;
  const project = { inputGeneration: {} };
  const pass = { project, support: {} };
  const previous = { project, get resources() { reads++; return { canRenew: false }; } };
  assert.equal(renew.call(pass, {}, previous), null);
  assert.equal(reads, 0);
  pass.project = { inputGeneration: {} };
  assert.equal(renew.call(pass, {}, previous), null);
  assert.equal(reads, 1);
  assert.deepEqual(events, [
    ['renewal.attempt'], ['renewal.refused.policy'],
    ['renewal.attempt'], ['renewal.refused.recognition'],
  ]);
});

test('a valid HTML grant and definition are not counted as a reissue when the kernel refuses', () => {
  const { method, events } = controls('configuration/app-world-project-pass');
  class Read {}
  const input = Object.assign(new Read(), {
    descriptor: { kind: 'text', fileName: 'a.html' }, readKey: 1, value: 'old',
  });
  const resources = {};
  const renew = method('tryRenewResources', {
    SemanticRuntimeProjectInputRead: Read, SemanticRuntimeProjectInputReadKind: { FileContent: 'text' },
    canonicalTypeSystemPath: x => x, KernelPublicationPlan: class {}, KernelStoreBatch: class {},
    renewTemplateDefinitions: () => ({ records: [], definitions: [], resources }),
  });
  const prior = {
    evaluationGeneration: {}, evaluation: { sources: [] }, project: {}, framework: {}, packageCapture: { graph: {} },
    conventionTransformAdmissions: [], resources: { canRenew: true, callableBindings: { readBindings: () => [] } },
  };
  const next = { readKey: 1 };
  const pass = {
    support: {}, conventionTransformAdmissions: [], conventionToolingEvaluation: {}, upstreamReads: [],
    project: { inputGeneration: {
      createReadScope: () => ({ host: { readFile: () => 'new' }, readRegisteredInputs: () => [next] }),
      withReadScope: (_, read) => read(),
    } },
    evaluationGeneration: { readHtmlRenewal: () => [{ after: { fileName: 'a.html' } }] },
    capturePackages: () => prior.packageCapture,
    publication: {
      previousChildReads: () => [prior.evaluationGeneration, input],
      tryReissueChild(locus, plan, changes) {
        assert.deepEqual(changes, [{ before: prior.evaluationGeneration, after: pass.evaluationGeneration },
          { before: input, after: next }]);
        return locus === 'allow';
      },
    },
  };
  assert.equal(renew.call(pass, 'deny', prior, { sources: [] }), null);
  assert.equal(renew.call(pass, 'allow', prior, { sources: [] }).resources, resources);
  const attempt = [['renewal.attempt'], ['renewal.html-grant', 1]];
  assert.deepEqual(events, [...attempt, ['renewal.refused.kernel'], ...attempt, ['renewal.reissued']]);
});

test('one failed package read discards the whole graph, without rereading the tail', () => {
  const { method, events } = controls('configuration/app-world-project-pass');
  const capture = method('capturePackages', { sameFrameworkImporters: () => true, FrameworkPackageGraph: class {} });
  const graph = {}, prior = { inputs: [1, 2, 3], factories: [], graph };
  const seen = [];
  let refuse = false;
  const inputGeneration = {
    tryRebaseRead(n) { seen.push(n); return n === 2 && refuse ? null : n + 3; },
    createReadScope() { return { readRegisteredInputs: () => [] }; },
    withReadScope(_, read) { return read(); },
  };
  const pass = {
    project: { inputGeneration }, conventionToolingEvaluation: {},
    incumbent: { preTemplate: { packageCapture: prior, project: {} } },
  };
  const get = () => capture.call(pass, {}, {}, []);
  const reused = get();
  assert.equal(reused.graph, graph);
  assert.deepEqual(reused.inputs, [4, 5, 6]);
  refuse = true;
  assert.notEqual(get().graph, graph);
  pass.project.observedRevision = 1;
  assert.notEqual(get().graph, graph);
  pass.incumbent = null;
  assert.notEqual(get().graph, graph);
  assert.deepEqual(seen, [1, 2, 3, 1, 2]);
  assert.deepEqual(events, [
    ['packages.attempt'], ['packages.reused'],
    ['packages.attempt'], ['packages.refused.inputs'], ['packages.built'],
    ['packages.attempt'], ['packages.refused.context'], ['packages.built'],
    ['packages.absent'], ['packages.built'],
  ]);
});

test('a later commit is not proof of reissue; the same prepared run must commit', () => {
  const { method, events } = controls('kernel/computation-lifecycle');
  const shared = { __reissued: new WeakSet() };
  const issue = method('tryReissueChild', { ...shared, snapshotComputationLocus: key => key, outputMembers: () => [] });
  const finish = method('finish', { ...shared, ComputationRunPhase: {} });
  const run = (accept = true) => ({
    requirePreparing() {}, independentPredecessor: () => ({ reads: [] }), hasClosedWriters: () => true,
    childrenById: new Map(), outputsAreUnclaimed: () => true,
    withChild(_, read) { read(); }, publish() {}, registry: { finishRun() {} },
    publications: { prepareReissue: () => accept ? [] : null, carryFrom() {}, finishCandidateBindings() {} },
    domainReadProjectionAuthority: { finish() {} },
  });
  const first = run(), declined = run(false), last = run();
  assert(issue.call(first, {}, {}, [], []));
  assert(!issue.call(declined, {}, {}, [], []));
  assert(issue.call(last, {}, {}, [], []));
  assert.equal(events.length, 7);
  finish.call(declined, true);
  finish.call(run(), true);
  finish.call(last, false);
  finish.call(first, true);
  const started = [['reissue.changed', 0], ['reissue.additional', 0]];
  assert.deepEqual(events, [...started, ...started, ['reissue.refused.payload'], ...started,
    ['reissue.not-committed'], ['reissue.committed']]);
});

test('owner snapshots and record previews are counted per candidate, including aborted work', () => {
  const { code, events } = controls('kernel/publication');
  const fragment = (from, until) => {
    const start = code.indexOf(from), end = code.indexOf(until, start);
    assert(start >= 0 && end > start);
    return code.slice(start, end);
  };
  const body = fragment('#traceCounts =', '\n')
    + fragment('previewMaterializationOwnerCandidate(ownerHandle) {', '\n    }') + '}'
    + fragment('toDecisionPreviewCandidate(label, targets,', 'this.assertPreparing();') + '}'
    + fragment('finishCandidateBindings(committed) {', '\n    }') + '}';
  const Context = Function('emit', 'StagedKernelMaterializationOwnerRead',
    'return class { requireCurrent() {} ' + body + ' }')((...args) => events.push(args), class {});
  const make = () => Object.assign(new Context(), {
    store: { readProjectionRevision: () => ({ committedMutationOrdinal: 1 }), readMaterializationsByOwner: () => [] },
    ownerBase: new Map(), stagedMaterializationsByOwner: new Map(), stagedProductDetailBindings: [], stagedHotDetailBindings: [],
  });
  const run = make(), other = make();
  const first = run.previewMaterializationOwnerCandidate(3);
  assert.equal(first, run.previewMaterializationOwnerCandidate(3));
  assert.notEqual(first, other.previewMaterializationOwnerCandidate(3));
  run.toDecisionPreviewCandidate(null, [], null, true);
  run.toDecisionPreviewCandidate(null, []);
  assert.deepEqual(events, []);
  other.finishCandidateBindings(true);
  run.finishCandidateBindings(false);
  assert.deepEqual(events, [
    ['materializations.repeats', 0], ['materializations.snapshots', 1],
    ['materializations.repeats', 1], ['materializations.snapshots', 1],
    ['preview.requests', 2], ['preview.record-batches', 1],
  ]);
});
