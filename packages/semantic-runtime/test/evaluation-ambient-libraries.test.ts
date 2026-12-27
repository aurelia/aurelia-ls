import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import ts from 'typescript';
import { expect, onTestFinished, test, vi } from 'vitest';

import { createSemanticRuntime } from '../src/api/runtime.js';
import { aureliaAppProjectEvaluationProfile } from '../src/configuration/aurelia-project-evaluation.js';
import {
  readStaticEvaluationAmbientGlobalDeclarations,
  StaticEvaluationAmbientGlobalDeclarations,
} from '../src/evaluation/ambient-globals.js';
import { EvaluationBoundaryKind } from '../src/evaluation/values.js';
import { SourceFileRole } from '../src/kernel/address.js';
import {
  NodeSemanticRuntimeProjectInputHost,
  SemanticRuntimeProjectInputAuthority,
} from '../src/kernel/project-input.js';

async function setup(entry: string, noLib = false) {
  const root = mkdtempSync(path.join(tmpdir(), 'ambient-libraries-'));
  onTestFinished(() => rmSync(root, { force: true, recursive: true }));
  writeFileSync(path.join(root, 'entry.ts'), entry);
  writeFileSync(path.join(root, 'globals.d.ts'), [
    'export {};',
    'declare const fileOnly: string;',
    'declare global { const siteName: string; }',
  ].join('\n'));
  writeFileSync(path.join(root, 'tsconfig.json'), JSON.stringify({
    compilerOptions: noLib ? { noLib: true } : { lib: ['DOM'] },
    files: ['entry.ts', 'globals.d.ts'],
  }));
  const libraries = new Map([
    ['lib.dom.d.ts', [
      '/// <reference lib="es5" />',
      '/// <reference lib="optional" />',
      'declare var browserName: string, siteName: string;',
      'declare class BrowserWindow {}',
      'interface NotAValue {}',
    ].join('\n')],
    ['lib.es5.d.ts', [
      '/// <reference lib="dom" />',
      '/** A nested library can define value globals too. */',
      'declare const \\u006Cocale: string;',
      'declare function format(): string;',
      'declare enum Status { Ready }',
    ].join('\n')],
  ]);
  const host = new NodeSemanticRuntimeProjectInputHost({
    fileExists: file => path.basename(file).startsWith('lib.') ? libraries.has(path.basename(file)) : undefined,
    readFile: file => libraries.get(path.basename(file)),
  });
  const runtime = await createSemanticRuntime({
    workspaceRoot: root,
    storeKey: path.basename(root),
    projectInputAuthority: new SemanticRuntimeProjectInputAuthority(host),
    projects: [{
      projectKey: 'app',
      rootDir: root,
      sourceFiles: [
        { path: 'entry.ts', role: SourceFileRole.AppSource },
        { path: 'globals.d.ts', role: SourceFileRole.Declaration },
      ],
    }],
  });
  onTestFinished(() => runtime.retireWorkspaceIncarnation());
  return { runtime, project: runtime.workspace.projects[0]!, host, libraries };
}

test('only a library lookup needs the captured declarations, and a miss pays for them once', () => {
  const read = vi.fn(() => 'declare const browserName: string;');
  const declarations = new StaticEvaluationAmbientGlobalDeclarations(new Set(['siteName']), [{
    fileName: 'lib.dom.d.ts',
    get text() { return read(); },
  }]);
  const resolve = (name: string) => declarations.resolveIdentifier(ts.factory.createIdentifier(name));
  expect(resolve('Array')).toBeNull();
  expect(resolve('siteName')?.path).toBe('siteName');
  expect(read).not.toHaveBeenCalled();
  expect(resolve('missing')).toBeNull();
  expect(resolve('browserName')?.path).toBe('browserName');
  expect(declarations.readNameCount()).toBe(2);
  expect(read).toHaveBeenCalledTimes(1);
});

test('captures the transitive library inputs before any lookup, including missing and cyclic references', async () => {
  const { project, host, libraries } = await setup('export const title = siteName;');
  const reads = vi.spyOn(host, 'readFile');
  const before = readStaticEvaluationAmbientGlobalDeclarations(project, host);
  expect(reads.mock.calls.map(([file]) => path.basename(file))).toEqual([
    'lib.dom.d.ts', 'lib.es5.d.ts', 'lib.optional.d.ts', 'globals.d.ts',
  ]);
  libraries.set('lib.es5.d.ts', 'declare const replacement: string;');
  libraries.set('lib.optional.d.ts', 'declare const added: number;');

  const resolve = (name: string) => before.resolveIdentifier(ts.factory.createIdentifier(name));
  for (const name of ['siteName', 'locale', 'browserName', 'BrowserWindow', 'format', 'Status']) {
    expect(resolve(name)).toMatchObject({ boundaryKind: EvaluationBoundaryKind.HostEnvironment, path: name });
  }
  for (const name of ['NotAValue', 'fileOnly', 'replacement', 'added']) {
    expect(resolve(name)).toBeNull();
  }
  expect(before.readNameCount()).toBe(6);
  expect(reads).toHaveBeenCalledTimes(4);
  const after = readStaticEvaluationAmbientGlobalDeclarations(project, host);
  expect(after.resolveIdentifier(ts.factory.createIdentifier('locale'))).toBeNull();
  expect(after.resolveIdentifier(ts.factory.createIdentifier('replacement'))?.path).toBe('replacement');
  expect(after.resolveIdentifier(ts.factory.createIdentifier('added'))?.path).toBe('added');
});

test('keeps unused library reads current without requesting a name count to record the phase', async () => {
  const { project, runtime, libraries } = await setup('export const title = siteName;');
  const count = vi.spyOn(StaticEvaluationAmbientGlobalDeclarations.prototype, 'readNameCount');
  onTestFinished(() => count.mockRestore());
  const first = runtime.projectEvaluations.acquire(project, aureliaAppProjectEvaluationProfile).generation;
  const phase = first.readBaseline().profile.phases.find(row => row.name === 'ambient-globals');
  expect(count).not.toHaveBeenCalled();
  libraries.set('lib.optional.d.ts', 'declare const added: number;');
  expect(first.isCurrent()).toBe(false);
  expect(phase?.itemCount).toBe(6);
  const current = project.forInputGeneration(runtime.workspace.projectInputAuthority.capture(project));
  const second = runtime.projectEvaluations.acquire(current, aureliaAppProjectEvaluationProfile);
  expect(second.readBaseline().profile.phases.find(row => row.name === 'ambient-globals')?.itemCount).toBe(7);
});

test('uses library values in evaluation and respects noLib without hiding project globals', async () => {
  const { project, runtime } = await setup('export const title = locale;');
  const evaluation = runtime.projectEvaluations.acquire(project, aureliaAppProjectEvaluationProfile).readBaseline();
  const entry = evaluation.readEvaluatedSources().find(source => source.admission.path === 'entry.ts');
  expect(entry?.evaluation.environment.readValue('title')).toMatchObject({
    boundaryKind: EvaluationBoundaryKind.HostEnvironment, path: 'locale',
  });

  const isolated = await setup('export const title = siteName;', true);
  const globals = readStaticEvaluationAmbientGlobalDeclarations(isolated.project, isolated.host);
  expect(globals.resolveIdentifier(ts.factory.createIdentifier('locale'))).toBeNull();
  expect(globals.resolveIdentifier(ts.factory.createIdentifier('siteName'))?.path).toBe('siteName');
  expect(globals.readNameCount()).toBe(1);
});
