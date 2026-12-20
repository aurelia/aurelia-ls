import path from 'node:path';
import { expect, test } from 'vitest';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { assessFrameworkMigration } from '../src/api/migration-assessment.js';
import { FREEZE_PROFILE, type SemanticFrameworkTarget } from '../src/framework/versions.js';
import { NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority } from '../src/kernel/project-input.js';
import { MutableProjectSourceOverlay } from './support/incremental-conformance.js';

const root = path.resolve(import.meta.dirname, '../fixtures/pressure/app-pattern-minimal-app');
const file = path.join(root, 'src/main.ts');
const rule = 'array-index-resubscribe';
const header = '<p>First: \\${jobs[0].id}</p>';
const rush = "this.jobs.unshift({ id: 'priority', locker: 'B-42' });";
const reopen = 'sync(() => { this.open = true; });';
const withdraw = 'this.jobs.shift();';
const source = `import { Aurelia, CustomElement, batch as sync } from 'aurelia';

export class Dispatch {
  jobs = [{ id: 'standard', locker: 'A-17' }];
  open = true;
  other = false;
  reconcile() {
    sync(() => {
      ${rush}
      ${reopen}
      ${withdraw}
    });
  }
}
const Desk = CustomElement.define({
  name: 'dispatch-desk',
  template: \`
    ${header}
    <button click.trigger="reconcile()">Sync queue</button>
    <input if.bind="open" value.bind="jobs[0].locker">
  \`
}, Dispatch);
Aurelia.app(Desk).start();`;

test.each(['installed', FREEZE_PROFILE] as const)('reopening a second index reader during nested delivery: %s', async frameworkProfile => {
  const sources = new MutableProjectSourceOverlay();
  sources.write(file, source);
  sources.write(path.join(root, 'aurelia.project.json'), JSON.stringify({ version: 2, frameworkProfile }));
  const runtime = await createSemanticRuntime({
    workspaceRoot: root, projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(sources)),
  });
  const projectKey = runtime.workspace.projects[0]!.projectKey;
  function rows(compareTo: SemanticFrameworkTarget) {
    return assessFrameworkMigration(runtime.frameworkReport({ projectKey, compareTo })).rows.filter(row => row.rule === rule);
  }
  try {
    const target = frameworkProfile === 'installed' ? FREEZE_PROFILE : '2.0.0-rc.2';
    const index = source.indexOf('jobs[0].locker');
    for (const compareTo of ['2.0.0-rc.0', '2.0.0-rc.1', '2.0.0-rc.2', FREEZE_PROFILE] as const) {
      expect(rows(compareTo)).toMatchObject([{
        status: 'unchanged', source: { filePath: file, start: index, end: index + 'jobs[0]'.length },
        before: expect.stringContaining('another reader'), after: expect.stringContaining('another reader'),
        why: expect.stringContaining('interim'), review: expect.stringContaining('saved'),
      }]);
    }
    if (frameworkProfile !== 'installed') return;
    expect(rows('master-af62886741')).toMatchObject([{ status: 'unknown', source: { start: index } }]);
    const methods = source.replace(rush, 'this.addRush();').replace(withdraw, 'this.restoreQueue();')
      .replace('  reconcile() {', `  addRush() { ${rush} }
  restoreQueue() { ${withdraw} }
  reconcile() {`);
    const later = source.replace(header, '').replace('jobs[0].locker">', 'jobs[0].locker">' + header);
    const retained = methods.replace('other = false;', 'other = false; retired: unknown;')
      .replace(withdraw, 'this.retired = ' + withdraw);
    for (const variant of [methods, later, retained]) {
      sources.write(file, variant);
      expect(rows(target)).toMatchObject([{ status: 'unchanged', source: { start: variant.indexOf('jobs[0].locker') } }]);
    }
    for (const variant of [
      source.replace(header, ''),
      source.replace('jobs[0].id', 'jobs[1].id'),
      source.replace(header, '<input value.one-time="jobs[0].id">'),
    ]) {
      sources.write(file, variant);
      expect(rows(target)).toMatchObject([{ status: 'changed', source: { start: variant.indexOf('jobs[0].locker') } }]);
    }
    for (const variant of [
      source.replace(reopen, 'this.open = true;'),
      methods.replace(reopen, '').replace('this.restoreQueue();', 'this.restoreQueue(); ' + reopen),
      source.replace('this.open = true;', 'this.other = true;'),
      source.replace('  open = true;', '  backup = this.jobs.slice(); open = true;').replace('this.jobs.shift()', 'this.backup.shift()'),
      source.replace('this.open = true;', 'this.open = false;'),
      source.replace('reconcile()', 'reconcile(sync: Function)'),
      source.replace('this.open = true;', 'this.other = true;') +
        ' class Other { open = false; jobs = [1]; start() { sync(() => { this.jobs.pop(); sync(() => this.open = true); this.jobs.push(1); }); } }',
    ]) {
      sources.write(file, variant);
      expect(rows(target).filter(row => row.source)).toEqual([]);
    }
    sources.write(file, source);
    expect(rows(target)).toMatchObject([{ status: 'unchanged', source: { start: index } }]);
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 90_000);
