import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, onTestFinished, test } from 'vitest';

import { stageDispatch } from '../../../scripts/release-versions-dispatch.mjs';
import { semanticRuntimeAnalysisReceiptFor } from '../src/api/analysis-receipt.js';
import { assessFrameworkMigration } from '../src/api/migration-assessment.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { FREEZE_PROFILE } from '../src/framework/versions.js';

const app = 'dispatch-counter';
const provider = '@dispatch/shift';
const dependency = (name: string) => realpathSync(path.resolve(import.meta.dirname, '../node_modules/@aurelia', name));

test('only the linked reader joins a peer opening to edits in its own controller, through saves and rollback', async () => {
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), 'linked-batch-')));
  onTestFinished(() => rmSync(base, { recursive: true, force: true }));
  const modules = path.join(base, 'node_modules/@aurelia');
  mkdirSync(modules, { recursive: true });
  for (const name of ['runtime-html', 'runtime']) {
    symlinkSync(dependency(name), path.join(modules, name), process.platform === 'win32' ? 'junction' : 'dir');
  }
  const h = stageDispatch(base);
  h.start('linked');
  h.save('itinerary');
  const startup = readFileSync(h.main, 'utf8');
  const view = path.join(h.root, 'vendor/shift/shift.html');
  const original = readFileSync(h.entry, 'utf8');
  const script = "import { batch } from '@aurelia/runtime';\n" + original.replace('  review() {', [
    '  reconcile() {',
    '    batch(() => {',
    "      this.trips.unshift({ destination: 'West' });",
    '      batch(() => { this.expanded = true; });',
    '      this.trips.shift();',
    '    });',
    '  }',
    '  review() {',
  ].join('\n'));
  const peer = readFileSync(view, 'utf8') + '<button click.trigger="reconcile()">Resync</button>\n'
    + '<header>Next: ${trips[0].destination}</header>\n';
  writeFileSync(h.entry, script);
  writeFileSync(view, peer);
  const runtime = await createSemanticRuntime({ workspaceRoot: h.root });
  const inspect = (projectKey = app) => assessFrameworkMigration(runtime.frameworkReport({
    projectKey, compareTo: FREEZE_PROFILE,
  })).rows;
  const rule = 'array-index-resubscribe';
  const site = { filePath: view, start: peer.indexOf('trips[0]'), end: peer.indexOf('trips[0]') + 'trips[0]'.length };
  const reading = () => inspect().filter(row => row.rule === rule);
  const unchanged = [{ source: site, status: 'unchanged', before: expect.stringContaining('another reader'),
    after: expect.stringContaining('another reader'), why: expect.stringContaining('interim') }];
  try {
    // Both batch rows belong to the controller project. Only the consuming
    // app compiles this template and knows which condition reads which array.
    const calls = (projectKey: string) => inspect(projectKey).filter(row => row.rule === 'batch-notifications' && row.source);
    expect(calls(provider).map(row => row.source?.start)).toEqual([...script.matchAll(/batch\(/gu)].map(match => match.index));
    expect(calls(app)).toEqual([]);
    expect(inspect(provider).filter(row => row.rule === rule && row.source)).toEqual([]);
    expect(reading()).toMatchObject(unchanged);

    // The consumer and the template are unchanged while the library evolves.
    const held = semanticRuntimeAnalysisReceiptFor(runtime.frameworkReport({ projectKey: app, compareTo: FREEZE_PROFILE }));
    expect(held?.isCurrent()).toBe(true);
    writeFileSync(h.entry, script.replace('this.expanded = true', 'this.unlinked = true'));
    expect(held?.isCurrent()).toBe(false);
    expect(reading()).toMatchObject([{ status: 'gap' }]);
    writeFileSync(h.entry, script.replace('batch(() => { this.expanded = true; });', 'this.expanded = true;'));
    expect(reading()).toMatchObject([{ status: 'gap' }]);
    writeFileSync(h.entry, script);
    expect(reading()).toMatchObject(unchanged);
    writeFileSync(view, peer.replace('Next: ${trips[0]', 'Next: ${trips[1]'));
    expect(reading()).toMatchObject([{ source: site, status: 'changed' }]);
    writeFileSync(view, peer);
    expect(reading()).toMatchObject(unchanged);

    // The dependency can remain imported but stop supplying the root.
    writeFileSync(h.main, startup.replace('await new Aurelia()',
      "class Other { static $au={type:'custom-element',name:'other-root',template:'<h1>Other</h1>'} }\nconsole.log(Shift);\nawait new Aurelia()")
      .replace('component: Shift', 'component: Other'));
    expect(reading()).toMatchObject([{ status: 'gap' }]);
    writeFileSync(h.main, startup);
    expect(reading()).toMatchObject(unchanged);

    // Same version and files, different physical runtime instance.
    const copy = path.join(path.dirname(h.entry), 'node_modules/@aurelia/runtime');
    for (const item of ['package.json', 'dist']) {
      cpSync(path.join(dependency('runtime'), item), path.join(copy, item), { recursive: true });
    }
    expect(reading()).toMatchObject([{ source: site, status: 'unknown' }]);
    rmSync(copy, { recursive: true });
    expect(reading()).toMatchObject(unchanged);
  } finally {
    runtime.retireWorkspaceIncarnation();
  }
}, 90_000);
