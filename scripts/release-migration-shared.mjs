// Opt-in: node scripts/release-migration-shared.mjs <migration-directory>
// Use the runtime installs from release-migration.mjs, never an editor or MCP
// reply. All executable app inputs come from a fresh, controlled history.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { measureExample } from './release-migration-browser.mjs';
import { migrationHistory, stageMigrationSources } from './release-migration-history.mjs';

assert.equal(process.argv.length, 3, 'Provide the directory containing migration.json');
const { apps } = JSON.parse(readFileSync(path.resolve(process.argv[2], 'migration.json'), 'utf8'));
assert.equal(apps.corrected.revision, 'a46dfd25650105672933a1769d71f0c33fce3a5c');
for (const [label, version] of [['rc1', '2.0.0-rc.1'], ['rc2', '2.0.0-rc.2']]) {
  const routers = Object.values(apps[label].packages).filter(pkg => pkg.name === '@aurelia/router');
  assert.deepEqual(routers.map(pkg => pkg.version), [version]);
  assert.equal(apps[label].revision, null);
}

const mounts = ['north', 'south'];
const requests = [{ link: 'bare' }, ...mounts.flatMap(region => {
  const start = '/' + region + '/new';
  return [{ start, link: 'parent' }, { start, owner: 'leaf-page', method: 'sibling' }];
})];
const archive = 'branch-archive', report = 'branch-report', rootArchive = 'archive-page';
const aligned = { north: archive, south: archive };
const split = { north: archive, south: report };
const reports = { north: report, south: report };
// The same edit that preserves North can navigate *successfully* to either
// the wrong branch destination or a completely different root outlet.
const original = {
  name: 'original', link: '../reports', call: "'../reports'",
  matched: { rc2: aligned, corrected: reports },
  dissent: { rc2: split, corrected: reports },
};
const controls = [
  original,
  { name: 'id', link: 'route: ../reports', call: "{ component: '../reports' }",
    matched: { rc2: aligned, corrected: aligned },
    dissent: { rc2: split, corrected: { north: archive, south: rootArchive } } },
  { name: 'path', link: '../archive', call: "'../archive'",
    matched: { rc2: aligned, corrected: aligned },
    dissent: { rc2: aligned, corrected: aligned } },
];

const sha = value => createHash('sha256').update(value).digest('hex');
function replaceOnce(source, before, after) {
  assert.equal(source.split(before).length, 2, before);
  return source.replace(before, () => after);
}

async function observe(browser, app, directory, control, plan, historical) {
  const inputs = {}, files = [];
  for (const name of ['app.html', 'app.ts', 'branches.ts', 'calls.js', 'leaf.html', 'main.ts']) {
    const key = 'src/' + name;
    let text = readFileSync(path.join(directory, key), 'utf8');
    if (name === 'leaf.html') text = replaceOnce(text, 'load="../reports"', 'load="' + control.link + '"');
    if (name === 'branches.ts') text = replaceOnce(text, "sibling() { return this.local.load('../reports'); }",
      'sibling() { return this.local.load(' + control.call + '); }');
    inputs[key] = sha(text);
    files.push({ file: path.join(app.root, key), text });
  }
  const result = await measureExample(browser, app, files, plan, { historical });
  assert.deepEqual(result.proof.inputs, inputs);
  assert.equal(result.rows.length, plan.length);
  return result;
}

function expectView(state, views, url) {
  assert.ok(state && !state.startup && !state.errors?.length, JSON.stringify(state));
  assert.deepEqual(state.faults, []);
  assert.deepEqual(state.events, ['start', 'end']);
  assert.deepEqual(state.views, views);
  assert.equal(state.url, url);
}

function destination(region, tag) {
  const nested = tag === archive || tag === report;
  const suffix = tag === archive || tag === rootArchive ? '/archive' : '/reports';
  return nested ? [[region + '-layout', tag], '/' + region + suffix] : [[tag], suffix];
}

function expectTrip(row, region, tag, rendered) {
  const expected = destination(region, tag);
  expectView(row.before, region ? [region + '-layout', 'leaf-page'] : ['home-page'], region ? '/' + region + '/new' : '/');
  if (row.link) {
    assert.equal(row.documentNavigation, false);
    assert.equal(row.href, rendered);
    expectView(row.copied, ...expected);
  } else {
    assert.deepEqual(row.result, { kind: 'fulfilled', value: true });
  }
  expectView(row.after, ...expected);
  expectView(row.reload, ...expected);
}

const { root, betaRoot, alphaRoot } = stageMigrationSources();
let browser;
try {
  const history = migrationHistory(root);
  browser = await chromium.launch();
  const alpha = await observe(browser, apps.rc1, alphaRoot, original, requests.slice(0, 1));
  expectTrip(alpha.rows[0], null, 'report-page', '/reports');
  const evidence = { browser: browser.version(), target: apps.corrected.revision, alpha, phases: {} };
  for (const phase of ['matched', 'dissent']) {
    const input = history.save(phase);
    const runs = { tree: input.tree };
    evidence.phases[phase] = runs;
    // Historical addresses belong to the unedited release in *this* table,
    // not to a different phase or to the proposed replacement.
    let historical;
    for (const control of controls) {
      for (const label of ['rc2', 'corrected']) {
        const proposal = label === 'corrected';
        const run = await observe(browser, apps[label], betaRoot, control, requests, historical);
        runs[control.name + '-' + label] = run;
        historical ??= run;
        expectTrip(run.rows[0], null, proposal ? 'report-page' : rootArchive, '/reports');
        for (const region of mounts) {
          const tag = control[phase][label][region];
          const rendered = control.name === 'path' || (proposal && control.name === 'id')
            ? destination(region, tag)[1] : '/' + region + '/reports';
          const start = '/' + region + '/new';
          const parent = row => row.start === start && row.link === 'parent';
          expectTrip(run.rows.find(parent), region, tag, rendered);
          expectTrip(run.rows.find(row => row.start === start && row.method === 'sibling'), region, tag);
          if (run === historical) continue;
          const oldLink = historical.rows.find(parent);
          const intended = original[phase].rc2[region];
          expectView(run.inbound[oldLink.href], ...destination(region, proposal ? report : intended));
          expectView(run.inbound[oldLink.after.url], ...destination(region, intended));
        }
      }
    }
  }
  console.log(JSON.stringify(evidence, null, 2));
} finally {
  try { await browser?.close(); } finally { rmSync(root, { recursive: true, force: true }); }
}
