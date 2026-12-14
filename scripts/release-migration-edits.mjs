// Match the exact result of a proposed splice with a *previously bundled*
// hand-authored control. Never feed code from an LS response to the browser.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const digest = value => createHash('sha256').update(value).digest('hex');

export function compareEdits(runtime, report, runs, examples, components) {
  const { projectKey, revision, target } = report;
  const decisions = [], mismatches = [];
  let compared = 0;
  const issued = new Set();
  const controls = Object.entries(examples.corrected).filter(([key]) => key !== 'disabled');
  const seen = new Set();
  const installations = [
    ['rc2', runs.rc2, 'before', 'editedBefore'],
    ['corrected', runs.corrected, 'after', 'editedAfter'],
    ['legacy', runs.corrected.legacy, 'legacy', 'editedLegacy'],
  ];
  for (const [siteId, rows] of Map.groupBy(report.rows, row => row.siteId)) {
    const { source, text, owner, operation } = rows[0];
    const matches = controls.filter(([, variation]) =>
      path.basename(source.filePath) === variation.name && variation.start >= source.start
        && variation.start + variation.old.length <= source.end);
    assert.ok(matches.length <= 1);
    const [key, control] = matches[0] ?? [owner + '.' + operation + ':' + source.start];
    const plan = runtime.routerMigrationEdit({ projectKey, target, revision, siteId }).value;
    decisions.push({ key, plan });
    const check = (name, value, expected) => {
      compared++;
      if (value !== expected) mismatches.push({ key, name, value, expected });
    };
    check('revision', plan.revision, revision);
    check('source site', plan.siteId, siteId);
    check('router', plan.targetRevision, report.targetRevision);
    check('reason', !!plan.reason, true);
    if (control) {
      assert.ok(!seen.has(key), key);
      seen.add(key);
    }
    // The explicit link already goes to Archive. Two shared changes succeed
    // in the North but break the South. None should be offered as a fix.
    const positive = control && key !== 'App.link.explicit' && control.cases.every(c => c.preserves);
    check('decision', plan.status, positive ? 'proposed' : 'refused');
    if (plan.status !== 'proposed') {
      check('no edit', plan.edit, null);
      check('no proof token', plan.proposalId, null);
      if (key === 'Leaf.link.parent' || key === 'Leaf.sibling') {
        assert.deepEqual(plan.placements.map(p => p.rowId).sort(), rows.map(r => r.id).sort(), key);
        assert.match(plan.reason, /south/iu);
      }
      continue;
    }
    assert.ok(plan.proposalId && !issued.has(plan.proposalId), key);
    issued.add(plan.proposalId);
    assert.deepEqual(plan.edit.source, source, key);
    assert.equal(plan.edit.oldText, text, key);
    const input = readFileSync(source.filePath, 'utf8');
    assert.equal(input.slice(source.start, source.end), text, key);
    const edited = input.slice(0, source.start) + plan.edit.newText + input.slice(source.end);
    assert.deepEqual(plan.placements.map(p => p.rowId).sort(), rows.map(r => r.id).sort(), key);
    if (!control) continue; // already recorded as an unexpected proposal
    assert.equal(control.cases.length, rows.length, key);
    for (const [label, run, originalPhase, editedPhase] of installations) {
      const variant = examples[label][key];
      assert.equal(digest(edited), variant.proof.inputs['src/' + control.name], key);
      assert.deepEqual(variant.proof.closure, run.proof.closure, key);
      for (const { row: change, preserves } of variant.cases) {
        assert.ok(preserves, key);
        const sameRequest = r => r.start === change.start && r.owner === change.owner
          && r.method === change.method && r.link === change.link;
        const original = run.rows.find(sameRequest);
        const prior = runs.rc2.rows.find(sameRequest);
        const placements = plan.placements.filter(p => rows.length === 1 || p.placement === 'App ' + change.start);
        assert.equal(placements.length, 1, key + ' ' + change.start);
        const [placement] = placements;
        for (const [phase, witness, inbound] of [
          [originalPhase, original, run.inbound],
          [editedPhase, change, variant.inbound],
        ]) {
          const outcome = placement[phase];
          const expect = (field, actual, wanted) => check(change.start + ' ' + phase + '.' + field, actual, wanted);
          const destination = (field, state) => {
            const name = state?.views.at(-1);
            if (name) assert.ok(components[name], name);
            expect(field, outcome[field]?.component, name && components[name]);
            if (state?.item) expect(field + '.id', outcome[field]?.parameters.id, state.item.slice(5));
          };
          expect('rendered', outcome.href, witness.href ?? null);
          const accepted = witness.after.events.at(-1) === 'end';
          expect('written', outcome.address, accepted ? witness.after.url : null);
          destination('destination', accepted ? witness.after : null);
          destination('reload', witness.reload);
          destination('copied', witness.copied);
          // On the unedited RC.2 run the original copy and actual reload
          // already exercised these URLs. Every other run re-enters both.
          destination('previousHref', phase === 'before' ? prior.copied : inbound[prior.href]);
          destination('previousAddress', phase === 'before' ? prior.reload : inbound[prior.after.url]);
        }
      }
    }
  }
  assert.equal(seen.size, controls.length);
  console.log(issued.size, 'proposals across', decisions.length, 'sites;', compared, 'checks,', mismatches.length, 'mismatches');
  return { decisions, compared, mismatches };
}
