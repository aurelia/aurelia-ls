import path from 'node:path';
import { expect, test } from 'vitest';

import { createSemanticRuntime } from '../src/api/runtime.js';
import { NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority } from '../src/kernel/project-input.js';
import { RuntimeExpressionExecutionQualifierKind } from '../src/runtime-expression/runtime-expression-access-use.js';
import { MutableProjectSourceOverlay } from './support/incremental-conformance.js';

const root = path.resolve(import.meta.dirname, '../fixtures/pressure/trackable-method-dependencies');
const component = path.join(root, 'src/trackable-method-dependencies-app');
const code = `import { computed, astTrack } from 'aurelia';
import { computed as official, astTrack as valid, IObservation } from '@aurelia/runtime';
import { customElement, watch } from '@aurelia/runtime-html';
import { resolve } from '@aurelia/kernel';
import template from './trackable-method-dependencies-app.html';

@customElement({ name: 'trackable-method-dependencies-app', template })
export class TrackableMethodDependenciesApp {
  first = 2;
  second = 4;
  @computed('first') invalidField = 'invalid';
  @official('first') officialField = 'invalid';
  @astTrack invalidTrack = 'invalid';
  @valid officialTrack = 'invalid';
  @computed tracked() { return this.first; }
  @official direct() { return this.second; }
  @computed({ deps: ['first'] }) get count() { return this.first; }
  @official({ deps: ['second'] }) get total() { return this.second; }
  get calls() { return [this.tracked(), this.direct()]; }
  @watch((vm: TrackableMethodDependenciesApp) => vm.tracked() + vm.direct()) changed() {}
  start() {
    const service = resolve(IObservation);
    service.watch(this, o => o.tracked() + o.direct(), () => {});
  }
}`;

test('a contradicted facade cannot install a computed observer or prove decorator failures on nominal imports', async () => {
  const sources = new MutableProjectSourceOverlay();
  sources.write(component + '.ts', code);
  sources.write(component + '.html', '<p>${tracked()} ${direct()} ${count} ${total}</p>');
  const request = (aurelia: string) => sources.write(path.join(root, 'package.json'),
    JSON.stringify({ name: 'observation-owner', private: true, type: 'module', dependencies: { aurelia } }));
  request('2.0.0-rc.2');
  const runtime = await createSemanticRuntime({
    workspaceRoot: root,
    projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(sources)),
  });
  async function check(redirected: boolean) {
    const app = await runtime.openApp({ analysisDepth: 'binding-observation' });
    const e = app.emission;
    const methods = e.computedObservation.definitions.map(row => row.memberName);
    expect(methods).toEqual(redirected ? ['direct', 'total'] : ['tracked', 'direct', 'count', 'total']);
    const issues = e.observation.issues.map(row => row.message);
    for (const name of ['officialTrack', 'officialField']) expect(issues.join(' ')).toContain(name);
    for (const name of ['invalidTrack', 'invalidField']) expect(issues.some(row => row.includes(name))).toBe(!redirected);
    expect(issues).toHaveLength(redirected ? 2 : 4);

    const observers = e.computedObserverSources.computedObservers;
    const count = observers.find(row => row.memberName === 'count')!;
    expect(count.dependencyMode).toBe(redirected ? 'open' : 'explicit-property-keys');
    expect(count.observedDependencies).toHaveLength(redirected ? 0 : 1);
    const resources = e.templates.resources;
    const handoffs = resources.flatMap(resource => resource.runtimeAnalysis.expressionAccesses.accessUses.flatMap(use =>
      use.executionQualifiers.filter(q => q.kind === RuntimeExpressionExecutionQualifierKind.MethodBodyHandoff)
        .map(q => q.operationName)));
    expect(handoffs).toContain('direct');
    expect(handoffs.includes('tracked')).toBe(!redirected);

    const dependencies = [
      observers.find(row => row.memberName === 'calls')!.observedDependencies,
      e.runtimeEffects.effects[0]!.observedDependencies,
      ...resources.flatMap(resource => resource.runtimeAnalysis.runtimeRendering.readControllers()
        .flatMap(controller => controller.readWatchers().map(watcher => watcher.observedDependencies))),
    ];
    expect(dependencies).toHaveLength(3);
    for (const rows of dependencies) {
      const reads = rows.map(row => row.occurrence.sourceName);
      expect(reads).toContain('this.second');
      expect(reads.includes('this.first')).toBe(!redirected);
    }
    return methods;
  }
  try {
    const original = await check(false);
    request('https://pkg.pr.new/aurelia@2595');
    await check(true);
    const answer = runtime.frameworkReport({ projectKey: runtime.workspace.projects[0]!.projectKey, compareTo: '2.0.0-rc.2' });
    const method = (row: { rule: string }) => row.rule === 'computed-method';
    expect(answer.value.active.observations.filter(method).map(row => row.state)).toEqual(['unknown', 'known']);
    expect(answer.value.proposed!.observations.filter(method).map(row => row.state)).toEqual(['known', 'known']);
    expect(answer.value.changes.filter(method)).toEqual([]);
    expect(await check(true)).toEqual(['direct', 'total']);
    request('2.0.0-rc.2');
    expect(await check(false)).toEqual(original);
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 90_000);
