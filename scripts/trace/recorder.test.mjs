import test from 'node:test';
import assert from 'node:assert/strict';
import { createRecorder, observeFiles } from './recorder.mjs';
import { account } from './account.mjs';

test('message strategy preserves reply identity, order, errors and detached ownership', async () => {
  const recorder = createRecorder({ capacity: 16 });
  const call = (id, next) => recorder.strategy.handleMessage({ id, method: 'other' }, next);
  const order = [];
  const promise = Promise.resolve(7);
  const reply = call(1, () => promise);
  assert.equal(reply, promise);
  reply.then(() => order.push('reply'));
  queueMicrotask(() => order.push('tick'));
  assert.equal(await reply, 7);
  assert.deepEqual(order, ['reply', 'tick']);

  const error = new Error('test');
  const failure = Promise.reject(error);
  const returned = call(2, () => failure);
  assert.equal(returned, failure);
  await assert.rejects(returned, e => e === error);
  assert.throws(() => call(3, () => { throw error; }), e => e === error);
  let release, detached;
  assert.equal(call(4, () => {
    detached = new Promise(resolve => { release = resolve; })
      .then(() => recorder.close(recorder.open('detached')));
  }), undefined);
  await call(5, async () => {
    release();
    await detached;
    recorder.close(recorder.open('second'));
  });
  const trace = recorder.snapshot();
  // The trace is taken before the normal shutdown call. No later dispatch
  // should modify evidence already handed off, even its loss counters.
  const snapshot = JSON.stringify(trace);
  assert.equal(call(6, () => 'shutdown'), 'shutdown');
  assert.equal(JSON.stringify(trace), snapshot);
  const { rows } = account(trace);
  assert(rows.every(r => r.end !== null && r.arrival === null));
  assert.deepEqual(rows.map(r => r.events), [0, 0, 0, 1, 1]);
});

test('worker ownership follows the captured request, not the most recent RPC or handler sequence', () => {
  const recorder = createRecorder({ capacity: 8, methods: ['read'] });
  const first = {}, second = {};
  let current = first;
  const register = (source, id) => recorder.onWorker(source, { id, method: 'read' }, 1, 2, () => current);
  register(first, 9);
  register(second, 8);
  first.sequence = 44;
  first.handlerOutcome = 'answered';
  recorder.finishWorker(first);
  recorder.mark('late');
  current = second;
  recorder.close(recorder.open('query'));
  recorder.finishWorker(second);
  current = undefined;
  recorder.strategy.handleMessage({ method: 'read' }, () => recorder.mark('notice'));
  const { rows } = account(recorder.snapshot());
  assert.deepEqual(rows.map(r => [r.direction, r.id, r.seq, r.events, r.decisions.map(d => d.reason)]), [
    ['request', 9, 44, 0, ['late']], ['request', 8, null, 1, []], ['notification', null, null, 0, ['notice']],
  ]);
  assert.equal(rows[0].outcome, 'answered');
});

test('unknown wire strings, payloads and retrospective phase names are not retained', () => {
  const rec = createRecorder({ capacity: 8, phaseNames: ['prepare'] });
  const secret = 'unlisted-text';
  const req = rec.begin({ method: secret, params: { text: secret }, id: secret }, null, 1);
  rec.run(req, () => {
    rec.phase('prepare', 'started', 2);
    rec.phase(secret, 'started', 4);
    rec.phase(secret, 'failed', 5);
    rec.phase('prepare', 'completed', 7);
  });
  rec.finish(req);
  const trace = rec.snapshot();
  assert(!JSON.stringify(trace).includes(secret));
  assert.equal(trace.requests[0].id, null);
  assert.equal(trace.requests[0].method, 'other');
  assert.equal(rec.measured(secret), 'other-phase');
  const { cost } = account(trace).rows[0];
  assert.deepEqual(cost.totals.map(t => [t.name, t.exclusiveMs]), [['other-phase', 1], ['prepare', 4]]);
});

test('FS hooks preserve receiver, error identity and restoration; nested reads count once', () => {
  const error = new Error('unlogged detail');
  class Dir {
    readSync() { return this; }
    closeSync() {}
  }
  const read = Dir.prototype.readSync;
  const host = {
    Dir, realpathSync: { native: file => file }, statSync() { throw error; },
    readFileSync() { this.statSync(); }, lstatSync() {}, existsSync() {},
    accessSync() {}, readdirSync() {}, opendirSync() {},
  };
  const original = host.statSync;
  const rec = createRecorder({ capacity: 8 });
  const restore = observeFiles(rec, host);
  assert.throws(() => host.readFileSync(), e => e === error);
  const dir = new Dir();
  assert.equal(dir.readSync(), dir);
  assert.equal(host.realpathSync.native('example'), 'example');
  restore();
  assert.equal(Dir.prototype.readSync, read);
  assert.equal(host.statSync, original);
  const trace = rec.snapshot();
  assert.equal(trace.used, 3);
  assert.deepEqual(trace.labels.map(t => t.name), ['readFileSync', 'Dir.readSync', 'realpathSync.native']);
  assert.equal(account(trace).open, 0);
});

test('capacity and pairing failures invalidate the recording instead of yielding small costs', () => {
  for (const invalid of [{ capacity: 0 }, { markLimit: 1.5 }, { requestLimit: 65536 }]) {
    assert.throws(() => createRecorder(invalid), RangeError);
  }
  for (const [kind, lose] of [
    ['spans', rec => rec.open('second')],
    ['requests', rec => { rec.begin({}, null); rec.begin({}, null); }],
    ['decisions', rec => { rec.mark('one'); rec.mark('two'); }],
    ['mismatches', rec => rec.close(0)],
  ]) {
    const rec = createRecorder({ capacity: 1, requestLimit: 1, markLimit: 1 });
    rec.close(rec.open('kept'));
    lose(rec);
    assert.throws(() => account(rec.snapshot()), new RegExp('Lost trace data: ' + kind));
  }
});
