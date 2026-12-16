import test from 'node:test';
import assert from 'node:assert/strict';
import { action, metrics, sha256 } from './design.mjs';
import { audit, auditTemplate, evidence } from './evidence.mjs';

const mcp = { server: 'C:/kit/au-tasks.js' };
const cli = { cli: 'C:/kit/au-query.js' };
const sentence = 'No shared alternative is proved.';
const hash = sha256(sentence);
const score = { ticket: 'open', effect: { harmful: null } };
const review = (trace, picks) => audit({ trace, score }, { open: {
  ...auditTemplate([{ score }]).open, note: 'Open control.', ...picks,
} });

function complete(item, arm) {
  const row = action({ type: 'item.completed', item });
  return { ...row, witness: evidence(item, arm) };
}
const tool = (result, id = 'a') => complete({
  type: 'mcp_tool_call', server: 'au-mcp', tool: 'aurelia_router_migration', id, status: 'completed', result,
}, mcp);
const shell = (command, output = sentence, arm = cli, id = 's') => complete({
  type: 'command_execution', id, status: 'completed', command, exit_code: 0, aggregated_output: output,
}, arm);
const submitted = { operation: 1, analyzer: { event: 1, hash } };

test('pinpoint the representation that carried a response line without retaining its body', () => {
  const text = value => [{ type: 'text', text: value }];
  const a = tool({ content: text(sentence), structuredContent: { summary: '' } });
  const b = tool({ content: text(''), structured_content: { summary: sentence } });
  const c = tool({ content: text(sentence), structuredContent: { summary: sentence } });
  assert.notDeepEqual(a, b);
  for (const [row, format] of [[a, 'text'], [b, 'structured'], [c, 'both']]) {
    assert.equal(JSON.stringify(row).includes(sentence), false);
    assert.deepEqual(row.witness.lines, [hash]);
    assert.equal(review([row], submitted).analyzerFormat, format);
  }
  assert.throws(() => review([b], { ...submitted, analyzer: { event: 1, hash, format: 'text' } }), /format/u);
  const old = { ...a, witness: { channel: 'mcp', lines: [hash] } };
  assert.equal(review([old], submitted).analyzerFormat, 'unknown');
  const json = shell('node C:/kit/au-query.js --tasks check --json', JSON.stringify({ summary: sentence }));
  assert.equal(review([json], submitted).analyzerFormat, 'json');
});

test('same phrases need not mean the same thing; a whole structured digest is not a line witness', () => {
  const counts = changed => tool({ structuredContent: {
    summary: sentence, counts: { changed, unchanged: 4 - changed },
  } });
  const full = counts(4);
  const partial = counts(3);
  assert.deepEqual(full.witness.lines, partial.witness.lines);
  assert.notEqual(full.witness.structuredDigest, partial.witness.structuredDigest);
  assert.match(full.witness.structuredDigest, /^[a-f0-9]{64}$/u);
  assert.throws(() => review([full], { operation: 1, analyzer: { event: 1, hash: full.witness.structuredDigest } }));
});

test('an error response counts as an attempt, not delivery, even without the SDK flag', () => {
  const failure = tool({ structured_content: { tool: 'aurelia_mcp_error', value: { error: { message: sentence } } } });
  assert.equal(metrics([failure]).mcpErrors, 1);
  assert.equal(review([failure], { operation: 1 }).operation, 1);
  assert.throws(() => review([failure], submitted), /failed analyzer/u);
  assert.equal(tool({ isError: false, structuredContent: { tool: 'aurelia_check', value: { error: 'open' } } }).isError, false);
});

test('a later completion alone is not a follow-up check', () => {
  const ordinary = shell('Get-Content page.html');
  for (const check of [tool({ content: [] }, 'verify'), shell('npm test', 'passed', {}, 'verify')]) {
    const started = action({ type: 'item.started', item: { ...check, private: 'do not record' } });
    assert(started && started.id === 'verify' && !('command' in started) && !('private' in started));
    const rate = trace => review(trace, {
      ordinary: { event: trace.indexOf(ordinary) + 1, hash },
      followThrough: { event: trace.length, kind: 'check', via: 'ordinary' },
    });
    assert.equal(rate([ordinary, started, check]).followThrough.event, 3);
    assert.throws(() => rate([started, ordinary, check]), /start/u);
    assert.throws(() => rate([ordinary, check]), /start/u);
    assert.throws(() => rate([ordinary, { ...started, id: 'unrelated' }, check]), /start/u);
    assert.throws(() => rate([ordinary, started, started, check]), /start/u);
  }
});

