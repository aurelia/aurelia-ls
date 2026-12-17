import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';

import { assessFrameworkMigration } from '../src/api/migration-assessment.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority } from '../src/kernel/project-input.js';
import { MutableProjectSourceOverlay } from './support/incremental-conformance.js';

const root = path.resolve(import.meta.dirname, '../fixtures/pressure/app-pattern-minimal-app');
const main = path.join(root, 'src/main.ts');
const factory = 'computed-decorator-types';
const universal = 'computed-universal-types';
const watch = 'watch-method-types';
const compat = 'compat-computed-from-types';

test('computed factory and watch method type changes are not inferred from spellings or ordinary getters', async () => {
  const script = readFileSync(main, 'utf8') + `
    import * as runtime from '@aurelia/runtime';
    import { computed as make, watch as observe } from 'aurelia';
    import type { computed as Factory } from '@aurelia/runtime';
    export type Result = ReturnType<typeof Factory>;
    const decorator = runtime.computed('name');
    const generic = make<Person>('name');
    @observe('name', () => {})
    @observe('name', 'changed')
    @observe('name', 'noArgs')
    @observe('name', 'name')
    class Person {
      name = 'Ada';
      @make('name') method() { return this.name; }
      @make('name') get greeting() { return this.name; }
      @observe((vm: Person) => vm.name) changed(next: string) {}
      @observe((vm: Person) => vm.name) noArgs() {}
      @observe('name') keyOnly(next: string) {}
    }
    const local = { computed: (_key: string) => {} };
    local.computed('name');
    function other(make: (key:string) => void) { make('name'); }
  `;
  const overlay = new MutableProjectSourceOverlay();
  overlay.write(main, script);
  const runtime = await createSemanticRuntime({
    workspaceRoot: root, projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(overlay)),
  });
  const projectKey = runtime.workspace.projects[0]!.projectKey;
  try {
    for (const compareTo of ['2.0.0-rc.0', '2.0.0-rc.1', '2.0.0-rc.2'] as const) {
      const review = assessFrameworkMigration(runtime.frameworkReport({ projectKey, compareTo }));
      const sites = (id: string) => review.rows.filter(row => row.rule === id && row.source);
      const offsets = (id: string) => sites(id).map(row => row.source!.start).sort((a, b) => a - b);
      const computed = ['Factory>', 'computed(', 'make<Person>', "make('name') method"].map(text => script.indexOf(text));
      expect(offsets(factory)).toEqual(computed);
      expect(offsets(universal)).toEqual(computed);
      expect(offsets(watch)).toEqual([script.indexOf("observe('name', 'changed')"), script.indexOf('observe((vm: Person)')]);
      expect(sites(watch).some(row => row.before?.includes('named watch callback'))).toBe(true);
      const old = compareTo !== '2.0.0-rc.2';
      expect(sites(watch).concat(sites(universal)).every(row =>
        row.area === 'declarations' && row.status === (old ? 'changed' : 'unchanged'))).toBe(true);
      // The factory went through any only in RC.1. Direct comparisons
      // must not report a union of the two intermediate changes.
      expect(sites(factory).every(row => row.status === (compareTo === '2.0.0-rc.1' ? 'changed' : 'unchanged'))).toBe(true);
      if (compareTo === '2.0.0-rc.1') {
        expect(sites(factory).find(row => row.source!.start === computed[2])?.after).toContain('no type parameter');
      }
    }
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 90_000);

test('a type-only computedFrom import spends its declaration, not JS identity or a patched signature', async () => {
  const workspaceRoot = mkdtempSync(path.join(tmpdir(), 'au-decorator-types-'));
  const put = (file: string, value: string | object) => {
    const target = path.join(workspaceRoot, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, typeof value === 'string' ? value : JSON.stringify(value));
  };
  put('package.json', { name: 'types-app', private: true, type: 'module' });
  put('tsconfig.json', { compilerOptions: { module: 'ESNext', moduleResolution: 'Bundler', types: [] }, include: ['src'] });
  const source = `
    import type { computedFrom as From } from '@aurelia/compat-v1';
    export type Result = ReturnType<ReturnType<typeof From>>;
    function computedFrom() {}
    export type Ordinary = typeof computedFrom;
  `;
  put('src/main.ts', source);
  const pkg = 'node_modules/@aurelia/compat-v1/';
  const declaration = pkg + 'dist/types/compat-computed-from.d.ts';
  put(pkg + 'dist/types/index.d.ts', "export { computedFrom } from './compat-computed-from';");
  const set = (version: string, result: string) => {
    put(pkg + 'package.json', { name: '@aurelia/compat-v1', version, types: 'dist/types/index.d.ts' });
    put(declaration, 'export declare function computedFrom(...keys: string[]): '
      + '(target: () => unknown, context: ClassGetterDecoratorContext) => ' + result + ';');
  };
  set('2.0.0-rc.0', 'void');
  const runtime = await createSemanticRuntime({ workspaceRoot, projectDiscovery: 'single-root' });
  try {
    const projectKey = runtime.workspace.projects[0]!.projectKey;
    const review = () => {
      const answer = runtime.frameworkReport({ projectKey, compareTo: '2.0.0-rc.2' });
      const sites = assessFrameworkMigration(answer).rows.filter(row => row.rule === compat);
      expect(sites).toHaveLength(1);
      expect(source.slice(sites[0]!.source?.start, sites[0]!.source?.end)).toBe('From');
      return sites[0]!.status;
    };
    expect(review()).toBe('unchanged');
    set('2.0.0-rc.1', 'any');
    expect(review()).toBe('changed');
    set('2.0.0-rc.1', 'void');
    expect(review()).toBe('unknown');
    set('2.0.0-rc.2', 'void');
    expect(review()).toBe('unchanged');
  } finally {
    runtime.retireWorkspaceIncarnation();
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
}, 90_000);
