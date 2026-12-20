import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, onTestFinished, test } from 'vitest';

import { stageDispatchHistory } from '../../../scripts/application-histories/dispatch.mjs';
import { stageDispatch } from '../../../scripts/release-versions-dispatch.mjs';
import { semanticRuntimeAnalysisReceiptFor } from '../src/api/analysis-receipt.js';
import { assessFrameworkMigration } from '../src/api/migration-assessment.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { FREEZE_PROFILE } from '../src/framework/versions.js';

const app = 'dispatch-counter';
const provider = '@dispatch/shift';
const dependency = (name: string) => realpathSync(path.resolve(import.meta.dirname, '../node_modules/@aurelia', name));

function workspace() {
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), 'linked-batch-')));
  onTestFinished(() => rmSync(base, { recursive: true, force: true }));
  const modules = path.join(base, 'node_modules/@aurelia');
  mkdirSync(modules, { recursive: true });
  for (const name of ['runtime-html', 'runtime']) {
    symlinkSync(dependency(name), path.join(modules, name), process.platform === 'win32' ? 'junction' : 'dir');
  }
  return base;
}

test('only the linked reader joins a peer opening to edits in its own controller, through saves and rollback', async () => {
  const base = workspace();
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

test('the consumer follows a renamed workspace provider without claiming its sources or trusting a declaration sibling', async () => {
  const h = stageDispatchHistory(workspace());
  const runtime = await createSemanticRuntime({ workspaceRoot: h.root });
  const view = (entry: string) => path.join(path.dirname(entry), 'shift.html');
  const report = () => runtime.frameworkReport({ projectKey: app, compareTo: FREEZE_PROFILE });
  const rows = () => assessFrameworkMigration(report()).rows.filter(row => row.rule === 'array-index-resubscribe');
  const expectProvider = (entry: string) => {
    const filePath = view(entry);
    const start = readFileSync(filePath, 'utf8').indexOf('trips[0]');
    expect(start).toBeGreaterThan(0);
    expect(rows()).toMatchObject([{ source: { filePath, start, end: start + 'trips[0]'.length }, status: 'unchanged' }]);
  };
  try {
    expectProvider(h.entry);
    const held = semanticRuntimeAnalysisReceiptFor(report())!;
    h.apply('night');
    expect(held.isCurrent()).toBe(false);
    expectProvider(h.night);
    h.apply('rekey');
    expectProvider(h.night);
    const { emission } = await runtime.openApp({ projectKey: app, analysisDepth: 'binding-observation' });
    const origin = emission.evaluation.packageOriginForModuleKey(h.night);
    expect(origin?.packageInstance.name).toBe('@dispatch/relief');
    expect(origin?.directImports.map(edge => edge.moduleSpecifier)).toEqual([provider]);
    expect(emission.project.sourceOwnership.admissionForHostPath(h.night)).toBeNull();
    const revision = semanticRuntimeAnalysisReceiptFor(report())!;
    h.apply('repair');
    expect(revision.isCurrent()).toBe(false);
    expectProvider(h.night);

    // The checker can still find the old JS beside a declarations target.
    // It must not be used for a different or absent runtime entry.
    const manifest = path.join(path.dirname(h.night), 'package.json');
    const original = readFileSync(manifest, 'utf8');
    const write = (target: string) => writeFileSync(manifest, JSON.stringify({
      ...JSON.parse(original), exports: { types: './index.d.ts', import: target },
    }));
    write('./missing.js');
    expect(rows()).toMatchObject([{ status: 'gap' }]);
    writeFileSync(path.join(path.dirname(h.night), 'another.js'), 'export class Shift {}');
    write('./another.js');
    expect(rows()).toMatchObject([{ status: 'gap' }]);
    writeFileSync(manifest, original);
    expectProvider(h.night);
    h.apply('day');
    expectProvider(h.entry);
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 90_000);

test('an installed copy of the aliased controller cannot inherit the linked workspace witness', async () => {
  const h = stageDispatchHistory(workspace());
  h.apply('night');
  const source = path.dirname(h.night);
  const entry = path.join(h.link, 'index.js');
  expect(JSON.parse(readFileSync(path.join(h.link, 'package.json'), 'utf8')).name).toBe('@dispatch/night');
  const runtime = await createSemanticRuntime({ workspaceRoot: h.root });
  const inspect = async (linked: boolean) => {
    const report = runtime.frameworkReport({ projectKey: app, compareTo: FREEZE_PROFILE });
    const rows = assessFrameworkMigration(report).rows.filter(row => row.rule === 'array-index-resubscribe');
    const { project } = (await runtime.openApp({ projectKey: app })).emission;
    // The original package is still a workspace member in both layouts.
    // Only the link supplies its controller to this consumer.
    expect(project.workspacePackageSource(source, h.night)).not.toBeNull();
    expect(project.sourceOwnership.admissionForHostPath(h.night)).toBeNull();
    expect(project.sourceOwnership.admissionForHostPath(entry)).toBeNull();
    if (linked) {
      expect(realpathSync(entry)).toBe(h.night);
      expect(rows).toMatchObject([{ status: 'unchanged', source: { filePath: path.join(source, 'shift.html') } }]);
    } else {
      expect(realpathSync(entry)).toBe(entry);
      expect(project.workspacePackageSource(h.link, entry)).toBeNull();
      expect(rows).toMatchObject([{ status: 'gap' }]);
    }
    const receipt = semanticRuntimeAnalysisReceiptFor(report)!;
    expect(receipt.isCurrent()).toBe(true);
    return receipt;
  };
  try {
    const linked = await inspect(true);
    h.apply('detach');
    cpSync(source, h.link, { recursive: true });
    for (const file of ['package.json', 'index.js', 'shift.html']) {
      expect(readFileSync(path.join(h.link, file))).toEqual(readFileSync(path.join(source, file)));
    }
    expect(linked.isCurrent()).toBe(false);
    const copied = await inspect(false);
    rmSync(h.link, { recursive: true });
    h.apply('night');
    expect(copied.isCurrent()).toBe(false);
    await inspect(true);
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 60_000);

test('a linked batch import can split from the renderer even if both resolve to the same runtime file', async () => {
  const h = stageDispatchHistory(workspace());
  h.apply('night');
  h.apply('preserve');
  // The physical importer still reaches the baseline package via vendor.
  // Preserving the public link starts the next lookup inside the app.
  const linkRuntime = (root: string) => {
    const target = path.join(root, 'node_modules/@aurelia/runtime');
    mkdirSync(path.dirname(target), { recursive: true });
    symlinkSync(dependency('runtime'), target, process.platform === 'win32' ? 'junction' : 'dir');
    return target;
  };
  const physical = linkRuntime(path.dirname(path.dirname(h.night)));
  const preserved = readFileSync(h.config, 'utf8');
  const runtime = await createSemanticRuntime({ workspaceRoot: h.root });
  const inspect = (status: 'unchanged' | 'unknown') => {
    const report = runtime.frameworkReport({ projectKey: app, compareTo: FREEZE_PROFILE });
    const rows = assessFrameworkMigration(report).rows.filter(row => row.rule === 'array-index-resubscribe');
    expect(rows).toMatchObject([{ source: { filePath: path.join(path.dirname(h.night), 'shift.html') }, status }]);
    return semanticRuntimeAnalysisReceiptFor(report)!;
  };
  try {
    const original = inspect('unchanged');
    const logical = linkRuntime(h.root);
    expect(realpathSync(logical)).toBe(realpathSync(physical));
    expect(original.isCurrent()).toBe(false);
    inspect('unknown');
    h.apply('follow');
    inspect('unchanged');
    h.apply('preserve');
    inspect('unknown');
    writeFileSync(h.config, "export default {resolve:{preserveSymlinks:true,dedupe:['@aurelia/runtime']}}");
    inspect('unchanged');
    writeFileSync(h.config, preserved);
    const split = inspect('unknown');
    unlinkSync(logical);
    expect(split.isCurrent()).toBe(false);
    inspect('unchanged');
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 90_000);
