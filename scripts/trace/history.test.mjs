// Oracle controls only. The server comparison uses the real stdio pair.
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { play } from './history.mjs';

const range = (line, start, end) => ({ start: { line, character: start }, end: { line, character: end } });
const card = (range, value) => ({ range, contents: { kind: 'markdown', value } });

test('same message, coordinates and type cannot hide a stale suggested owner', async () => {
  const run = (root, stale) => {
    const definition = path => [{ targetSelectionRange: range(1, 2, 6), targetUri: pathToFileURL(root + '/' + path).href }];
    const warning = (resultId, path) => ({
      kind: 'full', resultId, items: [{
        source: 'aurelia', severity: 2, code: 'missing-expression-member',
        range: range(2, 13, 17), message: 'Member "toll" not found.',
        data: { semanticRuntime: { suggestion: {
          targetMemberName: 'toll', actionTarget: { source: { path, anchor: { path } } },
        } } },
      }],
    });
    const first = 'src/entry.ts', other = 'src/other.ts';
    const replies = [
      card(range(0, 1, 10), 'Implementation: `LineCard`'), card(range(1, 10, 14), 'cost: number'),
      definition(first), warning('a', first),
      definition(other), warning('b', stale ? first : other),
      definition(first), warning('a', first),
    ];
    return play({ send() {}, ask: () => replies.shift() }, { root }, 'tag');
  };
  const root = path.resolve('synthetic-trace-control');
  const answers = await run(root, false);
  assert.equal(answers.length, 8);
  assert.deepEqual(await run(root + '-2', false), answers);
  assert.doesNotMatch(JSON.stringify(answers), /synthetic-trace-control|file:|LineCard|toll/);
  await assert.rejects(run(root, true), /draft-issues repair owner/);
});

test('server staleness and successful empty results are not a client cancellation', async () => {
  const price = card(range(0, 12, 16), 'cost: number');
  const report = { kind: 'full', resultId: 'ok', items: [] };
  const run = code => play({
    start(method) {
      if (method === 'textDocument/hover') return { reply: Promise.resolve(price) };
      const { promise, resolve, reject } = Promise.withResolvers();
      return { reply: promise, cancel() { if (code) reject({ code }); else resolve(report); } };
    },
    ask: method => method === 'textDocument/hover' ? price : report,
    send() {},
  }, { root: process.cwd() }, 'cancel');
  assert.deepEqual((await run(-32800)).map(r => r.outcome), ['answer', 'cancelled', 'answer', 'answer']);
  await assert.rejects(run(-32802), /expected client cancellation/);
  await assert.rejects(run(null), /expected client cancellation/);
});
