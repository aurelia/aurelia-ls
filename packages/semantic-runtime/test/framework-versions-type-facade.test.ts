import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';

import { assessFrameworkMigration } from '../src/api/migration-assessment.js';
import { createSemanticRuntime } from '../src/api/runtime.js';

const one = '2.0.0-rc.1';
const two = '2.0.0-rc.2';
const source = `
  import type { ICustomElementViewModel as VM } from 'aurelia';
  import { type computed as Factory } from 'aurelia';
  export type Legacy = VM['define'];
  export type Result = ReturnType<typeof Factory>;
  interface Local { define(): void }
  export type Ordinary = Local['define'];
`;

test('a type-only facade can re-export private declaration owners without selecting a runtime', async () => {
  const workspaceRoot = mkdtempSync(path.join(tmpdir(), 'au-facade-types-'));
  const put = (file: string, value: string | object) => {
    const target = path.join(workspaceRoot, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, typeof value === 'string' ? value : JSON.stringify(value));
  };
  put('package.json', { name: 'types-app', private: true, type: 'module' });
  put('tsconfig.json', { compilerOptions: { module: 'ESNext', moduleResolution: 'Bundler', types: [] }, include: ['src'] });
  const inner = 'src/old/node_modules/aurelia/node_modules/';
  const controller = '@aurelia/runtime-html/dist/types/templating/controller.d.ts';
  const define = 'export interface ICompileHooks { define?(): void } export interface ICustomElementViewModel extends ICompileHooks {}';
  const removed = 'export interface ICustomElementViewModel {}';
  for (const version of [one, two]) {
    const old = version === one;
    put(old ? 'src/old/legacy.ts' : 'src/current.ts', source);
    const facade = (old ? 'src/old/' : '') + 'node_modules/aurelia/';
    const modules = old ? inner : 'node_modules/';
    const pkg = (name: string) => ({ name, version, types: 'dist/types/index.d.ts' });
    put(facade + 'package.json', pkg('aurelia'));
    put(facade + 'dist/types/index.d.ts', [
      "export { type ICustomElementViewModel } from '@aurelia/runtime-html';",
      "export { computed } from '@aurelia/runtime';",
    ].join('\n'));
    put(modules + '@aurelia/runtime-html/package.json', pkg('@aurelia/runtime-html'));
    put(modules + '@aurelia/runtime-html/dist/types/index.d.ts', "export * from './templating/controller';");
    put(modules + controller, old ? define : removed);
    put(modules + '@aurelia/runtime/package.json', pkg('@aurelia/runtime'));
    put(modules + '@aurelia/runtime/dist/types/index.d.ts', "export { computed } from './computed-decorators';");
    put(modules + '@aurelia/runtime/dist/types/computed-decorators.d.ts', old
      ? 'export declare function computed(...keys: string[]): any;'
      : `export declare function computed<T extends object>(...keys: string[]): {
          (target: () => unknown, context: ClassGetterDecoratorContext<T>): void;
          (target: Function, context: ClassMethodDecoratorContext<T>): void;
        };`);
  }
  const runtime = await createSemanticRuntime({ workspaceRoot, projectDiscovery: 'single-root' });
  try {
    const projectKey = runtime.workspace.projects[0]!.projectKey;
    const review = (compareTo: typeof one | typeof two) => {
      const answer = runtime.frameworkReport({ projectKey, compareTo });
      const { packages, rules } = answer.value.active;
      const owners = packages.filter(edge => edge.name === '@aurelia/runtime-html' || edge.name === '@aurelia/runtime');
      expect(owners).toHaveLength(4);
      expect(owners.every(edge => edge.kind === 'type' && !edge.build && !edge.viteRemap)).toBe(true);
      expect(rules.find(rule => rule.id === 'native-text')?.state).toBe('unknown');
      const assessment = assessFrameworkMigration(answer);
      expect(assessment.installed.versions).toEqual([]);
      const sites = assessment.rows.filter(row => row.source && [
        'element-define-types', 'computed-decorator-types', 'computed-universal-types',
      ].includes(row.rule));
      expect(sites).toHaveLength(6);
      return sites.map(row => [
        path.basename(row.source!.filePath), source.slice(row.source!.start, row.source!.end), row.rule, row.status,
      ]);
    };
    for (const target of [one, two] as const) {
      const sites = review(target);
      for (const [file, version] of [['legacy.ts', one], ['current.ts', two]]) {
        const status = target === version ? 'unchanged' : 'changed';
        expect(sites).toContainEqual([file, "'define'", 'element-define-types', status]);
        expect(sites).toContainEqual([file, 'Factory', 'computed-decorator-types', status]);
        expect(sites).toContainEqual([file, 'Factory', 'computed-universal-types', status]);
      }
    }
    // A type-only edit need not touch the JS entry or either package version.
    put(inner + controller, removed);
    const patched = review(two);
    expect(patched).toContainEqual(['legacy.ts', "'define'", 'element-define-types', 'unknown']);
    expect(patched).toContainEqual(['current.ts', "'define'", 'element-define-types', 'unchanged']);
    put(inner + controller, define);
    expect(review(two)).toContainEqual(['legacy.ts', "'define'", 'element-define-types', 'changed']);
  } finally {
    runtime.retireWorkspaceIncarnation();
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
}, 90_000);

test.each([false, true])('equal package IDs cannot erase a second facade type owner (reverse=%s)', async reverse => {
  const workspaceRoot = mkdtempSync(path.join(tmpdir(), 'au-barrel-owners-'));
  const put = (file: string, value: string | object) => {
    const target = path.join(workspaceRoot, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, typeof value === 'string' ? value : JSON.stringify(value));
  };
  const names = reverse ? ['mixed', 'pure'] : ['pure', 'mixed'];
  put('package.json', { name: 'barrel-app', private: true, type: 'module' });
  put('tsconfig.json', { compilerOptions: { module: 'ESNext', moduleResolution: 'Bundler', types: [] },
    files: names.map(name => name + '/view.ts') });
  const compiler = '@aurelia/template-compiler';
  for (const name of names) {
    put(name + '/view.ts', (name === 'mixed'
      ? "import { Marker, type ITemplateCompiler } from 'aurelia'; export const token = Marker;"
      : "import type { ITemplateCompiler } from 'aurelia';") + ' export type Compile = ITemplateCompiler["compile"];');
    const folder = name + '/node_modules/aurelia/';
    put(folder + 'package.json', { name: 'aurelia', version: two, types: 'dist/types/index.d.ts' });
    put(folder + 'dist/types/index.d.ts',
      "export declare const Marker: number; export { ITemplateCompiler } from '@aurelia/template-compiler';");
    const dep = folder + 'node_modules/' + compiler + '/';
    put(dep + 'package.json', { name: compiler, version: two, types: 'dist/types/index.d.ts' });
    put(dep + 'dist/types/index.d.ts', "export * from './interfaces-template-compiler';");
    put(dep + 'dist/types/interfaces-template-compiler.d.ts',
      'export interface ITemplateCompiler { compile(): "' + name + '" }');
  }
  const runtime = await createSemanticRuntime({ workspaceRoot, projectDiscovery: 'single-root' });
  try {
    const projectKey = runtime.workspace.projects[0]!.projectKey;
    const { active } = runtime.frameworkReport({ projectKey }).value;
    const edges = active.packages.filter(edge => edge.name === compiler && edge.kind === 'type');
    expect(edges.map(row => path.relative(workspaceRoot, row.importer).split(path.sep)[0]).sort()).toEqual(['mixed', 'pure']);
    for (const row of edges) {
      expect(row.build).toBeUndefined();
      expect(row.declarationIssues).toContain('dist/types/interfaces-template-compiler.d.ts');
      expect(row.manifest).toBe(path.join(path.dirname(row.importer), '..', '..', 'node_modules', compiler, 'package.json'));
    }
  } finally {
    runtime.retireWorkspaceIncarnation();
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
}, 90_000);
