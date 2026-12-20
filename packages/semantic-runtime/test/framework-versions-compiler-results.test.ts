import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';

import { assessFrameworkMigration } from '../src/api/migration-assessment.js';
import { createSemanticRuntime } from '../src/api/runtime.js';

test('inline compiler types keep both physical owners before and after a checker redirect', async () => {
  const workspaceRoot = mkdtempSync(path.join(realpathSync.native(tmpdir()), 'au-inline-types-'));
  const put = (file: string, value: string | object) => {
    const target = path.join(workspaceRoot, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, typeof value === 'string' ? value : JSON.stringify(value));
  };
  put('package.json', { name: 'review', private: true, type: 'module' });
  put('tsconfig.json', { compilerOptions: { module: 'NodeNext', moduleResolution: 'NodeNext', types: [] }, include: ['src'] });
  const name = '@aurelia/template-compiler';
  const direct = `import type { ITemplateCompiler as Engine } from '${name}';`;
  const inline = `type Engine = import /* owner */ ('${name}').ITemplateCompiler;`;
  const call = 'declare const e: Engine; export const crash = () => e.compile({}, null!).instructions.length;';
  const entry = (dir: string) => 'src/' + dir + '/index.ts';
  const leaf = (dir: string, file: string) => 'src/' + dir + '/node_modules/' + name + '/dist/types/' + file + '.d.ts';
  const contents = (file: string) => readFileSync(
    path.resolve(import.meta.dirname, '../../../aurelia/packages/template-compiler/dist/types', file + '.d.ts'), 'utf8');
  for (const dir of ['a', 'b']) {
    put('src/' + dir + '/node_modules/' + name + '/package.json', { name, version: '2.0.0-rc.2', types: 'dist/types/index.d.ts' });
    for (const file of ['index', 'interfaces-template-compiler', 'template-compiler', 'instructions']) put(leaf(dir, file), contents(file));
    put(entry(dir), (dir === 'a' ? direct : inline) + call);
  }
  const runtime = await createSemanticRuntime({ workspaceRoot, projectDiscovery: 'single-root' });
  try {
    const projectKey = runtime.workspace.projects[0]!.projectKey;
    const inspect = () => {
      const report = runtime.frameworkReport({ projectKey, compareTo: 'freeze-5ca34bb1f0' });
      const edges = report.value.active.packages.filter(edge => edge.name === name);
      expect(edges.map(edge => edge.kind)).toEqual(['type', 'type']);
      expect(edges.every(edge => !edge.build)).toBe(true);
      expect(new Set(edges.map(edge => edge.manifest)).size).toBe(2);
      return assessFrameworkMigration(report).rows.filter(row => row.source && row.rule === 'compiler-result-types')
        .map(row => row.status);
    };
    expect(inspect()).toEqual(['changed', 'changed']);
    const original = contents('interfaces-template-compiler');
    put(leaf('b', 'interfaces-template-compiler'), original.replace('): ICompiledElementComponentDefinition', '): IElementComponentDefinition'));
    expect(inspect()).toEqual(['unknown', 'unknown']);
    put(entry('a'), inline + call);
    put(entry('b'), direct + call);
    expect(inspect()).toEqual(['unknown', 'unknown']);
    put(leaf('b', 'interfaces-template-compiler'), original);
    expect(inspect()).toEqual(['changed', 'changed']);
    put(entry('a'), `type Engine = import('${name}', { with: { 'resolution-mode': 'require' } }).ITemplateCompiler;` + call);
    expect(runtime.frameworkReport({ projectKey }).value.active.packages.find(edge =>
      edge.name === name && edge.importer.endsWith(path.normalize(entry('a'))))?.mode).toBe('require');
  } finally { runtime.retireWorkspaceIncarnation(); rmSync(workspaceRoot, { recursive: true, force: true }); }
}, 90_000);

