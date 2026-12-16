import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { instructions, read, sha256 } from './design.mjs';
import { clientArgs } from './client.mjs';
import { audit, auditTemplate, evidence } from './evidence.mjs';
import { blocks } from './results.mjs';
import { checkAssignment, checkPlan, installedStack, screenDesign } from './screen.mjs';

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
    type: 'command_execution', command: `& node "${arms.f.cli}" --tasks ` + command, aggregated_output: output,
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
  const pin = {
    revision: 'c'.repeat(40), serverSha256: sha256('sdk'), cliSha256: sha256('cli'),
    archiveSha256: sha256('archive'), pinSha256: sha256('review'),
  };
  const stack = {
    consumer: 'C:/kit with space', server: 'C:/kit with space/au-tasks.js', cli: 'C:/kit with space/au-query.js',
    pin: { ...pin, archive: '/private/pair.tgz', pinFile: '/private/review.json' },
  };
  const plan = {
    ...screenDesign(neutral, 'main', stack.server, stack.cli, stack.pin),
    records, stack, timeout: 1, clientHash: 'client', kitHash: 'kit',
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
  assert(!JSON.stringify(masked).includes(pin.pinSha256));
  const template = run('audit', '--audit-template');
  assert.equal(Object.keys(template).length, 18);
  const votes = path.join(root, 'votes.json');
  writeFileSync(votes, JSON.stringify(decisions));
  const { summary, data, candidate } = run('report', '--audit', path.join(root, 'audit'), '--decisions', votes);
  assert.deepEqual(candidate, pin);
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

function reviewedPair(t, layout) {
  const root = mkdtempSync(path.join(tmpdir(), 'screen-review-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const consumer = path.join(root, 'test consumer');
  const modules = path.join(consumer, 'node_modules');
  const pkg = path.join(modules, '@aurelia-ls', 'mcp');
  const put = (file, value) => {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
  };
  const server = 'throw Error("do not run server");';
  const cli = 'throw Error("do not run CLI");';
  const chunks = layout ? ['au-core-TEXT1234.js', 'au-core-PEER5678.js'] : [];
  for (const dir of [pkg, path.join(root, 'package')]) {
    put(path.join(dir, layout ? 'au-mcp.js' : 'au-tasks.js'), server);
    put(path.join(dir, 'au-query.js'), cli);
    for (const name of chunks) put(path.join(dir, name), 'throw Error("' + name + '");');
  }
  put(path.join(pkg, 'docs/aurelia-user-docs.manifest.json'), { source: { sourceRevision: design('main').revisions.rc2 } });
  for (const key of ['@modelcontextprotocol/sdk', 'zod', 'typescript']) {
    put(path.join(modules, key, 'package.json'), { version: key === 'typescript' ? '5.9.3' : 'test' });
  }
  const archive = 'test pair.tgz';
  execFileSync('tar', ['-czf', archive, 'package'], { cwd: root, windowsHide: true });
  const bytes = readFileSync(path.join(root, archive));
  const integrity = 'sha512-' + createHash('sha512').update(bytes).digest('base64');
  const lock = path.join(consumer, 'package-lock.json');
  const setLock = value => put(lock, { packages: { 'node_modules/@aurelia-ls/mcp': { integrity: value } } });
  setLock(integrity);
  const pinFile = path.join(root, 'review.json');
  const pin = {
    ...(layout ? { layout } : {}),
    revision: 'a'.repeat(40), archive, archiveSha256: sha256(bytes),
    serverSha256: sha256(server).toUpperCase(), cliSha256: sha256(cli),
  };
  put(pinFile, pin);
  // Exercise the real preview command against synthetic hashes only.
  const scripts = path.join(root, 'scripts', 'agent-study');
  for (const name of ['screen.mjs', 'books.mjs', 'design.mjs']) {
    put(path.join(scripts, name), readFileSync(path.join(import.meta.dirname, name), 'utf8'));
  }
  put(path.join(root, 'fixtures', 'agent-eval', 'second.json'), neutral);
  const preview = JSON.parse(execFileSync(process.execPath, [
    path.join(scripts, 'screen.mjs'), consumer, '--pin', pinFile,
  ], { encoding: 'utf8', windowsHide: true }));
  assert.equal(preview.mode, 'preview');
  assert.deepEqual(preview.sources, screenDesign(neutral, 'main', preview.stack.server, preview.stack.cli, preview.stack.pin).sources);
  return { root, consumer, pkg, put, server, cli, chunks, archive, bytes, integrity, setLock, pinFile, pin, preview };
}

test('a reviewed task-default archive pins the shared implementation and both launchers', t => {
  const { consumer, pkg, put, server, cli, chunks, pinFile, pin, preview } = reviewedPair(t, 'task-default');
  const { arms, stack } = preview;
  assert.equal(stack.server, path.join(pkg, 'au-mcp.js'));
  assert.equal(stack.pin.layout, pin.layout);
  assert.deepEqual(stack.pin.coreSha256, Object.fromEntries(chunks.map(name => [name, sha256('throw Error("' + name + '");')])));
  assert.equal(arms.m.server, stack.server);
  assert.equal(arms.m.digest, sha256(server));
  assert.equal(arms.f.digest, sha256(cli));
  assert.equal(arms.f.defaultTasks, true);
  assert.equal(arms.l.defaultTasks, true);
  assert(arms.f.hint.includes('node "' + stack.cli + '"'));
  assert(!arms.f.hint.includes('--tasks'));
  const launch = 'node "' + stack.cli + '" migration';
  assert.equal(evidence({ type: 'command_execution', command: launch }, arms.f).cliMode, 'task');
  assert.equal(evidence({ type: 'command_execution', command: launch }, { cli: stack.cli }).cliMode, 'expert');

  const plan = { ...screenDesign(neutral, 'main', stack.server, stack.cli, stack.pin), stack };
  const changed = structuredClone(plan);
  delete changed.arms.f.defaultTasks;
  assert.throws(() => checkPlan(changed, plan.screen.jobs[0]), /Screen changed: arms/u);
  put(pinFile, { ...pin, layout: 'detected' });
  assert.throws(() => installedStack(consumer, pinFile));
  put(pinFile, pin);
  put(stack.server, cli);
  assert.throws(() => installedStack(consumer, pinFile), /frozen task MCP/u);
  put(stack.server, server);
  put(path.join(pkg, chunks[1]), 'other code');
  assert.throws(() => installedStack(consumer, pinFile), /shared implementation/u);
  put(path.join(pkg, chunks[1]), 'throw Error("' + chunks[1] + '");');
  put(path.join(pkg, 'au-core-EXTRA123.js'), 'unexpected');
  assert.throws(() => installedStack(consumer, pinFile), /shared implementation/u);
});

test('an operator must select one reviewed archive pair, frozen through staging and records', t => {
  const { root, consumer, pkg, put, server, cli, archive, bytes, integrity, setLock, pinFile, pin, preview } = reviewedPair(t);
  assert.throws(() => installedStack(consumer), /frozen task MCP/u);
  const { stack } = preview;
  assert.equal(stack.server, path.join(pkg, 'au-tasks.js'));
  assert(!Object.hasOwn(stack.pin, 'layout'));
  assert(!Object.hasOwn(stack.pin, 'coreSha256'));
  assert.deepEqual(preview.arms.f, {
    cli: stack.cli, digest: pin.cliSha256, hint: 'A local Aurelia analyzer is available via node "' + stack.cli + '" --tasks.',
  });
  assert.equal(stack.pin.pinSha256, sha256(JSON.stringify(pin)));
  assert.equal(stack.pin.archiveSha256, sha256(bytes));
  for (const name of ['n', 'm', 'd']) assert.equal(preview.arms[name].digest, sha256(server));
  for (const name of ['f', 'l']) assert.equal(preview.arms[name].digest, sha256(cli));
  const client = path.join(root, 'client.txt');
  put(client, 'inert');
  put(path.join(root, 'kit.json'), {});
  const plan = {
    ...screenDesign(neutral, 'main', stack.server, stack.cli, stack.pin), stack,
    client, clientHash: sha256('inert'), kit: root, kitHash: sha256('{}'),
  };
  const job = 'panels.main.1.a';
  checkPlan(plan, job);
  const record = {
    task: 'panels', name: 'a', rep: 1, variant: 'main', job, definition: { prompt: 'panels', sourceDigest: hashes.panels.main },
    clientHash: plan.clientHash, kitHash: plan.kitHash, planHash: sha256(JSON.stringify(plan)), stack,
    toolHash: null, initial: { instructions: null },
  };
  checkAssignment(plan, record);
  const altered = structuredClone(record);
  altered.stack.pin.cliSha256 = sha256('different');
  assert.throws(() => checkAssignment(plan, altered));
  const mixed = structuredClone(plan);
  mixed.arms.l.digest = design('main').arms.l.digest;
  assert.throws(() => checkPlan(mixed, job), /Screen changed/u);
  put(pinFile, JSON.stringify(pin) + '\n');
  assert.throws(() => checkPlan(plan, job), /Reviewed pair or installation changed/u);
  put(pinFile, { ...pin, cliSha256: 'not-a-digest' });
  assert.throws(() => installedStack(consumer, pinFile));
  put(pinFile, { ...pin, auto: true });
  assert.throws(() => installedStack(consumer, pinFile));
  put(pinFile, { ...pin, cliSha256: sha256('spliced') });
  put(stack.cli, 'spliced');
  assert.throws(() => installedStack(consumer, pinFile), /archive task CLI mismatch/u);
  put(pinFile, pin);
  assert.throws(() => checkPlan(plan, job), /matching task CLI/u);
  put(stack.cli, cli);
  setLock('sha512-other');
  assert.throws(() => checkPlan(plan, job), /reviewed archive/u);
  setLock(integrity);
  put(path.join(root, archive), 'changed');
  assert.throws(() => checkPlan(plan, job), /Reviewed archive changed/u);
});
