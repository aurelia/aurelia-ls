import assert from 'node:assert/strict';
import { lstatSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fixtureInputs } from '../release-hosts/install.mjs';
import { dispatchPaths, stageDispatchHistory } from './dispatch.mjs';

const read = file => readFileSync(file, 'utf8');

function stage(t) {
  const parent = mkdtempSync(path.join(realpathSync(tmpdir()), 'dispatch history-'));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  return stageDispatchHistory(parent);
}

// fixtureInputs omits node_modules. A fresh createRequire can still return
// the previous package from Node's process cache. Observe the actual link.
function snapshot(h) {
  const files = fixtureInputs(h.root);
  const target = lstatSync(h.link, { throwIfNoEntry: false });
  if (!target) return { ...files, link: null };
  assert.ok(target.isSymbolicLink());
  const selected = realpathSync.native(path.join(h.link, 'index.js'));
  assert.ok(selected === h.entry || selected === h.night);
  for (const name of ['package.json', 'shift.html']) {
    assert.equal(realpathSync.native(path.join(h.link, name)), path.join(path.dirname(selected), name));
  }
  return { ...files, link: selected };
}

test('the staged application exercises both shift identities and actual nested reads', t => {
  const h = stage(t);
  assert.match(read(h.main), /import \{ Shift \} from '@dispatch\/shift'/);
  assert.match(read(h.config), /preserveSymlinks: false/);
  for (const [file, name, driver, first] of [
    [h.entry, '@dispatch/shift', 'Alex', 'North'],
    [h.night, '@dispatch/night', 'Noah', 'Coast'],
  ]) {
    const dir = path.dirname(file);
    const pkg = JSON.parse(read(path.join(dir, 'package.json')));
    assert.equal(pkg.name, name);
    assert.equal(pkg.exports, './index.js');
    const script = read(file);
    assert.ok(script.includes(`driver = '${driver}'`));
    assert.ok(script.includes(`trips = [{ destination: '${first}'`));
    assert.match(script, /gift = 'Sam'.*recipientName = 'Jo'/s);
    assert.match(script, /batch\(.*trips\.unshift\(.*'West'.*batch\(.*expanded = true.*trips\.shift\(\)/s);
    const template = read(path.join(dir, 'shift.html'));
    assert.ok(template.includes('<output id="driver">${driver}</output>'));
    assert.ok(template.includes('<let recipient_name.bind="gift"></let>'));
    assert.ok(template.includes('<p id="recipient">${recipientName}</p>'));
    assert.match(template, /if\.bind="expanded".*\$\{trips\[0\]\.destination\}.*<header>Next: \$\{trips\[0\]\.destination\}/s);
    assert.ok(template.includes('click.trigger="reconcile()"'));
  }
});

test('each step changes just its own input; only attach-first exposes the broken binding', t => {
  const h = stage(t);
  const original = snapshot(h);
  assert.equal(original.link, h.entry);
  const script = 'vendor/night/index.js';
  const view = 'vendor/night/shift.html';
  const manifest = 'vendor/night/package.json';
  const config = 'vite.config.ts';
  const originalClass = read(h.night);
  const originalView = read(path.join(h.root, view));
  const ends = [];
  for (const [steps, expected, mismatches] of [
    [dispatchPaths.attachFirst, ['link', script, config, manifest, view], ['rename', 'preserve', 'rekey']],
    [dispatchPaths.editFirst, [manifest, config, script, view, 'link'], []],
  ]) {
    let before = original;
    const advance = step => {
      h.apply(step);
      const after = snapshot(h);
      const changed = [...new Set([...Object.keys(before), ...Object.keys(after)])]
        .filter(key => before[key] !== after[key]);
      before = after;
      assert.equal(changed.length, 1, step);
      return changed[0];
    };
    const exposed = [];
    assert.deepEqual(steps.map(step => {
      const changed = advance(step);
      if (read(path.join(h.link, 'index.js')).includes("leader = 'Noah'")
        && read(path.join(h.link, 'shift.html')).includes('${driver}')) exposed.push(step);
      return changed;
    }), expected);
    assert.deepEqual(exposed, mismatches);
    assert.equal(before.link, h.night);
    assert.match(read(h.config), /preserveSymlinks: true/);
    assert.equal(read(h.night), originalClass.replace('driver =', 'leader ='));
    assert.equal(read(path.join(h.link, 'shift.html')), originalView.replace('${driver}', '${leader}'));
    assert.equal(JSON.parse(read(path.join(h.link, 'package.json'))).name, '@dispatch/relief');
    ends.push(before);
    assert.deepEqual(dispatchPaths.restore.map(advance), [manifest, config, view, script, 'link']);
    assert.deepEqual(before, original);
  }
  assert.deepEqual(ends[0], ends[1]);
});

test('detach, repeated saves and unexpected external edits remain distinct', t => {
  const h = stage(t);
  const original = snapshot(h);
  h.apply('detach');
  assert.deepEqual(snapshot(h), { ...original, link: null });
  h.apply('night');
  assert.deepEqual(snapshot(h), { ...original, link: h.night });
  h.apply('repair');
  const held = snapshot(h);
  h.apply('repair');
  assert.deepEqual(snapshot(h), held);
  writeFileSync(h.night, 'other work');
  assert.throws(() => h.apply('rename'), /Unexpected change/);
  assert.throws(() => h.apply('unknown'), /Unknown dispatch step/);
  assert.equal(read(h.night), 'other work');
});
