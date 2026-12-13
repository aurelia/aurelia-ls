import assert from 'node:assert/strict';
import test from 'node:test';
import { instructions, sha256 } from './design.mjs';
import { clientArgs } from './client.mjs';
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
