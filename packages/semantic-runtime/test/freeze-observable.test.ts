import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';

import { semanticRuntimeAnalysisReceiptFor } from '../src/api/analysis-receipt.js';
import { assessFrameworkMigration } from '../src/api/migration-assessment.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { FREEZE_PROFILE as freeze } from '../src/framework/versions.js';
import { NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority } from '../src/kernel/project-input.js';
import { metadataInstall } from './framework-package-fixture.js';
import { MutableProjectSourceOverlay } from './support/incremental-conformance.js';

const field = 'observable-field-instance';
const types = 'observable-config-types';
const relevant = (row: { rule: string }) => row.rule === field || row.rule === types;

test('observable initial values and object-form class declarations are different migration sites', async () => {
  const workspaceRoot = path.resolve(import.meta.dirname, '../fixtures/pressure/app-pattern-minimal-app');
  const file = path.join(workspaceRoot, 'src/app.ts');
  const config = path.join(workspaceRoot, 'aurelia.project.json');
  const source = `import { observable as notice } from 'aurelia';
    import * as rt from '@aurelia/runtime';
    import type { observable as erased } from '@aurelia/runtime';
    let id = 0;
    function double(_value: undefined, _context: ClassFieldDecoratorContext<App, number>) {
      return (x: number) => x * 2;
    }
    @notice({ name: 'price', callback: 'changed' })
    @rt.observable('other')
    export class App {
      declare price: number;
      declare other: string;
      @notice tags: string[] = [];
      @rt.observable() id = id++;
      @notice({ callback: 'changed' }) copy = this.id;
      @notice @double quantity = 1;
      @notice empty?: string;
      @notice fixed = 'same';
      @rt.observable<typeof App, App, number>({ callback: 'changed' }) amount = 0;
      @notice #hidden = [];
      @notice static shared = {};
      @notice accessor accessorValue = [];
      @erased typeOnly = {};
      changed() {}
    }
    function shadow(notice: Function) {
      @notice({ name: 'a' }) class Local { @notice a = []; }
    }`;
  const overlay = new MutableProjectSourceOverlay();
  overlay.write(file, source);
  const runtime = await createSemanticRuntime({
    workspaceRoot,
    projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(overlay)),
  });
  const projectKey = runtime.workspace.projects[0]!.projectKey;
  function check(active: boolean) {
    const answer = runtime.frameworkReport({ projectKey, compareTo: active ? 'installed' : freeze });
    const rows = assessFrameworkMigration(answer).rows.filter(relevant);
    expect(rows.map(row => [row.area, row.status, row.source?.filePath, source.slice(row.source?.start, row.source?.end)])).toEqual([
      ['bindings', 'changed', file, '@notice'],
      ['bindings', 'changed', file, '@rt.observable()'],
      ['bindings', 'changed', file, "@notice({ callback: 'changed' })"],
      ['bindings', 'changed', file, '@notice'],
      ['declarations', 'changed', file, "@notice({ name: 'price', callback: 'changed' })"],
      ['declarations', 'changed', file, "@rt.observable<typeof App, App, number>({ callback: 'changed' })"],
    ]);
    expect(rows.at(-1)?.[active ? 'before' : 'after']).toContain('no longer accepts explicit type arguments');
    expect(rows.filter(row => row.rule === field).map(row => row.source!.start))
      .toEqual(['@notice tags', '@rt.observable()', '@notice({ callback:', '@notice @double'].map(s => source.indexOf(s)));
    const direction = answer.value.active.observations.filter(relevant).map(row => row.value);
    expect(direction).toEqual(Array(6).fill(active ? 'enabled' : 'disabled'));
    return answer;
  }
  try {
    const original = check(false);
    const receipt = semanticRuntimeAnalysisReceiptFor(original)!;
    overlay.write(file, source.replace('tags: string[] = []', 'tags = 0'));
    expect(receipt.isCurrent()).toBe(false);
    expect(runtime.frameworkReport({ projectKey, compareTo: freeze }).value.changes.filter(relevant)).toHaveLength(5);
    overlay.write(file, source);
    overlay.write(config, JSON.stringify({ version: 2, frameworkProfile: freeze }));
    check(true);
    for (const compareTo of ['2.0.0-rc.0', '2.0.0-rc.1', '2.0.0-rc.2', freeze] as const) {
      const review = runtime.frameworkReport({ projectKey, compareTo });
      expect(assessFrameworkMigration(review).rows.filter(relevant).map(row => row.status))
        .toEqual(Array(6).fill(compareTo === freeze ? 'unchanged' : 'changed'));
    }
    overlay.write(config, JSON.stringify({ version: 2, frameworkProfile: 'installed' }));
    expect(check(false).value.changes.filter(relevant)).toEqual(original.value.changes.filter(relevant));
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 90_000);

test('patching the class overload alone withdraws the type comparison, not the field behavior', async () => {
  const workspaceRoot = mkdtempSync(path.join(tmpdir(), 'observable-declaration-'));
  const put = (file: string, value: string | object) => {
    const target = path.join(workspaceRoot, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, typeof value === 'string' ? value : JSON.stringify(value));
  };
  put('package.json', { name: 'typed', private: true, type: 'module' });
  put('tsconfig.json', { compilerOptions: { module: 'ESNext', moduleResolution: 'Bundler', types: [] }, include: ['src'] });
  const source = `import { observable } from '@aurelia/runtime';
    @observable({ name: 'amount' }) export class Price { declare amount: number; @observable tags = []; }`;
  put('src/main.ts', source);
  put('src/peer/peer.ts', 'export {};');
  const pkg = 'node_modules/@aurelia/runtime/';
  const peer = 'src/peer/' + pkg;
  for (const dir of [pkg, peer]) {
    put(dir + 'package.json', { name: '@aurelia/runtime', version: dir === pkg ? '2.0.0-rc.2' : '2.0.0-rc.1',
      types: 'dist/types/index.d.ts', main: 'index.js' });
    put(dir + 'index.js', 'throw Error("Never execute the selected runtime");');
    put(dir + 'dist/types/index.d.ts', "export { observable } from './observable';");
  }
  const set = (dir: string, initializer: string) => put(dir + 'dist/types/observable.d.ts', `
    interface IObservableDefinition { name?: PropertyKey }
    type FieldInitializer = ${initializer};
    export declare const observable: {
      (value: undefined, context: ClassFieldDecoratorContext): FieldInitializer;
      (config: IObservableDefinition): (target: Function | undefined, context: ClassDecoratorContext | ClassFieldDecoratorContext) => FieldInitializer | void;
    };`);
  const original = '(value: unknown) => unknown';
  set(pkg, original);
  set(peer, 'any');
  const runtime = await createSemanticRuntime({ workspaceRoot, projectDiscovery: 'single-root', projectInputAuthority: metadataInstall() });
  const projectKey = runtime.workspace.projects[0]!.projectKey;
  function review(expected: string) {
    const answer = runtime.frameworkReport({ projectKey, compareTo: freeze });
    const rows = assessFrameworkMigration(answer).rows.filter(relevant);
    expect(rows.map(row => [row.rule, row.status])).toEqual([[field, 'changed'], [types, expected]]);
    return semanticRuntimeAnalysisReceiptFor(answer)!;
  }
  try {
    const receipt = review('changed');
    set(pkg, 'any');
    expect(receipt.isCurrent()).toBe(false);
    review('unknown');
    set(pkg, original);
    review('changed');
    // Two physical copies. A checker-local type reading does not close
    // a globally mixed runtime rule or silently select its peer’s overload.
    put('src/peer/peer.ts', source);
    const mixed = assessFrameworkMigration(runtime.frameworkReport({ projectKey, compareTo: freeze }));
    expect(mixed.rows.filter(relevant).map(row => [path.basename(row.source!.filePath), row.rule, row.status])).toEqual([
      ['main.ts', types, 'changed'], ['main.ts', field, 'unknown'], ['peer.ts', field, 'unknown'], ['peer.ts', types, 'unknown'],
    ]);
    put('src/peer/peer.ts', 'export {};');
    review('changed');
  } finally {
    runtime.retireWorkspaceIncarnation();
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
}, 60_000);
