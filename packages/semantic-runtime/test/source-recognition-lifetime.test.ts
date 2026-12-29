import path from 'node:path';
import ts from 'typescript';
import { expect, test } from 'vitest';

import { createSemanticRuntime } from '../src/api/runtime.js';
import { readDiContainerApiCallSites } from '../src/di/container-api-recognition.js';
import { readDiResolveCallSites } from '../src/di/resolve-call-recognition.js';
import { classAndCallSites } from '../src/evaluation/ts-syntax.js';
import { typeSystemSourcePathIndex } from '../src/type-system/source-path-index.js';
import { routerReviewApp } from './support/router-review-app.js';

test('nested and unreached classes and calls remain in source order, not execution order', () => {
  const file = (text: string) => ts.createSourceFile('owner.ts', text, ts.ScriptTarget.Latest, true);
  const text = 'class One { method() { return decide(new class { x = load(); }) } } if (false) { use(One); }';
  const first = file(text);
  const sites = classAndCallSites(first);
  expect(sites.map(node => node.getText(first))).toEqual([
    text.split(' if')[0], 'decide(new class { x = load(); })', 'class { x = load(); }', 'load()', 'use(One)',
  ]);
  expect(classAndCallSites(first)).toBe(sites);
  expect(Reflect.set(sites, 'length', 0)).toBe(false);
  expect(Object.isFrozen(sites[0])).toBe(false);
  const other = file(text);
  expect(classAndCallSites(other).every(node => node.getSourceFile() === other)).toBe(true);
});

test('reuse the admitted checker sites, not registration decisions taken from a live HTML input', async () => {
  const { root, save, dispose } = routerReviewApp();
  const source = `import { Aurelia, StandardConfiguration, AppTask, customElement } from '@aurelia/runtime-html';
import { resolve, IContainer } from '@aurelia/kernel';
import template from './app.html';
import { choice } from './menu';
export class Clock {}
export class Timer {}
export class BoardService {
  item = resolve(Clock);
  read(c: IContainer) { return c.get(Clock); }
  invalid(c: IContainer) { resolve(null as never); c.get(null as never); }
}
@customElement({ name: choice === 'one' ? 'first-card' : 'other-card', template }) export class Board {}
const app = new Aurelia().register(StandardConfiguration);
if (choice === 'one') app.register(AppTask.creating(Clock, service => { void service; }));
app.app({ host:document.body, component:Board }).start();`;
  save('app.ts', source);
  save('menu.ts', "export { default as choice } from './choice.html';");
  save('choice.html', 'one');
  save('app.html', '<p>Ready</p>');
  const runtime = await createSemanticRuntime({ workspaceRoot: root, projectDiscovery: 'single-root' });
  const read = async () => {
    const app = await runtime.openApp();
    const { typeSystem, configuration, resources } = app.emission;
    const project = app.project;
    const file = typeSystem.readProgramSourceFileByProjectPath('app.ts')!;
    const calls = readDiResolveCallSites(project, typeSystem);
    const lookups = readDiContainerApiCallSites(project, typeSystem);
    expect(calls[0]?.sourceNode.getSourceFile()).toBe(file);
    expect(lookups[0]?.sourceNode.getSourceFile()).toBe(file);
    expect(typeSystem.readProgramSourceFileByProjectPath('app.html')).toBeNull();
    expect(() => typeSystem.readProgramSourceFileByProjectPath(path.join(root, 'app.ts'))).toThrow(/relative path/);
    const names = resources.sources.flatMap(s => s.convergence.definitions.map(d => 'name' in d ? d.name : null));
    return {
      app, calls, lookups, paths: typeSystemSourcePathIndex(project, typeSystem),
      tasks: configuration.readConfiguration().appTasks.length, names,
    };
  };
  try {
    const before = await read();
    expect(before.tasks).toBe(1);
    expect(before.names).toContain('first-card');
    for (const sites of [before.calls, before.lookups]) {
      expect(sites[0]?.keyName).toBe('Clock');
      expect(Reflect.set(sites, 'length', 0)).toBe(false);
      expect(Reflect.set(sites[0]!, 'keyName', 'other')).toBe(false);
      expect(Object.isFrozen(sites[0]!.sourceNode)).toBe(false);
      const invalid = sites[1]!.nullishKeyArguments;
      expect(invalid[0]?.index).toBe(0);
      expect(Reflect.set(invalid, 'length', 0)).toBe(false);
      expect(Reflect.set(invalid[0]!, 'index', 1)).toBe(false);
    }
    const admitted = before.app.emission.typeSystem.readAdmittedProgramSources(before.app.project.sourceFiles);
    expect(admitted).not.toHaveProperty('byProjectPath');
    expect(Reflect.set(admitted, 'lookup', () => null)).toBe(false);
    expect(before.paths).not.toHaveProperty('set');
    before.paths.forEach((_, __, paths) => expect(paths).toBe(before.paths));

    save('choice.html', 'two');
    expect(before.app.isCurrent()).toBe(false);
    const next = await read();
    expect(next.tasks).toBe(0);
    expect(next.names).toContain('other-card');
    expect(next.paths).toBe(before.paths);
    expect(next.calls).toBe(before.calls);
    expect(next.lookups).toBe(before.lookups);

    save('choice.html', 'one');
    const restored = await read();
    expect(restored.tasks).toBe(1);
    expect(restored.names).toContain('first-card');
    expect(before.app.isCurrent()).toBe(false);
    save('app.ts', source.replace('resolve(Clock)', 'resolve(Timer)').replace('get(Clock)', 'get(Timer)'));
    const changed = await read();
    expect(changed.calls[0]?.keyName).toBe('Timer');
    expect(changed.lookups[0]?.keyName).toBe('Timer');
    expect(changed.paths).not.toBe(next.paths);
    expect(before.calls[0]?.keyName).toBe('Clock');
  } finally { runtime.retireWorkspaceIncarnation(); dispose(); }
}, 60_000);
