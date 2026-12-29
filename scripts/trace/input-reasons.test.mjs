import test from 'node:test';
import assert from 'node:assert/strict';
import { inputReasons, orderedLabels } from './input-reasons.mjs';

const instrumentOrdered = source => inputReasons.instrument('kernel/project-input', source);
const mark = name => '__trace.mark(' + JSON.stringify(name) + ');';

const src = [
  'export class Input {',
  "static validateOrdered(reads, changed, use = 'answer') {",
  'for (let i=0;i<reads.length;) {',
  'const first = reads[i];',
  'const item = reads[i++];',
  'if (item.cause) throw item.cause;',
  'if (item.sample) changed(item, [item.kind]);',
  'else if (item.miss) changed(item, item.facets);',
  '}}',
  'adjacentSample(scope) {}',
  '}',
].join('\n');

test('only contiguous kind spans and the first contradiction; no payload or unbalanced cancellation', async () => {
  const transformed = 'const __trace = globalThis.__xTest;\n' + instrumentOrdered(src);
  assert.throws(() => instrumentOrdered(transformed));
  assert.throws(() => instrumentOrdered(src.replace('reads[i];', 'reads.at(i);')));
  const labels = [], reasons = [], closed = [];
  globalThis.__xTest = {
    open(name, kind) { assert.equal(kind, 'scope'); labels.push(name); return labels.length - 1; },
    close(id) { closed.push(id); },
    mark(reason) { reasons.push(reason); },
  };
  try {
    const { Input } = await import('data:text/javascript;base64,' + Buffer.from(transformed).toString('base64'));
    const seen = [];
    Input.validateOrdered([], assert.fail);
    Input.validateOrdered([
      {kind:'file-content', text:'never-record'},
      {kind:'file-content', miss:true, facets:['never-record']},
      {kind:'realpath', sample:true}, {kind:'file-content'},
      {kind:'never-record'},
    ], (_, facets) => seen.push(facets));
    assert.deepEqual(seen, [['never-record'], ['realpath']]);
    assert.deepEqual(labels, ['proof.answer.file-content','proof.answer.realpath','proof.answer.file-content','proof.answer.other']);
    assert.deepEqual(reasons, ['proof.answer.file-content.miss']);
    const failure = Error('cancelled');
    assert.throws(() => Input.validateOrdered([{kind:'file-existence', cause:failure}], assert.fail, 'source-world'), e => e === failure);
    assert.throws(() => Input.validateOrdered([{kind:'directory-existence', sample:true}], () => { throw failure; }, 'source-world'), e => e === failure);
    assert.equal(reasons.at(-1), 'proof.world.directory-existence.miss');
    assert.deepEqual(closed, [0,1,2,3,4,5]);
    assert([...labels,...reasons].every(label => orderedLabels.includes(label)));
  } finally { delete globalThis.__xTest; }
});
test('plan and early veto do not alter call count, fallback or short circuiting', async () => {
  const plan = inputReasons.instrument('api/runtime',
    'export function plan(managedEntry, proposal, acquire) {return proposal ? { proposal } : { ordinary: acquire() };}', mark);
  const reuse = inputReasons.instrument('api/analysis-receipt',
    'export function reuse(receipt, SemanticRuntimeProjectInputRead, verify) {return SemanticRuntimeProjectInputRead.changedNotifiedText(receipt.projectInputReads) || !verify();}', mark);
  const names = [];
  globalThis.__proofClock = { mark(s) { names.push(s); } };
  try {
    const src = 'const __trace=globalThis.__proofClock;\n' + plan + '\n' + reuse;
    const mod = await import('data:text/javascript;base64,' + Buffer.from(src).toString('base64'));
    const app = {}, mounted = { compiler: 1 };
    assert.deepEqual(mod.plan(false, null, () => 1), { ordinary: 1 });
    assert.deepEqual(mod.plan(true, null, () => 2), { ordinary: 2 });
    assert.equal(mod.plan(true, app, assert.fail).proposal, app);
    assert.equal(mod.plan(true, mounted, assert.fail).proposal, mounted);
    let count = 0;
    const api = { changedNotifiedText: () => ++count === 1 };
    assert(mod.reuse({}, api, assert.fail));
    assert(!mod.reuse({}, api, () => true));
    assert.equal(count, 2);
    assert.deepEqual(names, ['proof.plan.ordinary','proof.plan.no-candidate','proof.plan.app',
      'proof.plan.mounted','proof.reuse.notified-veto']);
  } finally { delete globalThis.__proofClock; }
});
