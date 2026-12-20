import path from 'node:path';
import { expect, test } from 'vitest';

import { assessFrameworkMigration } from '../src/api/migration-assessment.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { selectFramework } from '../src/framework/release-rules.js';
import type { SemanticFrameworkSelection } from '../src/framework/versions.js';
import { NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority } from '../src/kernel/project-input.js';
import { readInvalidComputedDecoratorSites } from '../src/observation/computed-decorator-recognition.js';
import { readComputedObservationSites } from '../src/observation/computed-observation-recognition.js';
import { MutableProjectSourceOverlay } from './support/incremental-conformance.js';

const root = path.resolve(import.meta.dirname, '../fixtures/pressure/app-pattern-minimal-app');
const code = `import { customElement } from '@aurelia/runtime-html';
import { resolve } from '@aurelia/kernel';
import { computed as calc, astTrack, IObservation, configureTaskQueue as setup } from '@aurelia/runtime';
import * as rt from '@aurelia/runtime';
import type { configureTaskQueue as typeOnly } from '@aurelia/runtime';
import * as facade from 'aurelia';
import template from './app.html';

const opts = {};
@customElement({ name: 'app-root', template })
export class App {
  value = true;
  root = { text: 'ready' };
  readonly service = resolve(IObservation);
  @calc('value') label() { return this.value; }
  @rt.computed other() { return this.value; }
  @astTrack track() { return this.value; }
  @calc({ deps: [] }) get frozen() { return this.value; }
  @rt.computed({ deps: ['root'], deep: true }) get nested() { return this.root.text; }
  @calc({ deps: ['value'] }) get unaffected() { return this.value; }
  @calc({ deps: ['value'] })
  @rt.computed({ deps: [] })
  get explicitFirst() { return this.value; }
  @rt.computed({ deps: [] })
  @calc({ deps: ['root'], deep: true })
  get emptyFirst() { return this.value; }
  review() {
    this.service.watch(this, 'value', () => {}, { immediate: false });
    this.service.watch(this, 'value', () => {}, { immediate: true });
    this.service.watch(this, 'value', () => {}, { immediate: false, ...opts });
    const lookalike = { watch(...args: unknown[]) {} };
    lookalike.watch(this, 'value', () => {}, { immediate: false });
    setup({ flushBudget: 1 });
    rt.getTaskQueueOptions();
    new rt.TaskQueueAggregateError([]);
    typeOnly();
    facade.getTaskQueueOptions();
  }
}
function shadow(setup: Function, calc: Function, typed: IObservation) {
  setup();
  typed.watch({}, 'value', () => {}, { immediate: false });
  class Local { @calc() label() {} }
}`;
const markup = '<p show.bind="value"></p><p hide.bind="value"></p>'
  + '<p show.one-time="value"></p><p show></p><button focus.bind="value"></button>';
const ids = [
  'computed-method', 'computed-empty-deps', 'observation-watch-immediate',
  'computed-deep-cycle', 'queue-configuration', 'show-detach-guard',
];

