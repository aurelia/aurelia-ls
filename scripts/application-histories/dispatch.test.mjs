import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { dispatchPaths, stageDispatchHistory } from './dispatch.mjs';

const read = file => readFileSync(file, 'utf8');

test('attach-first and edit-first reach the same bytes and physical provider via different broken states', t => {
  const parent = mkdtempSync(path.join(realpathSync(tmpdir()), 'dispatch history-'));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  const h = stageDispatchHistory(parent);
  const files = [h.main, h.config, ...[h.entry, h.night].flatMap(file =>
    ['index.js', 'shift.html', 'package.json'].map(name => path.join(path.dirname(file), name)))];
  const snapshot = () => ({ target: realpathSync(h.link), files: files.map(read) });
  const initial = snapshot();
  assert.equal(initial.target, path.dirname(h.entry));
  assert.match(read(h.entry), /driver = 'Alex'/);
  const ends = [];
  for (const steps of [dispatchPaths.attachFirst, dispatchPaths.editFirst]) {
    let mismatched = false;
    for (const step of steps) {
      h.apply(step);
      const current = realpathSync(h.link);
      const script = read(path.join(current, 'index.js'));
      const view = read(path.join(current, 'shift.html'));
      if (script.includes("leader = 'Noah'") && view.includes('${driver}')) mismatched = true;
    }
    assert.equal(mismatched, steps === dispatchPaths.attachFirst);
    assert.equal(realpathSync(h.link), path.dirname(h.night));
    assert.match(read(h.config), /preserveSymlinks: true/);
    assert.match(read(h.night), /leader = 'Noah'/);
    assert.match(read(path.join(h.link, 'shift.html')), /\$\{leader\}/);
    assert.equal(JSON.parse(read(path.join(h.link, 'package.json'))).name, '@dispatch/relief');
    ends.push(snapshot());
    for (const step of dispatchPaths.restore) h.apply(step);
    assert.deepEqual(snapshot(), initial);
  }
  assert.deepEqual(ends[0], ends[1]);
  h.apply('detach');
  assert.throws(() => realpathSync(h.link), { code: 'ENOENT' });
  h.apply('night');
  assert.equal(realpathSync(h.link), path.dirname(h.night));
  writeFileSync(h.night, 'other work');
  assert.throws(() => h.apply('rename'), /Unexpected change/);
  assert.throws(() => h.apply('unknown'), /Unknown dispatch step/);
  assert.equal(read(h.night), 'other work');
});
