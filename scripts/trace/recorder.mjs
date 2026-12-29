// Imported only by a diagnostic sibling of the server. No product telemetry
// setting, extra request fields, payload capture or output on the LSP stream.
import { AsyncLocalStorage } from 'node:async_hooks';
import { performance } from 'node:perf_hooks';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';

export const SCHEMA = 'aurelia-ls/execution/1';
const now = () => performance.now();
const anchor = () => Number(process.hrtime.bigint()) / 1e6 - now();

// Never time nested fs implementations twice. The caller still owns this
// interval; this is a cost dimension, not another step in the same history.
export function observeFiles(recorder, host = fs) {
  let depth = 0;
  const undo = [];
  function wrap(owner, key, label) {
    const original = owner[key];
    owner[key] = Object.assign(function (...args) {
      const index = depth++ === 0 ? recorder.open(label, 'fs') : null;
      try {
        return Reflect.apply(original, this, args);
      } finally {
        depth--;
        if (index !== null) recorder.close(index);
      }
    }, original);
    undo.push(() => { owner[key] = original; });
  }
  for (const key of ['readFileSync', 'statSync', 'lstatSync', 'existsSync', 'accessSync', 'readdirSync', 'opendirSync']) {
    wrap(host, key, key);
  }
  wrap(host.realpathSync, 'native', 'realpathSync.native');
  wrap(host.Dir.prototype, 'readSync', 'Dir.readSync');
  wrap(host.Dir.prototype, 'closeSync', 'Dir.closeSync');
  if (host === fs) syncBuiltinESMExports();
  return () => {
    for (const reset of undo) reset();
    if (host === fs) syncBuiltinESMExports();
  };
}

export function createRecorder({
  capacity = 1_000_000, requestLimit = 1024, markLimit = 32768,
  methods = [], phaseNames = [],
} = {}) {
  for (const [value, max] of [[capacity, 4_000_000], [requestLimit, 65535], [markLimit, 65535]]) {
    if (!Number.isInteger(value) || value < 1 || value > max) throw new RangeError('Bad trace capacity');
  }
  const timebase = anchor();
  const context = new AsyncLocalStorage();
  const knownMethods = new Set(methods);
  const knownPhases = new Set(phaseNames);
  let currentWorker;
  const workerSlots = new WeakMap();
  const slot = () => workerSlots.get(currentWorker?.())?.slot ?? context.getStore() ?? 0;
  const starts = new Float64Array(capacity);
  const ends = new Float64Array(capacity);
  const names = new Uint16Array(capacity);
  const owners = new Uint16Array(capacity);
  const labels = [], requests = [], decisions = [], identifiers = new Map(), phases = new Map();
  const dropped = { spans: 0, labels: 0, decisions: 0, requests: 0, mismatches: 0 };
  let used = 0;
  let sealed = false;
  function open(name, kind = 'scope', at) {
    if (sealed) return -1;
    if (used === capacity) {
      dropped.spans++;
      return -1;
    }
    const key = kind + ':' + name;
    let code = identifiers.get(key);
    if (code === undefined) {
      if (labels.length === 2048) {
        dropped.labels++;
        return -1;
      }
      code = labels.length;
      labels.push({ kind, name });
      identifiers.set(key, code);
    }
    const index = used++;
    owners[index] = slot();
    names[index] = code;
    starts[index] = at ?? now();
    return index;
  }
  function close(index, at) {
    if (index < 0 || sealed) return;
    if (index == null || index >= used || ends[index] !== 0) {
      dropped.mismatches++;
      return;
    }
    ends[index] = at ?? now();
  }
  function phase(name, state, at) {
    if (sealed) return;
    if (!knownPhases.has(name)) name = 'other-phase';
    // Publication replays child preparation only after commit. Preserve
    // both timestamps and don't presume the callback order is the timeline.
    if (state === 'started') {
      const token = open(name, 'phase', at);
      if (token < 0) return;
      if (!phases.has(name)) phases.set(name, []);
      phases.get(name).push(token);
    } else close(phases.get(name)?.pop(), at);
  }
  function mark(reason, count) {
    if (sealed) return;
    if (decisions.length === markLimit || (count !== undefined && (!Number.isSafeInteger(count) || count < 0))) {
      dropped.decisions++;
      return;
    }
    const decision = { slot: slot(), at: now(), reason };
    if (count !== undefined) decision.count = count;
    decisions.push(decision);
  }

  // Slot, RPC id and server sequence are different identities. A notification
  // can cause work too. Detached work keeps its original slot after reply.
  function begin(message, arrival, start = now()) {
    if (sealed) return null;
    if (requests.length >= requestLimit) {
      dropped.requests++;
      return null;
    }
    const direction = !message.method ? 'response' : message.id == null ? 'notification' : 'request';
    const id = Number.isSafeInteger(message.id) ? message.id : null;
    const method = knownMethods.has(message.method) ? message.method : 'other';
    const request = { slot: requests.length + 1, direction, method, id, arrival, start, end: null, seq: null };
    requests.push(request);
    return request;
  }
  function finish(r, seq, outcome) {
    if (!r || sealed) return;
    r.end = now();
    r.seq = seq ?? null;
    if (outcome != null) r.outcome = outcome;
  }
  function run(request, next) {
    return context.run(request?.slot ?? 0, next);
  }
  const strategy = {
    handleMessage(message, next) {
      // stdio exposes dispatch, not Worker receipt. Don't manufacture a queue duration.
      const request = begin(message, null);
      // Observe settlement, but do not add an await to the message pump.
      // Returning another promise can change its order relative to cancellation.
      const done = () => finish(request);
      let result;
      try {
        result = run(request, () => next(message));
      } catch (error) {
        done();
        throw error;
      }
      if (result instanceof Promise) result.then(done, done);
      else done();
      return result;
    },
  };

  function snapshot() {
    sealed = true;
    const pack = a => Buffer.from(a.buffer, 0, used * a.BYTES_PER_ELEMENT).toString('base64');
    return {
      schema: SCHEMA, timebase, drift: anchor() - timebase, dropped, capacity, used,
      requests, decisions, labels, start: pack(starts), end: pack(ends), label: pack(names), owner: pack(owners),
    };
  }
  // Use the Worker's actual AsyncLocalStorage owner, not a second invocation
  // wrapper or a global current id. Its sequence becomes known inside the handler.
  function onWorker(source, message, arrival, start, current) {
    currentWorker = current;
    workerSlots.set(source, begin(message, arrival, start));
  }
  function finishWorker(source) {
    finish(workerSlots.get(source), source.sequence, source.handlerOutcome);
  }
  return {
    open, close, phase, mark, begin, run, finish, strategy, snapshot, onWorker, finishWorker,
    measured: name => knownPhases.has(name) ? name : 'other-phase',
  };
}