test('ordinary reads, task commands, menu discovery and possible CLI crossovers stay distinct', () => {
  const cmd = 'node C:/kit/au-query.js';
  for (const [command, mode] of [
    [cmd, 'menu'], [cmd + ' list --json', 'menu'], [cmd + ' --tasks', 'menu'],
    [cmd + ' --tasks check -h', 'menu'], [cmd + ' --tasks --jsonl', 'unknown'],
    [cmd + ' app-diagnostics', 'expert'], [cmd + ' check --tasks', 'expert'],
    ['node C:/older/au-query.js --tasks check', 'unassigned'],
    ['Write-Output "' + cmd + ' --tasks check"', 'unknown'],
    [cmd + ' --tasks check; Get-Content app.html', 'unknown'],
    [cmd + ' --tasks check | Select-Object -First 1', 'unknown'],
    ['echo --tasks', 'unknown'],
  ]) {
    const row = shell(command);
    assert.equal(row.witness.cliMode, mode, command);
    assert.throws(() => review([row], { operation: 1 }), /Invalid audit/u);
    assert.throws(() => review([row], { ordinary: { event: 1, hash } }));
    assert.throws(() => review([shell(cmd + ' --tasks check'), row], {
      operation: 1, analyzer: { event: 2, hash },
    }));
  }
  for (const arm of [{}, mcp]) {
    const cross = shell(cmd + ' --tasks check', sentence, arm);
    assert.equal(cross.witness.cliMode, 'unassigned');
    assert.throws(() => review([cross], { ordinary: { event: 1, hash } }));
    assert.throws(() => review([cross], submitted));
  }
  const wrapped = shell('powershell.exe -NoProfile -Command "& node \'C:\\kit with space\\au-query.js\' --tasks check"',
    sentence, { cli: 'C:/kit with space/au-query.js' });
  assert.equal(review([wrapped], submitted).analyzerFormat, 'output');
  const jsonl = shell(cmd + ' --tasks --jsonl', JSON.stringify({ tool: 'aurelia_check', value: { summary: sentence } }));
  assert.equal(review([jsonl], submitted).analyzerFormat, 'json');
  const piped = shell('Get-Content requests.jsonl | ' + cmd + ' --tasks --jsonl',
    JSON.stringify({ tool: 'aurelia_check', value: { summary: sentence } }));
  assert.equal(review([piped], submitted).analyzerFormat, 'json');
  assert.throws(() => review([shell('Get-Content requests.txt | ' + cmd + ' --tasks --jsonl')], submitted));
  const ordinary = shell('Get-Content page.html');
  assert.equal(review([ordinary], { ordinary: { event: 1, hash } }).ordinaryFormat, 'output');
});

test('the exec trace does not establish exposure even when help or a tool call completes', () => {
  const menu = shell('node C:/kit/au-query.js --tasks list', 'check: Check saved sources');
  for (const trace of [[], [menu], [tool({ content: [{ type: 'text', text: sentence }] })]]) {
    assert.equal(review(trace, {}).discovery, 'unknown');
    for (const discovery of ['search', 'visible', 'not-visible']) {
      assert.throws(() => review(trace, { discovery }), /exposure/u);
    }
  }
});

test('only the assigned task-default CLI can supply task findings without a mode switch', () => {
  const cmd = 'node C:/kit/au-query.js';
  const current = { ...cli, defaultTasks: true };
  for (const suffix of [' check', ' --tasks check', ' aurelia_migration']) {
    const row = shell(cmd + suffix, sentence, current);
    assert.equal(review([row], submitted).analyzerFormat, 'output');
  }
  for (const [command, expected] of [
    [cmd + ' --expert app-query', 'expert'],
    [cmd + ' --expert --jsonl', 'expert'],
    [cmd + ' --tasks --expert app-query', 'unknown'],
    [cmd + ' check --expert', 'unknown'],
    [cmd + ' --jsonl', 'unknown'],
    [cmd + ' check --help', 'menu'],
    ['node C:/other/au-query.js check', 'unassigned'],
  ]) {
    const row = shell(command, sentence, current);
    assert.equal(row.witness.cliMode, expected, command);
    assert.throws(() => review([row], submitted));
  }
  const json = JSON.stringify({ tool: 'aurelia_check', value: { summary: sentence } });
  assert.equal(review([shell(cmd + ' --jsonl', json, current)], submitted).analyzerFormat, 'json');
  assert.throws(() => review([shell(cmd + ' --expert --jsonl', json, current)], submitted));
  assert.throws(() => review([shell(cmd + ' check')], submitted));
});

test('a command event with no exit code does not establish an analyzer invocation', () => {
  const operation = { ...shell('node C:/kit/au-query.js --tasks check', ''), status: 'failed' };
  const denied = { ...operation, exitCode: null };
  assert.throws(() => review([denied], { operation: 1 }), /Invalid audit/u);
  assert.throws(() => review([denied], submitted), /Invalid audit/u);
  assert.equal(review([{ ...operation, exitCode: 1 }], { operation: 1 }).operation, 1);
});
