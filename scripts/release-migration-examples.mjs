// Single-site, in-memory controls. These are authored *before* consulting any
// inventory, and are not an evaluator for arbitrary suggestions or projects.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { measureExample } from './release-migration-browser.mjs';
import { verifyMigration } from './release-migration-check.mjs';

const base = path.resolve(process.argv[2] ?? '');
const { apps } = JSON.parse(readFileSync(path.join(base, 'migration.json'), 'utf8'));
const evidence = JSON.parse(readFileSync(path.join(base, 'browser.json'), 'utf8'));
assert.ok(evidence.verified);
verifyMigration(evidence);
const fixture = fileURLToPath(new URL('../fixtures/release-migration/src/', import.meta.url));
const digest = value => createHash('sha256').update(value).digest('hex');
const branches = ['/north/new', '/south/new'];
const identity = "{ component: 'reports' }";
const examples = [
  // [witness, source, unique prefix, old token, control token, native requests]
  ...['bare', 'copy'].map(link => ['App.link.' + link, 'app.html', 'id="' + link + '" load="', 'reports', 'route: reports', [{ link }]]),
  ['App.link.explicit', 'app.html', 'id="explicit" load="', 'route: reports', 'archive', [{ link: 'explicit' }]],
  ['App.link.alias', 'app.html', 'id="alias" load="', 'summary', 'route: summary', [{ link: 'alias' }]],
  ['Guard.guard', 'app.ts', 'canLoad() { return ', "'reports'", identity, [{ method: 'guard' }]],
  ...['bare', 'repeat'].map(method => ['App.' + method, 'app.ts', method + '() { return this.router.load(', "'reports'", identity, [{ method }]]),
  ['App.alias', 'app.ts', 'alias() { return this.router.load(', "'summary'", "{ component: 'summary' }", [{ method: 'alias' }]],
  ['Actions.bare', 'calls.js', 'target.load(', "'reports'", identity, [{ method: 'bare', owner: 'action-page', start: '/actions' }]],
  ['North.link.local', 'branches.ts', 'north-layout\', template: \'<a id="local" load="', 'reports', 'route: reports',
    [{ link: 'local', start: '/north/new' }]],
  ['North.bare', 'branches.ts', 'export class North {\n  readonly local = resolve(IContextRouter);\n  bare() { return this.local.load(',
    "'reports'", identity, [{ method: 'bare', owner: 'north-layout', start: '/north/new' }]],
  ...['rooted', 'reset'].map(method => ['Leaf.' + method, 'branches.ts',
    method + '() { return this.' + (method === 'rooted' ? 'root' : 'local') + '.load(', "'reports'", identity,
    branches.map(start => ({ method, owner: 'leaf-page', start }))]),
  // A deliberately bad shared replacement: a win in North can be a loss in South.
  ['Leaf.link.parent', 'leaf.html', 'id="parent" load="', '../reports', 'route: ../reports', branches.map(start => ({ link: 'parent', start }))],
  ['Leaf.sibling', 'branches.ts', 'sibling() { return this.local.load(', "'../reports'", "{ component: '../reports' }",
    branches.map(start => ({ method: 'sibling', owner: 'leaf-page', start }))],
];

const releases = evidence.runs;
const results = { runs: {} };
const browser = await chromium.launch();
try {
  for (const label of ['rc2', 'redesign', 'corrected']) {
    if (!releases[label]) continue;
    const app = apps[label];
    const rows = results.runs[label] = {};
    for (const [file, hash] of Object.entries(releases[label].proof.inputs)) {
      assert.equal(digest(readFileSync(path.join(app.root, file))), hash);
      assert.equal(digest(readFileSync(path.join(fixture, path.basename(file)))), hash);
    }
    const main = path.join(app.root, 'src/main.ts');
    const disabled = readFileSync(main, 'utf8').replace('StandardConfiguration, RouterConfiguration);',
      'StandardConfiguration, RouterConfiguration.customize({ useHref: false }));');
    rows.disabled = await measureExample(browser, app, { file: main, text: disabled }, [{ link: 'address' }, { link: 'bare' }]);
    const [address, load] = rows.disabled.rows;
    assert.equal(address.documentNavigation, true);
    assert.equal(address.attribute, label === 'corrected' ? 'reports' : 'https://navigation.test/reports');
    assert.equal(load.documentNavigation, false);
    if (label === 'rc2') continue;
    for (const [key, name, prefix, old, value, requests] of examples) {
      const file = path.join(app.root, 'src', name);
      const source = readFileSync(file, 'utf8');
      const needle = (source.includes('\r\n') ? prefix.replaceAll('\n', '\r\n') : prefix) + old;
      assert.equal(source.split(needle).length, 2, key);
      const start = source.indexOf(needle) + needle.length - old.length;
      const text = source.slice(0, start) + value + source.slice(start + old.length);
      const run = await measureExample(browser, app, { file, text }, requests);
      assert.equal(run.proof.inputs['src/' + name], digest(text), key);
      const cases = run.rows.map(row => {
        const before = releases.rc2.rows.find(r => r.start === row.start && r.owner === row.owner && r.method === row.method && r.link === row.link);
        assert.ok(before?.after && row.after && !row.before.startup, key);
        const preserves = row.after.url === before.after.url && row.after.item === before.after.item
          && row.after.views.join() === before.after.views.join() && row.after.events.at(-1) === 'end';
        const counterexample = ['Leaf.link.parent', 'Leaf.sibling'].includes(key) && row.start === '/south/new';
        assert.equal(preserves, !counterexample, key + ' at ' + row.start);
        console.log(label, key, row.start, before.after.url, row.after.url, preserves);
        return { preserves, hrefChanged: before.href !== row.href, row };
      });
      rows[key] = { value, cases, proof: run.proof };
    }
  }
  results.verified = true;
} finally {
  await browser.close();
  writeFileSync(path.join(base, 'examples.json'), JSON.stringify(results, null, 2));
}
