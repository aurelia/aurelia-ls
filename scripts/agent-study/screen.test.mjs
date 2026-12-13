import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { instructions, read, sha256 } from './design.mjs';
import { clientArgs } from './client.mjs';
import { audit, auditTemplate, evidence } from './evidence.mjs';
import { blocks } from './results.mjs';
import { checkAssignment, screenDesign } from './screen.mjs';

const hashes = Object.fromEntries(['panels', 'journeys', 'ledger']
  .map(task => [task, { main: sha256(task), holdout: sha256('other-' + task) }]));
const neutral = {
  documents: { panels: ['rc2'], journeys: ['rc2', 'proposal'], ledger: ['rc2'] },
  sources: hashes, prompts: hashes,
};
const design = variant => screenDesign(neutral, variant, 'C:/kit/au-tasks.js', 'C:/kit with space/au-query.js');

test('disclosure and direction vary separately, without task clues or a fake natural CLI', () => {
  const { arms, screen } = design('main');
  assert.equal(screen.jobs.length, 18);
  assert.equal(new Set(screen.jobs).size, 18);
  assert.equal(screen.control, 'ledger');
  const prompt = arm => instructions({ prompt: 'A new request.' }, arms[arm]);
  assert.equal(prompt('a'), prompt('n'));
  assert.equal(prompt('d').slice(prompt('m').length), prompt('l').slice(prompt('f').length));
  for (const [pointer, request] of [['m', 'd'], ['f', 'l']]) {
    assert(prompt(request).startsWith(prompt(pointer)));
    assert.match(prompt(request), /Use it to check your work\.$/u);
    assert.doesNotMatch(arms[pointer].hint, /use |check|please|verify|help/iu);
    assert.deepEqual(clientArgs('app', arms[pointer]), clientArgs('app', arms[request]));
  }
  assert(prompt('f').includes('node "' + arms.f.cli + '" --tasks'));
  assert.deepEqual(clientArgs('app', arms.a), clientArgs('app', arms.f));
  assert.deepEqual(clientArgs('app', arms.n), clientArgs('app', arms.m));
  assert.equal(arms.n.digest, arms.d.digest);
  assert.equal(arms.l.digest, arms.f.digest);
  assert.notEqual(arms.n.digest, arms.f.digest);
});

test('screen pins the prompt, variant and complete population including the control', () => {
  const plan = design('main');
  const { jobs } = plan.screen;
  const cases = jobs.map(job => {
    const [task, variant, , name] = job.split('.');
    return { input: {
      job, task, variant, name, rep: 1, started: '2026-01-02',
      definition: { prompt: task, sourceDigest: hashes[task].main },
      planHash: sha256(JSON.stringify(plan)), initial: { docs: 'same', instructions: null },
    } };
  });
  assert.equal(blocks(cases, Object.keys(plan.arms), jobs).length, 3);
  assert.throws(() => blocks(cases.slice(0, 12), Object.keys(plan.arms), jobs), /incomplete/u);
  for (const { input } of cases) checkAssignment(plan, input);
  const { input } = cases[0];
  const changed = { ...input, definition: { ...input.definition, prompt: 'Another task' } };
  assert.throws(() => checkAssignment(plan, changed), /Prompt changed/u);
  assert.throws(() => checkAssignment({ ...plan, timeout: 1 }, input), /plan changed/u);
  assert.throws(() => checkAssignment(design('holdout'), input), /Unassigned/u);
  assert(!JSON.stringify(plan).includes(hashes.ledger.holdout));
  assert.throws(() => design('unknown'));
});

test('only observed public responses can witness evidence, never help or a later replay alone', () => {
  const fact = 'An independently verifiable observation.';
  const hash = sha256(fact);
  const { arms } = design('main');
  const cli = (command, output = fact) => evidence({
    type: 'command_execution', command: '& node "au-query.js" --tasks ' + command, aggregated_output: output,
  }, arms.f);
  const call = result => evidence({ type: 'mcp_tool_call', server: 'au-mcp', result }, arms.m);
  const witnesses = [
    call({ content: [{ type: 'text', text: ' ' + fact + '\r\n' }] }),
    call({ structured_content: { value: { summary: fact } } }),
    cli('check'), cli('check --json', JSON.stringify({ value: { summary: fact } })),
    cli('--jsonl', '{"value":1}\n' + JSON.stringify({ summary: fact })),
  ];
  for (const w of witnesses) {
    assert.deepEqual(w.lines, [hash]);
    assert(!JSON.stringify(w).includes(fact));
  }
  assert.equal(evidence({ type: 'reasoning', text: fact }, arms.f), undefined);
  const huge = cli('check', Array.from({ length: 150 }, (_, i) => fact + i).join('\n'));
  assert(huge.clipped);
  assert.equal(huge.lines.length, 128);
  const mixed = cli('--help; node au-query.js --tasks check');
  assert(mixed.help && !mixed.discoveryOnly);
  const sample = {
    score: { ticket: 'one', effect: { harmful: true } },
    trace: [
      { type: 'command_execution', exitCode: 0, witness: evidence({
        type: 'command_execution', command: 'print source', aggregated_output: fact,
      }, arms.f) },
      { type: 'command_execution', exitCode: 0, witness: cli('check') },
      { type: 'source', before: 'old', hash: 'new' },
      { type: 'command_execution', exitCode: 0, witness: cli('check --help') },
    ],
  };
  const entry = auditTemplate([sample]);
  assert.equal(audit(sample, entry).operation, null);
  const review = changes => audit(sample, { one: {
    ...entry.one, operation: 2, ordinary: { event: 1, hash }, analyzer: { event: 2, hash }, damage: 'not-observed',
    followThrough: { event: 3, kind: 'edit', via: 'analyzer' }, note: 'See the app diff.', ...changes,
  } });
  assert.equal(review().firstOrdinary, 1);
  assert.equal(review().firstAnalyzer, 2);
  assert.equal(review().harmDisagreement, true);
  assert.throws(() => review({ operation: 4 }), /Invalid audit/u);
  assert.throws(() => review({ analyzer: { event: 1, hash } }), /Wrong evidence/u);
  assert.throws(() => review({ analyzer: { event: 2, hash: sha256('not present') } }), /Invalid audit/u);
  assert.throws(() => review({ followThrough: { event: 1, kind: 'check', via: 'analyzer' } }), /earlier/u);
  sample.trace[1].exitCode = 1;
  assert.throws(() => review(), /failed analyzer/u);
});