test('the verified observation contracts change independently across RCs and preserve open inputs', async () => {
  const sources = new Map([
    [path.join(root, 'src/app.ts'), code],
    [path.join(root, 'src/app.html'), markup],
  ]);
  const overlay = new MutableProjectSourceOverlay(sources);
  const runtime = await createSemanticRuntime({
    workspaceRoot: root,
    projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(overlay)),
  });
  try {
    const app = await runtime.openApp({ analysisDepth: 'binding-observation' });
    const { project, typeSystem } = app.emission;
    const projectKey = project.projectKey;
    const baseline = runtime.frameworkReport({ projectKey }).value.active;
    for (const [index, compareTo] of (['2.0.0-rc.0', '2.0.0-rc.1', '2.0.0-rc.2'] as const).entries()) {
      const report = runtime.frameworkReport({ projectKey, compareTo });
      const proposed = report.value.proposed!;
      if (index === 0) {
        const start = code.indexOf("this.service.watch(this, 'value', () => {}, { immediate: false })");
        const watch = assessFrameworkMigration(report).rows.filter(row => row.rule === 'observation-watch-immediate' && row.source);
        expect(watch).toHaveLength(2);
        expect(watch.find(row => row.source!.start === start)).toMatchObject({
          status: 'changed',
          before: expect.stringContaining('subscribes at creation'),
          after: expect.stringContaining('until run()'),
          why: expect.stringContaining('delaying the subscription'),
          review: expect.stringContaining('first write'),
        });
        expect(watch.find(row => row.source!.start !== start)?.status).toBe('unknown');
      }
      const sites = proposed.observations.filter(row => ids.includes(row.rule));
      const snippets = (rule: string) => sites.filter(row => row.rule === rule)
        .map(row => sources.get(row.filePath)?.slice(row.start, row.end));
      expect(snippets('computed-method')).toEqual(["@calc('value')", '@rt.computed', '@astTrack']);
      expect(snippets('computed-empty-deps')).toEqual(['@calc({ deps: [] })', '@rt.computed({ deps: [] })']);
      expect(snippets('computed-deep-cycle')).toEqual(["@rt.computed({ deps: ['root'], deep: true })"]);
      expect(snippets('queue-configuration')).toEqual(['setup', 'rt.getTaskQueueOptions', 'rt.TaskQueueAggregateError']);
      expect(snippets('observation-watch-immediate')).toEqual([
        "this.service.watch(this, 'value', () => {}, { immediate: false })",
        "this.service.watch(this, 'value', () => {}, { immediate: false, ...opts })",
      ]);
      expect(snippets('show-detach-guard')).toEqual(['show.bind="value"', 'hide.bind="value"']);
      for (const site of sites) {
        const open = code.slice(site.start, site.end).includes('...opts') && site.rule === 'observation-watch-immediate';
        expect(site.state).toBe(open ? 'unknown' : 'known');
        const introduced = ids.indexOf(site.rule) < 3 ? 1 : 2;
        expect(site.value).toBe(open ? 'unknown' : index < introduced ? 'disabled' : 'enabled');
      }
      const invalid = readInvalidComputedDecoratorSites(project, typeSystem, proposed);
      // A bare @computed is unsupported on RC.0 too, but doesn't throw AUR0228.
      expect(invalid.map(site => site.targetName)).toEqual(index === 0 ? ['label'] : []);
      const declarations = readComputedObservationSites(project, typeSystem, proposed);
      expect(declarations.filter(row => row.memberKind === 'method').map(row => row.memberName))
        .toEqual(index === 0 ? [] : ['label', 'other']);
      expect(declarations.filter(row => row.memberName === 'explicitFirst').map(row => row.dependencyMode))
        .toEqual([declarations.find(row => row.memberName === 'unaffected')!.dependencyMode]);
      expect(declarations.filter(row => row.memberName === 'emptyFirst').map(row => row.dependencyMode))
        .toEqual([index === 0 ? 'proxy-auto-track' : 'disabled']);
      expect(declarations.find(row => row.memberName === 'frozen')?.dependencyMode)
        .toBe(index === 0 ? 'proxy-auto-track' : 'disabled');
    }
    const installed = (conflict: boolean): SemanticFrameworkSelection => selectFramework('installed', baseline.packages.map(row =>
      row.name !== '@aurelia/runtime' ? row : {
        ...row, version: '2.0.0-rc.0',
        build: { state: conflict ? 'conflict' : 'matched', matches: [conflict ? '2.0.0-rc.2' : '2.0.0-rc.0'], reason: 'control' },
      }));
    expect(readInvalidComputedDecoratorSites(project, typeSystem, installed(false)).map(site => site.targetName)).toEqual(['label']);
    expect(readInvalidComputedDecoratorSites(project, typeSystem, installed(true))).toEqual([]);
    expect(runtime.frameworkReport({ projectKey }).value.active).toEqual(baseline);
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 90_000);
