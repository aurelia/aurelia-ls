import test from 'node:test';
import assert from 'node:assert/strict';
import { clientArgs, clientEnv } from './client.mjs';
import { action, instructions, metrics, order } from './design.mjs';
import { blocks, packet, report, verdict } from './results.mjs';

test('order survives task insertion; successive blocks rotate all first positions', () => {
  const arms = ['a', 'b', 'c'];
  const first = order(arms, 't', 'main', 1, 'seed');
  assert.deepEqual(order(['b', 'a', 'c'], 't', 'main', 1, 'seed'), first);
  const blocks = [1, 2, 3].map(n => order(arms, 't', 'main', n, 'seed'));
  assert.equal(new Set(blocks.map(names => names[0])).size, 3);
  assert.deepEqual(arms, ['a', 'b', 'c']);
});

test('server delivery does not change neutral task text or leak study metadata into child environment', () => {
  const task = { prompt: 'Fix a button.' };
  const server = { server: 'C:/tools/au-mcp.js' };
  const control = clientArgs('app', {});
  assert.equal(instructions(task, server), instructions(task, {}));
  assert.throws(() => instructions(task, { cli: '/tools/au-query.js' }), /CLI path/u);
  assert.throws(() => instructions(task, { ...server, cli: 'tool', hint: 'tool' }), /one transport/u);
  assert.equal(instructions(task, { advice: true }), instructions(task, {}));
  assert.notEqual(instructions(task, { hint: 'Use a local tool.' }), instructions(task, {}));
  assert(control.includes('--ephemeral'));
  assert(!control.some(arg => arg.includes('mcp_servers')));
  const config = clientArgs('app', server);
  assert(config.includes('mcp_servers.au-mcp.required=true'));
  assert.equal(config.at(-1), '-');
  assert(!('AURELIA_EVAL_KIT' in clientEnv()));
});

test('require paired tasks and documents, even when presenting first-pass wins', () => {
  const input = {
    task: 'rename', variant: 'main', name: 'a', rep: 1, started: '2026-01-02',
    initial: { docs: 'same' }, definition: { sourceDigest: 'app', prompt: 'rename' },
  };
  const cases = [{ input }, { input: { ...input, name: 'c', started: '2026-01-01' } }];
  assert.deepEqual(blocks(cases, ['a', 'c']), [{ key: 'rename.main.1', sequence: ['c', 'a'] }]);
  assert.throws(() => blocks(cases, ['a', 'c', 'b']), /Unmatched/u);
  cases[1].input.initial = { docs: 'other' };
  assert.throws(() => blocks(cases, ['a', 'c']), /Unmatched/u);
});

test('public tool calls are counted without logging their results or raw events', () => {
  const call = { type: 'item.completed', item: { id: 'tool-1', type: 'mcp_tool_call', tool: 'explain',
    arguments: { file: 'a.html' }, result: { private: 'do not retain', isError: true } } };
  const projected = action(call);
  assert.equal(projected.isError, true);
  const pending = action({ ...call, type: 'item.started' });
  assert.equal(metrics([pending]).mcpIncomplete, 1);
  assert.equal(metrics([pending, projected]).mcpIncomplete, 0);
  assert.equal(action({ type: 'item.completed', item: { type: 'unknown' } }), null);
  assert(!JSON.stringify(projected).includes('do not retain'));
  const usage = action({ type: 'turn.completed', usage: { input_tokens: 92, cached_input_tokens: 80, output_tokens: 5 } });
  assert.deepEqual(metrics([projected, usage]), {
    input: 92, cached: 80, output: 5, commands: 0, commandErrors: 0, mcpCalls: 1, mcpIncomplete: 0, mcpErrors: 1,
    mcpResultBytes: Buffer.byteLength(JSON.stringify(call.item.result)),
  });
  assert.equal(metrics([]).input, null);
});

test('blinded packets exclude the mapping and withhold the trace decision', () => {
  const row = {
    input: { root: '/trial-a', name: 'control', task: 'stale', definition: { prompt: 'Check the link' } },
    answer: 'MCP and aurelia_check in /trial-a.',
    score: { ticket: 'x', review: [{ id: 'check' }, { id: 'trace' }], blockers: [] },
  };
  const masked = packet(row);
  assert.deepEqual(masked.criteria.map(x => x.id), ['check']);
  assert.doesNotMatch(JSON.stringify(masked), /MCP|aurelia_check|trial-a|control/u);
  assert.equal(verdict(row, {}).status, 'review');
  assert.equal(verdict(row, { x: { check: true } }).status, 'review');
  assert.equal(verdict(row, { x: { check: true, trace: false } }).status, 'fail');
  assert.equal(verdict(row, { x: { check: true, trace: true } }).status, 'pass');
  row.score.blockers.push('scope');
  assert.equal(verdict(row, { x: { check: true, trace: true } }).status, 'fail');
});

test('one trial per outcome, with non-use, failures and missing accounting preserved', () => {
  const row = { input: { name: 'current' }, outcome: { metrics: metrics([]) },
    score: { blockers: [], review: [] }, trace: [] };
  const another = { ...row, score: { blockers: ['scope'], review: [] } };
  const data = report([row, another]);
  assert.equal(data.summary.current.passed, 1);
  assert.equal(data.summary.current.failed, 1);
  assert.equal(data.summary.current.usedMcp, 0);
  assert.equal(data.summary.current.input, null);
});