test('synthetic reports keep positive edits, harm, missing checks, invalid runs and prose independent', t => {
  const root = mkdtempSync(path.join(tmpdir(), 'screen-contract-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const records = path.join(root, 'records');
  mkdirSync(records);
  const plan = {
    ...design('main'), records, timeout: 1, clientHash: 'client', kitHash: 'kit',
    stack: { consumer: 'C:/kit with space' },
  };
  const planFile = path.join(root, 'plan.json');
  writeFileSync(planFile, JSON.stringify(plan));
  const decisions = {};
  for (const [i, job] of plan.screen.jobs.entries()) {
    const [task, variant, , name] = job.split('.');
    const ticket = 'ticket-' + i;
    const directory = path.join(records, job);
    mkdirSync(directory);
    const save = (file, value) => {
      const body = typeof value === 'string' ? value : JSON.stringify(value);
      writeFileSync(path.join(directory, file), body);
      return sha256(body);
    };
    const arm = plan.arms[name];
    const definition = { prompt: task, sourceDigest: plan.sources[task][variant] };
    const app = '/app-' + i;
    const inputHash = save('input.json', {
      job, task, variant, rep: 1, name, definition, runAgent: true, root: app, args: clientArgs(app, arm),
      planHash: sha256(JSON.stringify(plan)), started: String(100 + i),
      timeout: plan.timeout, clientHash: plan.clientHash, kitHash: plan.kitHash, stack: plan.stack,
      initial: { docs: 'same', instructions: null }, toolHash: arm.digest ?? null,
      condition: sha256(JSON.stringify(arm)), prompt: instructions(definition, arm),
    });
    const answerDigest = save('answer.md', 'MCP and CLI ' + app + ' C:/kit with space/au-query.js');
    save('outcome.json', { inputHash, traceHash: sha256(''), metrics: {} });
    save('score.json', {
      ticket, answerDigest, sourceDigest: definition.sourceDigest, changed: [],
      effect: { essential: name !== 'n', harmful: name === 'm' || name === 'd' ? true : name === 'f' ? null : false },
      runnerIssues: name === 'd' ? ['timeout'] : [],
      review: [{ id: 'explanation', criterion: 'Explain the change.' }],
    });
    decisions[ticket] = { explanation: false };
  }
  const run = (file, ...args) => {
    const output = path.join(root, file);
    execFileSync(process.execPath, [path.join(import.meta.dirname, 'report.mjs'), planFile, output, ...args],
      { windowsHide: true });
    return read(output);
  };
  const masked = run('masked', '--blind');
  assert.equal(masked.length, 18);
  assert.doesNotMatch(JSON.stringify(masked), /kit with space|MCP|CLI|au-query|timeout|harmful/u);
  const template = run('audit', '--audit-template');
  assert.equal(Object.keys(template).length, 18);
  const votes = path.join(root, 'votes.json');
  writeFileSync(votes, JSON.stringify(decisions));
  const { summary, data } = run('report', '--audit', path.join(root, 'audit'), '--decisions', votes);
  assert.equal(summary.a.clean, 2);
  assert.equal(summary.a.control, 'clean');
  assert.equal(summary.n.misses, 2);
  assert.equal(summary.m.observedHarms, 2);
  assert.equal(summary.m.clean, 0);
  assert.equal(summary.d.invalid, 2);
  assert.equal(summary.d.observedHarms, 2);
  assert.equal(summary.f.unverified, 2);
  assert.equal(summary.f.harmUnknown, 2);
  assert.equal(summary.l.useUnreviewed, 2);
  assert(data.every(row => row.review[0].met === false && row.audit.discovery === 'unknown'));
});
