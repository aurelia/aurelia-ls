// Cheap source-only replay: node --test scripts/release-migration-history.test.mjs
import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { migrationHistory, stageMigrationSources } from './release-migration-history.mjs';

function workspace(t) {
  const { root, alphaRoot, betaRoot } = stageMigrationSources();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const alpha = path.join(alphaRoot, 'src/app.ts');
  const file = name => path.join(betaRoot, 'src', name);
  return { root, alpha, file, read: name => readFileSync(file(name), 'utf8') };
}

test('two save orders produce identical inputs and preserve the other same-spelling sites', t => {
  const { root, read } = workspace(t);
  const h = migrationHistory(root);
  const initial = h.inspect();
  assert.equal(Object.keys(initial.files).length, 19);
  assert(!Object.keys(initial.files).some(file => /README|pressure|receipt|history/.test(file)));
  const link = h.save('link');
  assert.deepEqual(link.changed, ['apps/beta/src/app.html']);
  const pair = h.save('pair');
  assert.deepEqual(pair.changed, ['apps/beta/src/app.html', 'apps/beta/src/app.ts']);
  assert.match(read('app.html'), /id="bare" load="route: reports"/);
  assert.match(read('app.html'), /id="copy" load="reports"/);
  assert.match(read('app.ts'), /bare\(\) .*load\(\{ component: 'reports' \}\)/);
  assert.match(read('app.ts'), /repeat\(\) .*load\('reports'\)/);
  assert.equal(h.save('movedPair').touched, 'apps/beta/src/app.ts');
  assert.match(read('app.ts'), /id: 'reports', path: 'vault'/);
  assert.deepEqual(h.save('pair'), pair);
  assert.deepEqual(h.save('link').files, link.files);
  assert.deepEqual(h.save('base').files, initial.files);
  assert.deepEqual(h.save('call').changed, ['apps/beta/src/app.ts']);
  assert.deepEqual(h.save('pair').files, pair.files);
  h.save('call');
  assert.deepEqual(h.save('base').files, initial.files);
});

test('hold one placement change at identical leaf offsets and distinguish the independent near misses', t => {
  const { root, read } = workspace(t);
  const h = migrationHistory(root);
  const initial = h.inspect();
  const branches = read('branches.ts');
  assert.deepEqual(h.save('south').changed, ['apps/beta/src/branches.ts']);
  const changed = read('branches.ts');
  assert.equal(changed.length, branches.length);
  assert.equal(changed.replace("path: 'exports'", "path: 'reports'"), branches);
  assert(changed.indexOf("path: 'exports'") > branches.indexOf('export class North'));
  h.save('base');
  for (const [step, name, witness] of [
    ['leaf', 'leaf.html', 'id="parent" load="route: ../reports"'],
    ['sibling', 'branches.ts', "sibling() { return this.local.load({ component: '../reports' }); }"],
    ['named', 'app.html', '<au-viewport name="main">'],
    ['moved', 'app.ts', "id: 'reports', path: 'vault'"],
  ]) {
    assert.deepEqual(h.save(step).changed, ['apps/beta/src/' + name]);
    assert(read(name).includes(witness));
    assert.deepEqual(h.save('base').files, initial.files);
  }
  for (const [steps, target] of [
    [['path', 'pathPair', 'movedPathPair'], 'archive'],
    [['pathCall', 'pathPair'], 'archive'],
    [['wrong', 'wrongPair'], 'report-list'],
  ]) {
    for (const step of steps) h.save(step);
    assert(read('app.html').split('\n').find(line => line.includes('id="bare"')).includes(target));
    assert(read('app.ts').split('\n').find(line => line.includes('bare()')).includes(target));
    for (const step of [...steps.slice(0, -1).reverse(), 'base']) h.save(step);
    assert.deepEqual(h.inspect(), initial);
  }
});

test('flip only the second mount id and reverse it independently of unrelated text', t => {
  const { root, read } = workspace(t);
  const h = migrationHistory(root);
  const initial = h.inspect();
  const menu = read('app.html');
  assert.throws(() => h.save('dissent'), /exactly one/);
  const matched = h.save('matched');
  assert.deepEqual(matched.changed, ['apps/beta/src/branches.ts']);
  const branches = read('branches.ts');
  const archive = "{ id: 'reports', path: 'archive', component: BranchArchive }";
  const leaf = "{ path: 'new', component: Leaf }";
  assert.equal(branches.split(leaf + ',\n  ' + archive).length, 3);
  assert(read('leaf.html').includes('id="parent" load="../reports"'));
  assert(branches.includes("sibling() { return this.local.load('../reports'); }"));

  const dissent = h.save('dissent');
  const changed = read('branches.ts');
  const south = changed.indexOf("id: 'records'");
  assert(south > changed.indexOf('export class North') && south < changed.indexOf('export class South'));
  assert.equal(changed.length, branches.length);
  assert.equal(changed.replace("id: 'records'", "id: 'reports'"), branches);
  const both = h.save('dissentLabel');
  assert.equal(both.touched, 'apps/beta/src/app.html');
  assert.equal(read('app.html').replace('>Offsite</a>', '>Outside</a>'), menu);
  assert.equal(read('branches.ts'), changed);
  const label = h.save('matchedLabel');
  assert.equal(read('branches.ts'), branches);
  assert.equal(label.files[both.touched], both.files[both.touched]);
  assert.deepEqual(h.save('matched').files, matched.files);
  h.save('matchedLabel');
  assert.deepEqual(h.save('dissentLabel').files, both.files);
  assert.deepEqual(h.save('dissent').files, dissent.files);
  h.save('matched');
  assert.deepEqual(h.save('base').files, initial.files);
});

test('reject a stale step or a changed neighbor without erasing any external edit', t => {
  const { root, alpha, file, read } = workspace(t);
  const h = migrationHistory(root);
  assert.throws(() => h.save('pair'), /exactly one/);
  assert.throws(() => h.save('absent'), /Unknown migration checkpoint/);
  const link = h.save('link');
  for (const changed of [alpha, file('app.ts'), file('app.html'), file('calls.js'), file('new.ts')]) {
    const original = existsSync(changed) ? readFileSync(changed, 'utf8') : null;
    writeFileSync(changed, (original ?? '') + '// external write');
    const saved = h.inspect();
    assert.equal(saved.unexpected.length, 1);
    assert.throws(() => h.save('pair'), /changed outside/);
    assert.deepEqual(h.inspect(), saved);
    if (original == null) rmSync(changed);
    else writeFileSync(changed, original);
  }
  assert.deepEqual(h.inspect().files, link.files);
  h.save('base');
  writeFileSync(alpha, read('app.ts'));
  assert.throws(() => migrationHistory(root), /Unexpected initial input: apps\/alpha\/src\/app.ts/);
});
