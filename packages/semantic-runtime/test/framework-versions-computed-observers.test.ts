import path from 'node:path';
import { expect, test } from 'vitest';

import { SemanticAppQueryKind, type SemanticBindingTargetAccessResult } from '../src/api/contracts.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { FREEZE_PROFILE } from '../src/framework/versions.js';
import { NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority } from '../src/kernel/project-input.js';
import { readComputedObservationSites } from '../src/observation/computed-observation-recognition.js';
import { MutableProjectSourceOverlay } from './support/incremental-conformance.js';

const root = path.resolve(import.meta.dirname, '../fixtures/pressure/app-pattern-minimal-app');
const file = path.join(root, 'src/app.ts');
const code = `import { customElement } from '@aurelia/runtime-html';
import { computed as calc, batch as edit, observable } from '@aurelia/runtime';
import * as rt from '@aurelia/runtime';
import template from './app.html';

const opts = {};
@customElement({ name: 'app-root', template })
export class App {
  @observable copy = ['first'];
  @rt.observable() field = { value: 'ready' };
  @observable static shared = {};
  message = 'hello';
  rows = [1, 2];
  data: { __raw__: string; constructor: string; __proto__: string } = JSON.parse('{}');
  fake = { indexOf(_: number, start: number) { return start; } };
  selected: { name: string } | null = null;
  get amount() {
    return this.rows.reduce((a,b) => a+b) + this.rows.lastIndexOf(1, 1)
      + this.rows.indexOf(1) + this.rows.reduce((a,b) => a+b, 0)
      + this.fake.indexOf(1, 1);
  }
  get key() { return this.data.__raw__ + this.data.constructor + this.data.__proto__; }
  get text() { return this.message.includes('x', 1); }
  get notBound() { return this.rows.indexOf(1, 1); }
  @calc('message') get explicit() { return this.rows.indexOf(1, 1); }
  @calc() get auto() { return this.message; }
  @calc({deps: (vm: App) => vm.message}) get configured() { return this.message; }
  @calc((vm: App) => vm.message) get short() { return this.message; }
  @calc({deps: ['selected'], deep: true}) get nested() { return this.selected?.name; }
  @calc({deps: (vm: App) => vm.message, ...opts}) get open() { return this.message; }
  save() { edit(() => this.rows.pop()); rt.batch(() => this.rows.push(3)); }
}
function other(edit: Function, observable: any) {
  class Local { @observable field = {}; }
  edit(() => {});
}`;
const markup = '<output>${amount} ${amount} ${key} ${text} ${explicit}</output>'
  + '<button click.trigger="notBound">Read</button><input value.one-time="notBound">';

test('admit observed getters and real decorator or batch imports; keep controls and open options separate', async () => {
  const sources = new MutableProjectSourceOverlay();
  sources.write(file, code);
  sources.write(path.join(root, 'src/app.html'), markup);
  const runtime = await createSemanticRuntime({
    workspaceRoot: root, projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(sources)),
  });
  try {
    const { project, typeSystem } = (await runtime.openApp({ analysisDepth: 'binding-observation' })).emission;
    for (const compareTo of ['2.0.0-rc.0', '2.0.0-rc.1', '2.0.0-rc.2', 'master-af62886741', FREEZE_PROFILE] as const) {
      const proposed = runtime.frameworkReport({ projectKey: project.projectKey, compareTo }).value.proposed!;
      const sites = (id: string) => proposed.observations.filter(row => row.rule === id && row.filePath === file);
      const snippets = (id: string) => sites(id).map(row => code.slice(row.start, row.end)).sort();
      expect(snippets('observed-array-arguments')).toEqual(['this.rows.lastIndexOf(1, 1)', 'this.rows.reduce((a,b) => a+b)']);
      expect(snippets('observed-record-keys')).toEqual(['this.data.__proto__', 'this.data.__raw__', 'this.data.constructor']);
      expect(snippets('computed-getter-options')).toEqual([
        '@calc()', '@calc({deps: (vm: App) => vm.message, ...opts})', '@calc({deps: (vm: App) => vm.message})',
      ]);
      expect(snippets('computed-nullable-deep')).toEqual(["@calc({deps: ['selected'], deep: true})"]);
      expect(snippets('observable-field-instance')).toEqual(['@observable', '@rt.observable()']);
      expect(snippets('batch-notifications')).toEqual(['edit', 'rt.batch']);
      const revised = !compareTo.startsWith('2.0.');
      for (const id of ['observed-array-arguments', 'observed-record-keys', 'computed-getter-options',
        'computed-nullable-deep', 'observable-field-instance', 'batch-notifications']) {
        for (const site of sites(id)) {
          const enabled = id.startsWith('observed-') ? compareTo === FREEZE_PROFILE : revised;
          expect(site.value).toBe(code.slice(site.start, site.end).includes('...opts') ? 'unknown' : enabled ? 'enabled' : 'disabled');
        }
      }
      const modes = new Map(readComputedObservationSites(project, typeSystem, proposed).map(site => [site.memberName, site.dependencyMode]));
      expect(modes.get('auto')).toBe(revised ? 'proxy-auto-track' : 'open');
      // The selector is a source fact, even for an RC that cannot subscribe to it.
      expect(modes.get('configured')).toBe(modes.get('short'));
      expect(modes.get('open')).toBe('open');
    }
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 90_000);

test.each(['installed', FREEZE_PROFILE] as const)('configured selectors retain source evidence but observer setup needs the normalized list: %s', async frameworkProfile => {
  const workspaceRoot = path.resolve(import.meta.dirname, '../fixtures/pressure/observer-setup-selection');
  const sources = new MutableProjectSourceOverlay();
  sources.write(path.join(workspaceRoot, 'aurelia.project.json'), JSON.stringify({ version: 2, frameworkProfile }));
  const runtime = await createSemanticRuntime({
    workspaceRoot, projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(sources)),
  });
  try {
    const app = await runtime.openApp({
      analysisDepth: 'binding-observation', applicationEntrypointPolicy: 'aggregate-independent-graphs',
    });
    const { rows } = app.ask({ kind: SemanticAppQueryKind.BindingTargetAccesses, detail: 'handles', page: { size: 200 } })
      .value as SemanticBindingTargetAccessResult;
    const target = rows.filter(row => row.targetType === 'FunctionComputedObserverTarget' && row.targetProperty === 'functionDependency');
    expect(target).toHaveLength(1);
    if (frameworkProfile === FREEZE_PROFILE) {
      expect(target[0]).toMatchObject({
        strategy: 'controlled-computed-observer', observerCacheDisposition: 'cached', supportsCallback: true,
        supportsCoercer: true, controllerObserverSetupOutcome: 'installed', bindReachability: 'reached',
      });
    } else {
      expect(target[0]).toMatchObject({
        strategy: 'unknown', fallbackStrategy: 'controlled-computed-observer', openReason: expect.stringContaining('dependency functions'),
        controllerObserverSetupOutcome: 'open', bindReachability: 'open',
      });
    }
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 90_000);
