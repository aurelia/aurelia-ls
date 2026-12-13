import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

// Exact npm ESM bytes, not a way to select framework semantics. The injected
// counters refer to private parameter names and must not run on another build.
const rc2 = {
  runtime: 'ee9d1f96e3b2e7d22276f09a9b6f1a8661261d70cf8484ae91271f079f2fc998',
  'runtime-html': '9fac331a0cedfe167035f7a6b41cdf564704d25421ea5a9c8795510c683cb310',
};

// Diagnostic rebuild of the two installed RC.2 framework modules, never a
// measured variant. Count execution inside the real implementations, including
// recursive evaluator calls. Refuse missing or ambiguous anchors.
function mark(code, text, key, detail = null) {
  const index = code.indexOf(text);
  assert.ok(index !== -1 && index === code.lastIndexOf(text), 'expected one RC.2 anchor: ' + text);
  const suffix = detail == null ? '' : ', ' + detail;
  const call = 'globalThis.__repeatHit(' + JSON.stringify(key) + suffix + ');';
  return code.slice(0, index) + text + call + code.slice(index + text.length);
}

function runtimeCounts(code) {
  for (const [anchor, key, detail] of [
    ['function astEvaluate(c, $, L, F) {', 'evaluate', 'c.$kind + (c.name == null ? "" : ":" + c.name)'],
    ['static getContext(t, e, s) {', 'context', 'e'],
    ['function observe(t, e) {', 'observe', 'e'],
    ['function observeCollection(t) {', 'observeCollection'],
    ['\n    getObserver(t, e) {', 'getObserver', 'e'],
    ['\n    getAccessor(t, e) {', 'getAccessor', 'e'],
    ['\n    createObserver(t, e) {', 'createObserver', 'e'],
    ['const queueTask = t => {', 'queueTask'],
    ['class BindingObserverRecord {\n        constructor(t) {', 'record.new'],
    ['if (!this.o.has(t)) {', 'record.subscribe'],
    ['function unsubscribeAll(t, e) {', 'record.unsubscribeAll'],
    ['if (this.version !== t) {', 'record.unsubscribeStale'],
  ]) code = mark(code, anchor, key, detail);
  return code;
}

function htmlCounts(code) {
  for (const type of ['ContentBinding', 'PropertyBinding']) {
    const start = code.indexOf('class ' + type + ' {');
    const end = code.indexOf('\n' + type + '.mix =', start);
    assert.ok(start >= 0 && end > start, type);
    let part = code.slice(start, end);
    for (const method of ['constructor', 'bind', 'unbind', 'handleChange', 'handleCollectionChange', 'updateTarget']) {
      const signature = part.match(new RegExp('\n    ' + method + '\\([^)]*\\) \\{'))?.[0];
      assert.ok(signature, type + '.' + method);
      part = mark(part, signature, type + '.' + method);
    }
    code = code.slice(0, start) + part + code.slice(end);
  }
  return code;
}

export function countCallsPlugin() {
  const seen = new Set();
  return {
    name: 'repeat-diagnostic-canonical-calls',
    enforce: 'pre',
    transform(code, id) {
      const name = id.replaceAll('\\', '/').match(/\/@aurelia\/(runtime(?:-html)?)\/dist\/esm\/index\.mjs$/)?.[1];
      if (!name) return null;
      assert.equal(createHash('sha256').update(code).digest('hex'), rc2[name],
        'repeat counters require unmodified RC.2 ' + name);
      assert(!seen.has(name), 'second runtime implementation: ' + id);
      seen.add(name);
      return { code: name === 'runtime' ? runtimeCounts(code) : htmlCounts(code), map: null };
    },
    buildEnd(error) {
      if (!error) assert.deepEqual([...seen].sort(), ['runtime', 'runtime-html']);
    },
  };
}