test('compiler results follow the selected method and compiled type, including type-only re-exports', async () => {
  const workspaceRoot = mkdtempSync(path.join(realpathSync.native(tmpdir()), 'au-compiler-results-'));
  const put = (file: string, value: string | object) => {
    const target = path.join(workspaceRoot, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, typeof value === 'string' ? value : JSON.stringify(value));
  };
  const source = `
    import type { ITemplateCompiler as Engine } from 'aurelia';
    import type { TemplateCompiler as Base, Snapshot as Full } from './public';
    export type Host = Full['surrogates'];
    export type Output = ReturnType<Engine['compile']>;
    declare const compiler: Engine;
    export const forward = () => compiler.compile({}, {});
    interface Derived extends Base {}
    declare const inherited: Derived;
    export type Method = typeof inherited.compile;
    inherited["compile"]({}, {});

    interface Local extends Base { compile(): never }
    declare const override: Local;
    override.compile();
    type ICompiledElementComponentDefinition = { surrogates: string[] };
    export type Other = ICompiledElementComponentDefinition['surrogates'];
    export type Unrelated = Local['compile'];
    ({ compile() {} }).compile();
  `;
  put('package.json', { name: 'review', private: true, type: 'module' });
  put('tsconfig.json', { compilerOptions: { module: 'ESNext', moduleResolution: 'Bundler', types: [] }, include: ['src'] });
  put('src/main.ts', source);
  put('src/public.ts', "export type { ICompiledElementComponentDefinition as Snapshot, TemplateCompiler } from '@aurelia/template-compiler';");
  const facade = 'node_modules/aurelia/';
  const direct = 'node_modules/@aurelia/template-compiler/';
  const nested = facade + direct;
  const rc = '2.0.0-rc.2';
  put(facade + 'package.json', { name: 'aurelia', version: rc, types: 'index.d.ts' });
  put(facade + 'index.d.ts', "export { ITemplateCompiler } from '@aurelia/template-compiler';");
  const types = 'dist/types/';
  const interfaces = types + 'interfaces-template-compiler.d.ts';
  // The three published RCs have identical compiler declarations. Copy
  // only the consumer's declaration leaves, never a JS implementation.
  const contents = (name: string) => readFileSync(
    path.resolve(import.meta.dirname, '../../../aurelia/packages/template-compiler/dist/types', name + '.d.ts'), 'utf8');
  const legacy = contents('interfaces-template-compiler');
  for (const dir of [direct, nested]) {
    // Distinct versions prevent the checker from unifying the private copy.
    put(dir + 'package.json', { name: '@aurelia/template-compiler', version: dir === direct ? rc : '2.0.0-rc.1', types: types + 'index.d.ts' });
    for (const leaf of ['index', 'interfaces-template-compiler', 'template-compiler', 'instructions']) {
      put(dir + types + leaf + '.d.ts', contents(leaf));
    }
  }
  const runtime = await createSemanticRuntime({ workspaceRoot, projectDiscovery: 'single-root' });
  try {
    const projectKey = runtime.workspace.projects[0]!.projectKey;
    const review = (compareTo: typeof rc | 'freeze-5ca34bb1f0') => {
      const answer = runtime.frameworkReport({ projectKey, compareTo });
      return assessFrameworkMigration(answer).rows.filter(row => row.rule === 'compiler-result-types')
        .map(row => [source.slice(row.source!.start, row.source!.end), row.status]).sort();
    };
    const labels = ['Full', "'compile'", 'compile', 'compile', '"compile"'];
    expect(review(rc)).toEqual(labels.map(name => [name, 'unchanged']).sort());
    const changed = review('freeze-5ca34bb1f0');
    expect(changed).toEqual(labels.map(name => [name, 'changed']).sort());

    // Neither a patched facade return nor its host row can be certified
    // by the old manifest. The other package retains its own authority.
    put(nested + interfaces, legacy.replace('): ICompiledElementComponentDefinition', '): IElementComponentDefinition'));
    expect(review('freeze-5ca34bb1f0')).toEqual([
      ['Full', 'changed'], ["'compile'", 'unknown'], ['compile', 'unknown'], ['compile', 'changed'], ['"compile"', 'changed'],
    ].sort());
    // Same package ID: TypeScript may now use one physical declaration for both roots.
    put(nested + 'package.json', { name: '@aurelia/template-compiler', version: rc, types: types + 'index.d.ts' });
    expect(review('freeze-5ca34bb1f0')).toEqual(labels.map(name => [name, 'unknown']).sort());
    put(nested + interfaces, legacy);
    expect(review('freeze-5ca34bb1f0')).toEqual(changed);
  } finally {
    runtime.retireWorkspaceIncarnation();
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
}, 90_000);

test('only the compiler predicate changes numeric plugin recognition, not registered rendering', async () => {
  const workspaceRoot = mkdtempSync(path.join(realpathSync.native(tmpdir()), 'au-instructions-'));
  const owner = path.join(workspaceRoot, 'node_modules/@aurelia/template-compiler');
  const source = `
    import { isInstruction as check } from '@aurelia/template-compiler';
    import * as tools from '@aurelia/template-compiler';
    const sameName = { isInstruction(value: unknown) { return false; } };
    sameName.isInstruction({ type: 120 });
    const cases = [check({type:0}), check({type:99}), check({type:100}),
      tools.isInstruction({type:200}), check({type:"120"}), check(null)];
  `;
  mkdirSync(path.join(owner, 'dist/types'), { recursive: true });
  writeFileSync(path.join(owner, 'package.json'), JSON.stringify({
    name: '@aurelia/template-compiler', version: '2.0.0-rc.2', types: 'dist/types/instructions.d.ts',
  }));
  writeFileSync(path.join(owner, 'dist/types/instructions.d.ts'), 'export declare function isInstruction(value: unknown): boolean;');
  writeFileSync(path.join(workspaceRoot, 'main.ts'), source);
  writeFileSync(path.join(workspaceRoot, 'tsconfig.json'), '{"compilerOptions":{"moduleResolution":"Bundler","module":"ESNext","types":[]}}');
  writeFileSync(path.join(workspaceRoot, 'aurelia.project.json'), '{"version":2,"frameworkProfile":"freeze-5ca34bb1f0"}');
  const runtime = await createSemanticRuntime({ workspaceRoot, projectDiscovery: 'single-root' });
  try {
    const projectKey = runtime.workspace.projects[0]!.projectKey;
    const { active, proposed } = runtime.frameworkReport({ projectKey, compareTo: '2.0.0-rc.2' }).value;
    const sites = (s: typeof active) => s.observations.filter(r => r.rule === 'plugin-instructions')
      .sort((a, b) => a.start - b.start);
    expect(sites(active).map(r => source.slice(r.start, r.end))).toEqual(['check','check','check','isInstruction','check','check']);
    expect(sites(active).map(r => r.value)).toEqual(['true','true','true','true','false','false']);
    expect(sites(proposed!).map(r => r.value)).toEqual(['true','true','false','false','false','throws']);
  } finally {
    runtime.retireWorkspaceIncarnation();
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
}, 60_000);
