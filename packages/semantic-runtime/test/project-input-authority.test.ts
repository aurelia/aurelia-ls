import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

import { describe, expect, test, vi } from 'vitest';

import { createSemanticRuntime } from '../src/api/runtime.js';
import {
  SEMANTIC_RUNTIME_ANALYSIS_CURRENTNESS_ERROR_CODE,
  SemanticRuntimeAnalysisCurrentnessError,
} from '../src/kernel/analysis-currentness.js';
import {
  SemanticRuntimeProjectInputCurrentnessMode,
  type SemanticRuntimeProjectInputCurrentnessPolicy,
  type SemanticRuntimeProjectInputReadDescriptor,
} from '../src/index.js';
import { ComputationReadValidationScope } from '../src/kernel/computation-lifecycle.js';
import { GenerationCurrentnessChangedError } from '../src/kernel/generation-authority.js';
import {
  NodeSemanticRuntimeProjectInputHost,
  SemanticRuntimeProjectInputAuthority,
  SemanticRuntimeProjectInputChange,
  SemanticRuntimeProjectInputChangeKind,
  type SemanticRuntimeProjectInputHost,
  SemanticRuntimeProjectInputReadKind,
} from '../src/kernel/project-input.js';

class MutableProjectInputHost implements SemanticRuntimeProjectInputHost {
  private readonly files = new Map<string, string>();
  private readonly directories = new Set<string>();
  private readonly fileReadCounts = new Map<string, number>();

  write(fileName: string, text: string): void {
    const normalized = normalize(fileName);
    this.files.set(normalized, text);
    this.directories.add(normalize(path.dirname(normalized)));
  }

  remove(fileName: string): void {
    this.files.delete(normalize(fileName));
  }

  readFile(fileName: string): string | undefined {
    const normalized = normalize(fileName);
    this.fileReadCounts.set(normalized, (this.fileReadCounts.get(normalized) ?? 0) + 1);
    return this.files.get(normalized);
  }

  fileReadCount(fileName: string): number {
    return this.fileReadCounts.get(normalize(fileName)) ?? 0;
  }

  resetFileReadCounts(): void {
    this.fileReadCounts.clear();
  }

  fileExists(fileName: string): boolean {
    return this.files.has(normalize(fileName));
  }

  readDirectory(directoryName: string): readonly string[] {
    const directory = normalize(directoryName);
    return [...new Set([...this.files.keys(), ...this.directories]
      .filter((entry) => normalize(path.dirname(entry)) === directory)
      .map((entry) => path.basename(entry)))]
      .sort((left, right) => left.localeCompare(right));
  }

  directoryExists(directoryName: string): boolean {
    return this.directories.has(normalize(directoryName));
  }

  realpath(fileName: string): string {
    return normalize(fileName);
  }

  matchFiles(rootDir: string): readonly string[] {
    const root = normalize(rootDir);
    return [...this.files.keys()].filter((fileName) => fileName.startsWith(`${root}/`)).sort();
  }
}

describe('SemanticRuntimeProjectInputAuthority', () => {
  test('a discovery walk lends fresh observations to new pulls, never to validation or other readers', () => {
    const rootDir = path.resolve('project-input', 'listed');
    const file = (name: string) => path.join(rootDir, name).replaceAll('\\', '/');
    const host = new MutableProjectInputHost();
    const view = new MutableProjectInputHost();
    for (const name of ['app.ts', 'sibling.ts', 'after.ts', 'open.ts']) {
      host.write(file(name), '');
      view.write(file(name), '');
    }
    const reads = vi.spyOn(view, 'fileExists');
    const authority = new SemanticRuntimeProjectInputAuthority(Object.assign(host, { createDiscoveryView: () => view }), {
      authorityForRead(descriptor) {
        return descriptor.kind === SemanticRuntimeProjectInputReadKind.FileExistence && descriptor.fileName === file('open.ts')
          ? { mode: SemanticRuntimeProjectInputCurrentnessMode.PushObserved }
          : null;
      },
    });
    const generation = authority.capture({ projectKey: 'listed', rootDir });
    const scope = generation.createReadScope('walk');
    const peer = authority.capture({ projectKey: 'other', rootDir });
    const operation = generation.createReadScope('answer', 'operation');
    const invalid = vi.fn();
    expect(() => peer.readDiscovery(scope, invalid)).toThrow(/retained scope/);
    expect(() => generation.readDiscovery(operation, invalid)).toThrow(/retained scope/);
    expect(invalid).not.toHaveBeenCalled();
    const escaped = generation.readDiscovery(scope, walk => {
      expect(walk.fileExists(file('app.ts'))).toBe(true);
      expect(walk.fileExists(file('missing.ts'))).toBe(false);
      expect(walk.fileExists(file('open.ts'))).toBe(true);
      expect(generation.host.fileExists(file('sibling.ts'))).toBe(true);
      return walk;
    });
    expect(scope.readRegisteredInputs()).toHaveLength(3);
    expect(escaped.fileExists(file('after.ts'))).toBe(true);
    host.write(file('missing.ts'), '');
    expect(generation.validateRegisteredInputValues().isCurrent).toBe(false);
    expect(reads.mock.calls).toEqual([[file('app.ts')], [file('missing.ts')]]);
  });

  test('a file event stops even the remainder of an in-progress discovery view', () => {
    const rootDir = path.resolve('project-input', 'revoked-list');
    const host = new MutableProjectInputHost();
    const fresh = new MutableProjectInputHost();
    const authority = new SemanticRuntimeProjectInputAuthority(Object.assign(host, { createDiscoveryView: () => fresh }));
    const generation = authority.captureWorkspace({ workspaceInputKey: 'discovery', rootDir });
    const marker = path.join(rootDir, 'package.json');
    const appeared = generation.readDiscovery(generation.createReadScope('markers'), walk => {
      expect(walk.readDirectory(rootDir)).toEqual([]);
      host.write(marker, '{}');
      authority.advance([new SemanticRuntimeProjectInputChange(SemanticRuntimeProjectInputChangeKind.FileValue, marker)]);
      return walk.fileExists(marker);
    });
    expect(appeared).toBe(true);
  });

  test('a validation view belongs to one proof and cannot outlive an input event', () => {
    const rootDir = path.resolve('project-input', 'batched');
    const file = path.join(rootDir, 'leaf.ts');
    const other = path.join(rootDir, 'new.ts');
    const host = new MutableProjectInputHost();
    const freshView = vi.fn(() => host);
    const authority = new SemanticRuntimeProjectInputAuthority(Object.assign(host, { createValidationView: freshView }));
    const generation = authority.capture({ projectKey: 'batched', rootDir });
    host.write(file, 'export {};');
    generation.host.readDirectory(rootDir);
    generation.host.fileExists(file);
    generation.host.fileExists(other);
    expect(freshView).not.toHaveBeenCalled();
    expect(generation.validate().isCurrent).toBe(true);
    expect(freshView).toHaveBeenCalledTimes(1);
    expect(generation.validateRegisteredInputValues().isCurrent).toBe(true);
    expect(freshView).toHaveBeenCalledTimes(2);
    const scope = new ComputationReadValidationScope();
    const [first, second] = generation.readRegisteredInputs();
    expect(first!.validateObservedValue(scope).isCurrent).toBe(true);
    authority.advance([new SemanticRuntimeProjectInputChange(SemanticRuntimeProjectInputChangeKind.FileValue, file)]);
    expect(second!.validateObservedValue(scope).isCurrent).toBe(true);
    expect(freshView).toHaveBeenCalledTimes(4);
    host.write(other, 'export {};');
    expect(generation.validateRegisteredInputValues().isCurrent).toBe(false);
    expect(freshView).toHaveBeenCalledTimes(5);
  });

  test('an unchanged pull cannot validate or rebase a witness revoked during that pull', () => {
    const host = new MutableProjectInputHost();
    const file = path.resolve('project-input', 'review.ts');
    host.write(file, 'unchanged');
    const authority = new SemanticRuntimeProjectInputAuthority(host);
    const read = host.readFile.bind(host);
    const revokeDuringPull = () => vi.spyOn(host, 'readFile').mockImplementationOnce(name => {
      const value = read(name);
      authority.advance();
      return value;
    });
    const validating = authority.captureExactFileContentRead(file);
    revokeDuringPull();
    expect(validating.validate()).toEqual({
      isCurrent: false, currentRevision: 'event:1', changedFacets: ['file-content'],
    });
    const rebasing = authority.captureExactFileContentRead(file);
    revokeDuringPull();
    expect(rebasing.tryRebaseCurrent()).toBeNull();
    // A later observed-value comparison is not transferring a revoked generation.
    expect(rebasing.validateObservedValue().isCurrent).toBe(true);
    const current = authority.captureExactFileContentRead(file);
    expect(current.tryRebaseCurrent()).toBe(current);
  });

  test('operation probes borrow shared facts and carry positive and negative reads only in the answer', () => {
    const rootDir = normalize('C:/workspace/review');
    const selected = rootDir + '/selected.js';
    const alternate = rootDir + '/other.js';
    const missing = rootDir + '/new.js';
    const host = new MutableProjectInputHost();
    host.write(selected, 'one');
    host.write(alternate, 'two');
    const authority = new SemanticRuntimeProjectInputAuthority(host);
    const project = { projectKey: 'review', rootDir };
    const generation = authority.capture(project);
    expect(generation.host.readFile(selected)).toBe('one');
    const shared = generation.readRegisteredInputs();
    const answer = generation.createReadScope('answer');
    const review = generation.createReadScope('review', 'operation');
    generation.withReadScope(answer, () => {
      expect(review.host.readFile(selected)).toBe('one');
      expect(review.host.readFile(alternate)).toBe('two');
      expect(review.host.readFile(missing)).toBeUndefined();
      host.write(alternate, 'six');
      host.write(missing, 'new');
      expect(review.host.readFile(alternate)).toBe('two');
      expect(review.host.readFile(missing)).toBeUndefined();
    });
    expect([selected, alternate, missing].map(file => host.fileReadCount(file))).toEqual([1, 1, 1]);
    expect(answer.readRegisteredInputs()).toEqual(review.readRegisteredInputs());
    expect(answer.readRegisteredInputs()).toHaveLength(3);
    expect(answer.readRegisteredInputs()).toContain(shared[0]);
    expect(review.tryRebaseCurrent(generation)).toBe(false);
    expect(generation.readRegisteredInputs()).toEqual(shared);
    expect(authority.capture(project)).toBe(generation);
    expect([selected, alternate, missing].map(file => host.fileReadCount(file))).toEqual([2, 1, 1]);
    expect(answer.readRegisteredInputs().filter(read => !read.validateObservedValue().isCurrent)).toHaveLength(2);
    expect(generation.host.readFile(alternate)).toBe('six');
    expect(generation.host.readFile(missing)).toBe('new');
    host.write(alternate, 'ten');
    const next = authority.capture(project);
    expect(next).not.toBe(generation);
    expect(review.tryRebaseCurrentInScope(next, new ComputationReadValidationScope())).toBe(false);
    expect(next.readRegisteredInputs()).toHaveLength(0);
  });

  test('checks cancellation before every Node host operation', () => {
    const checkpointFailure = new Error('cancelled at host boundary');
    const beforeHostOperation = vi.fn(() => {
      throw checkpointFailure;
    });
    const host = new NodeSemanticRuntimeProjectInputHost(null, beforeHostOperation);
    const rootDir = path.resolve('project-input-checkpoint');
    const fileName = path.join(rootDir, 'app.ts');
    const operations = [
      () => host.readFile(fileName),
      () => host.fileExists(fileName),
      () => host.readDirectory(rootDir),
      () => host.directoryExists(rootDir),
      () => host.realpath(fileName),
      () => host.matchFiles(rootDir, ['.ts'], [], ['**/*.ts'], 1),
    ];

    for (const operation of operations) {
      expect(operation).toThrow(checkpointFailure);
    }
    expect(beforeHostOperation).toHaveBeenCalledTimes(operations.length);
  });

  test('replaces a generation when positive or negative host reads change', () => {
    const rootDir = normalize('C:/workspace/app');
    const sourceFile = normalize(`${rootDir}/src/app.ts`);
    const missingFile = normalize(`${rootDir}/src/missing.ts`);
    const host = new MutableProjectInputHost();
    host.write(sourceFile, 'export class App {}');
    const authority = new SemanticRuntimeProjectInputAuthority(host);

    const first = authority.capture({ projectKey: 'app', rootDir });
    expect(first.host.readFile(sourceFile)).toBe('export class App {}');
    expect(first.host.fileExists(missingFile)).toBe(false);
    expect(first.validate().isCurrent).toBe(true);
    expect(first.readRegisteredInputs().map((read) => read.kind)).toEqual([
      SemanticRuntimeProjectInputReadKind.FileContent,
      SemanticRuntimeProjectInputReadKind.FileExistence,
    ]);

    host.write(sourceFile, 'export class App { title = "changed"; }');
    host.write(missingFile, 'export const admitted = true;');
    expect(first.validate()).toMatchObject({
      isCurrent: false,
      changedFacets: expect.arrayContaining([
        SemanticRuntimeProjectInputReadKind.FileContent,
        SemanticRuntimeProjectInputReadKind.FileExistence,
      ]),
    });

    const second = authority.capture({ projectKey: 'app', rootDir });
    expect(second).not.toBe(first);
    expect(second.revision).not.toBe(first.revision);
    expect(first.isCurrent()).toBe(false);
    expect(second.host.readFile(sourceFile)).toContain('changed');
    expect(second.host.fileExists(missingFile)).toBe(true);
  });

  test('keeps one immutable host snapshot during a run and rejects it at validation', () => {
    const rootDir = normalize('C:/workspace/app');
    const sourceFile = normalize(`${rootDir}/src/app.ts`);
    const host = new MutableProjectInputHost();
    host.write(sourceFile, 'export const value = 1;');
    const authority = new SemanticRuntimeProjectInputAuthority(host);
    const generation = authority.capture({ projectKey: 'app', rootDir });

    expect(generation.host.readFile(sourceFile)).toContain('1');
    host.write(sourceFile, 'export const value = 2;');
    expect(generation.host.readFile(sourceFile)).toContain('1');
    expect(generation.validate()).toMatchObject({
      isCurrent: false,
      changedFacets: [SemanticRuntimeProjectInputReadKind.FileContent],
    });
  });

  test('classifies frozen exact descriptors and pull-validates every unclassified read kind', () => {
    const rootDir = normalize('C:/workspace/app');
    const sourceDir = normalize(`${rootDir}/src`);
    const sourceFile = normalize(`${sourceDir}/app.ts`);
    const host = new MutableProjectInputHost();
    host.write(sourceFile, 'export class App {}');
    const descriptors: SemanticRuntimeProjectInputReadDescriptor[] = [];
    const policy: SemanticRuntimeProjectInputCurrentnessPolicy = {
      authorityForRead(descriptor) {
        descriptors.push(descriptor);
        return null;
      },
    };
    const authority = new SemanticRuntimeProjectInputAuthority(host, policy);
    const generation = authority.capture({ projectKey: 'app', rootDir });
    const extensions = ['.ts'];
    const excludes = ['**/generated/**'];
    const includes = ['src/**/*.ts'];

    generation.host.readFile(sourceFile);
    generation.host.fileExists(sourceFile);
    generation.host.readDirectory(sourceDir);
    generation.host.directoryExists(sourceDir);
    generation.host.realpath(sourceFile);
    generation.host.matchFiles(rootDir, extensions, excludes, includes, 4);
    extensions.push('.js');
    excludes.push('**/later/**');
    includes.push('other/**/*.ts');

    expect(descriptors).toEqual([
      { kind: SemanticRuntimeProjectInputReadKind.FileContent, fileName: sourceFile },
      { kind: SemanticRuntimeProjectInputReadKind.FileExistence, fileName: sourceFile },
      { kind: SemanticRuntimeProjectInputReadKind.DirectoryEntries, directoryName: sourceDir },
      { kind: SemanticRuntimeProjectInputReadKind.DirectoryExistence, directoryName: sourceDir },
      { kind: SemanticRuntimeProjectInputReadKind.Realpath, fileName: sourceFile },
      {
        kind: SemanticRuntimeProjectInputReadKind.MatchedFiles,
        rootDir,
        extensions: ['.ts'],
        excludes: ['**/generated/**'],
        includes: ['src/**/*.ts'],
        depth: 4,
      },
    ]);
    expect(descriptors.every(Object.isFrozen)).toBe(true);
    const matched = descriptors.at(-1);
    expect(matched?.kind).toBe(SemanticRuntimeProjectInputReadKind.MatchedFiles);
    if (matched?.kind === SemanticRuntimeProjectInputReadKind.MatchedFiles) {
      expect(Object.isFrozen(matched.extensions)).toBe(true);
      expect(Object.isFrozen(matched.excludes)).toBe(true);
      expect(Object.isFrozen(matched.includes)).toBe(true);
    }
    const reads = generation.readRegisteredInputs();
    expect(reads.every((read) =>
      read.currentnessAuthority.mode === SemanticRuntimeProjectInputCurrentnessMode.PullValidated
    )).toBe(true);
    expect(reads.every((read) => Object.isFrozen(read.currentnessAuthority))).toBe(true);
    const validations = reads.map((read) => vi.spyOn(read, 'validate'));
    expect(generation.validate().isCurrent).toBe(true);
    expect(validations.every((validation) => validation.mock.calls.length === 1)).toBe(true);
  });

  test('uses one explicit event sequence for editor-style revocation', () => {
    const rootDir = normalize('C:/workspace/app');
    const authority = new SemanticRuntimeProjectInputAuthority(new MutableProjectInputHost());
    const first = authority.capture({ projectKey: 'app', rootDir });

    expect(authority.advance()).toBe(1);
    expect(first.isCurrent()).toBe(false);
    expectGenerationCurrentnessChanged(
      () => first.host.fileExists(`${rootDir}/src/app.ts`),
      ['project-input-generation:app'],
    );

    const second = authority.capture({ projectKey: 'app', rootDir });
    expect(second.eventSequence).toBe(1);
    expect(second.isCurrent()).toBe(true);
  });

  test('rejects a generation revoked reentrantly by one of its pull-validation callbacks', () => {
    const rootDir = normalize('C:/workspace/app');
    const sourceFile = normalize(`${rootDir}/src/app.ts`);
    const host = new MutableProjectInputHost();
    host.write(sourceFile, 'export const value = 1;');
    const authority = new SemanticRuntimeProjectInputAuthority(host);
    const generation = authority.capture({ projectKey: 'app', rootDir });
    generation.host.readFile(sourceFile);
    const read = generation.readRegisteredInputs()[0]!;
    const validate = read.validate.bind(read);
    vi.spyOn(read, 'validate').mockImplementation(() => {
      const result = validate();
      authority.advance();
      return result;
    });

    expect(generation.validate()).toMatchObject({
      isCurrent: false,
      changedFacets: expect.arrayContaining(['generation']),
    });
    expect(generation.isCurrent()).toBe(false);
    expect(authority.capture({ projectKey: 'app', rootDir })).not.toBe(generation);
  });

  test('keeps exact file-value transfer separate from structural source-world membership', () => {
    const rootDir = normalize('C:/workspace/app');
    const sourceFile = normalize(`${rootDir}/src/app.ts`);
    const markerFile = normalize(`${rootDir}/packages/feature/package.json`);
    const authority = new SemanticRuntimeProjectInputAuthority(new MutableProjectInputHost());
    const firstProject = authority.capture({ projectKey: 'app', rootDir });
    const firstWorkspace = authority.captureWorkspace({ workspaceInputKey: 'workspace', rootDir });
    const exactFile = new SemanticRuntimeProjectInputChange(
      SemanticRuntimeProjectInputChangeKind.FileValue,
      sourceFile,
    );

    expect(exactFile).toMatchObject({
      kind: SemanticRuntimeProjectInputChangeKind.FileValue,
      path: sourceFile,
    });
    expect(Object.isFrozen(exactFile)).toBe(true);
    authority.advance([exactFile]);
    expect(firstProject.isCurrent()).toBe(false);
    expect(firstWorkspace.isCurrent()).toBe(true);

    const secondWorkspace = authority.captureWorkspace({ workspaceInputKey: 'workspace', rootDir });
    expect(secondWorkspace).toBe(firstWorkspace);
    const structural = new SemanticRuntimeProjectInputChange(
      SemanticRuntimeProjectInputChangeKind.StructuralMembership,
      markerFile,
    );
    expect(structural).toMatchObject({
      kind: SemanticRuntimeProjectInputChangeKind.StructuralMembership,
      path: markerFile,
    });
    expect(Object.isFrozen(structural)).toBe(true);
    authority.advance([structural]);
    expect(firstWorkspace.isCurrent()).toBe(false);
    expect(authority.captureWorkspace({ workspaceInputKey: 'workspace', rootDir })).not.toBe(firstWorkspace);
  });

  test('compacts exact file-event watermarks behind a broad structural event without reviving older reads', () => {
    const rootDir = normalize('C:/workspace/app');
    const firstFile = normalize(`${rootDir}/src/first.ts`);
    const secondFile = normalize(`${rootDir}/src/second.ts`);
    const host = new MutableProjectInputHost();
    host.write(firstFile, 'export const first = 1;');
    host.write(secondFile, 'export const second = 1;');
    const authority = new SemanticRuntimeProjectInputAuthority(
      host,
      pushObservedFileContentPolicy(firstFile, secondFile),
    );
    const beforeChanges = authority.captureExactFileContentRead(firstFile);

    authority.advance([new SemanticRuntimeProjectInputChange(
      SemanticRuntimeProjectInputChangeKind.FileValue,
      firstFile,
    )]);
    authority.advance([new SemanticRuntimeProjectInputChange(
      SemanticRuntimeProjectInputChangeKind.FileValue,
      secondFile,
    )]);
    expect(authority.readRetainedFileValueChangePathCount()).toBe(2);
    expect(beforeChanges.validateObservedValue().isCurrent).toBe(false);

    const afterExactChanges = authority.captureExactFileContentRead(firstFile);
    expect(afterExactChanges.validateObservedValue().isCurrent).toBe(true);
    authority.advance([new SemanticRuntimeProjectInputChange(
      SemanticRuntimeProjectInputChangeKind.StructuralMembership,
      path.join(rootDir, 'package.json'),
    )]);

    expect(authority.readRetainedFileValueChangePathCount()).toBe(0);
    expect(beforeChanges.validateObservedValue().isCurrent).toBe(false);
    expect(afterExactChanges.validateObservedValue().isCurrent).toBe(false);
    expect(authority.captureExactFileContentRead(firstFile).validateObservedValue().isCurrent).toBe(true);
  });

  test('keeps file identity current and timestamps a late workspace content read at its observation sequence', () => {
    const rootDir = normalize('C:/workspace/app');
    const sourceFile = normalize(`${rootDir}/src/app.ts`);
    const host = new MutableProjectInputHost();
    host.write(sourceFile, 'export const value = 1;');
    const authority = new SemanticRuntimeProjectInputAuthority(
      host,
      { authorityForRead: () => ({ mode: SemanticRuntimeProjectInputCurrentnessMode.PushObserved }) },
    );
    const workspace = authority.captureWorkspace({ workspaceInputKey: 'workspace', rootDir });
    expect(workspace.host.fileExists(sourceFile)).toBe(true);

    host.write(sourceFile, 'export const value = 2;');
    authority.advance([
      new SemanticRuntimeProjectInputChange(
        SemanticRuntimeProjectInputChangeKind.FileValue,
        sourceFile,
      ),
    ]);

    expect(workspace.isCurrent()).toBe(true);
    expect(workspace.host.readFile(sourceFile)).toContain('2');
    const reads = workspace.readRegisteredInputs();
    expect(reads.find((read) => read.kind === SemanticRuntimeProjectInputReadKind.FileExistence)
      ?.validateObservedValue().isCurrent).toBe(true);
    expect(reads.find((read) => read.kind === SemanticRuntimeProjectInputReadKind.FileContent)
      ?.validateObservedValue().isCurrent).toBe(true);
    expect(authority.captureWorkspace({ workspaceInputKey: 'workspace', rootDir })).toBe(workspace);
  });

  test('a reentrant edit cannot give a first push sample the newer event stamp', () => {
    const rootDir = normalize('C:/workspace/app');
    const file = normalize(`${rootDir}/package.json`);
    const host = new MutableProjectInputHost();
    const authority = new SemanticRuntimeProjectInputAuthority(host, pushObservedFileContentPolicy(file));
    const scope = { workspaceInputKey: 'workspace', rootDir };
    const first = authority.captureWorkspace(scope);
    host.write(file, 'old');
    const read = host.readFile.bind(host);
    vi.spyOn(host, 'readFile').mockImplementationOnce(name => {
      const value = read(name);
      host.write(file, 'new');
      authority.advance([new SemanticRuntimeProjectInputChange(SemanticRuntimeProjectInputChangeKind.FileValue, file)]);
      return value;
    });
    expect(first.host.readFile(file)).toBe('old');
    expect(first.validateRegisteredInputValues().isCurrent).toBe(false);
    const second = authority.captureWorkspace(scope);
    expect(second).not.toBe(first);
    expect(second.host.readFile(file)).toBe('new');
  });

  test('file-value revocation follows project boundaries and exact external reads, including the first sample', () => {
    const north = { projectKey: 'north', rootDir: normalize('C:/workspace/app') };
    const south = { projectKey: 'south', rootDir: normalize('C:/workspace/app-extra') };
    const file = normalize(`${south.rootDir}/card.ts`);
    const shared = normalize('C:/elsewhere/shared.d.ts');
    const host = new MutableProjectInputHost();
    const authority = new SemanticRuntimeProjectInputAuthority(host, pushObservedFileContentPolicy(file, shared));
    const advance = (name: string) => authority.advance([
      new SemanticRuntimeProjectInputChange(SemanticRuntimeProjectInputChangeKind.FileValue, name),
    ]);
    host.write(file, 'first');
    const a = authority.capture(north);
    const b = authority.capture(south);
    expect(a.host.fileExists(file)).toBe(true);
    expect(b.host.readFile(file)).toBe('first');
    host.write(file, 'second');
    advance(file);
    expect(b.isCurrent()).toBe(false);
    expect(authority.capture(north)).toBe(a);
    // A cross-root read first requested after the event sees the current text.
    expect(a.host.readFile(file)).toBe('second');
    const nextB = authority.capture(south);
    advance(file);
    expect(a.isCurrent()).toBe(false);
    expect(nextB.isCurrent()).toBe(false);

    const nextA = authority.capture(north);
    const currentB = authority.capture(south);
    expect(nextA.host.readFile(shared)).toBeUndefined();
    host.write(shared, 'body');
    const read = host.readFile.bind(host);
    vi.spyOn(host, 'readFile').mockImplementationOnce(name => {
      const value = read(name);
      host.write(shared, 'replacement');
      advance(shared);
      return value;
    });
    currentB.createReadScope('check').host.readFile(shared);
    expect(currentB.isCurrent()).toBe(false);
    expect(nextA.isCurrent()).toBe(false);
    expect(authority.capture(south).host.readFile(shared)).toBe('replacement');
  });

  test('a structural handoff releases retired root manifests without reviving an old witness', () => {
    const host = new MutableProjectInputHost();
    const authority = new SemanticRuntimeProjectInputAuthority(host);
    for (let i = 0; i < 10; i++) {
      const projectKey = 'app-' + i;
      const rootDir = normalize('C:/workspace/' + projectKey);
      const external = normalize('C:/shared/' + projectKey + '.ts');
      const project = authority.capture({ projectKey, rootDir });
      const workspace = authority.captureWorkspace({ workspaceInputKey: projectKey, rootDir });
      project.host.readFile(external);
      workspace.host.readFile(external);
      expect(authority.hasCapturedFileContent(external)).toBe(true);
      authority.advance(i % 2 === 0 ? null : [
        new SemanticRuntimeProjectInputChange(SemanticRuntimeProjectInputChangeKind.StructuralMembership, rootDir),
      ]);
      expect(project.isCurrent()).toBe(false);
      expect(workspace.isCurrent()).toBe(false);
      expect(authority.currentRevision(projectKey)).toBe('absent');
      expect(authority.currentWorkspaceRevision(projectKey)).toBe('absent');
      expect(authority.hasCapturedFileContent(external)).toBe(false);
      expect(authority.capture({ projectKey, rootDir })).not.toBe(project);
      expect(project.isCurrent()).toBe(false);
    }
  });

  test('the host fans out notifications, not a single capture even for identical project and workspace descriptors', () => {
    const host = new MutableProjectInputHost();
    const dependency = normalize('C:/shared/driver.ts');
    const rootDir = normalize('C:/workspace/app');
    const project = { projectKey: 'app', rootDir };
    const descriptor = { workspaceInputKey: 'app', rootDir };
    host.write(dependency, 'old');
    const source = new SemanticRuntimeProjectInputAuthority(host, pushObservedFileContentPolicy(dependency));
    const a = SemanticRuntimeProjectInputAuthority.forManagedSession(source);
    const b = SemanticRuntimeProjectInputAuthority.forManagedSession(source);
    const aProject = a.authority.capture(project), bProject = b.authority.capture(project);
    const aDiscovery = a.authority.captureWorkspace(descriptor), bDiscovery = b.authority.captureWorkspace(descriptor);
    expect(aProject.host.readFile(dependency)).toBe('old');
    expect(aDiscovery.host.readFile(dependency)).toBe('old');
    expect(bProject.host.fileExists(dependency)).toBe(true);
    expect(b.hasCapturedRead(source.fileContentReadKey(dependency))).toBe(false);
    // A caller inspecting the aggregate host can still filter by admitted roots.
    // The discovery-only path and project match are independent authorities.
    const scope = { semanticWorkspaceKey: 'other', projects: [project] };
    expect(source.hasCapturedFileContent(dependency, scope)).toBe(true);
    expect(source.hasCapturedFileContent(dependency, {
      ...scope, projects: [{ ...project, rootDir: normalize('C:/workspace/unrelated') }],
    })).toBe(false);
    expect(source.hasCapturedFileContent(dependency, { semanticWorkspaceKey: 'app', projects: [] })).toBe(true);
    expect(bProject.revision).not.toBe(aProject.revision);
    expect(bDiscovery.revision).not.toBe(aDiscovery.revision);

    host.write(dependency, 'new');
    source.advance([new SemanticRuntimeProjectInputChange(SemanticRuntimeProjectInputChangeKind.FileValue, dependency)]);
    expect(aProject.isCurrent()).toBe(false);
    expect(b.authority.capture(project)).toBe(bProject);
    // Discovery keeps its generation until exact value validation. The other discovery was never subscribed.
    expect(aDiscovery.isCurrent()).toBe(true);
    expect(aDiscovery.validateRegisteredInputValues().isCurrent).toBe(false);
    expect(a.authority.captureWorkspace(descriptor).host.readFile(dependency)).toBe('new');
    expect(aDiscovery.isCurrent()).toBe(false);
    expect(b.authority.captureWorkspace(descriptor)).toBe(bDiscovery);
    const replacement = a.authority.capture(project);
    expect(replacement.host.readFile(dependency)).toBe('new');
    a.retain(null);
    expect(replacement.isCurrent()).toBe(false);
    expect(source.hasCapturedFileContent(dependency)).toBe(false);
    expect(source.hasCapturedFileContent(dependency, scope)).toBe(false);
    expect(bProject.isCurrent()).toBe(true);
    expect(bDiscovery.isCurrent()).toBe(true);

    source.advance();
    expect(bProject.isCurrent()).toBe(false);
    expect(bDiscovery.isCurrent()).toBe(false);
    const reentered = b.authority.capture(project);
    expect(reentered.host.readFile(dependency)).toBe('new');
    source.advance([new SemanticRuntimeProjectInputChange(SemanticRuntimeProjectInputChangeKind.FileValue, dependency)]);
    expect(reentered.isCurrent()).toBe(false);
  });

  test('invalidates exact workspace values when a later validation callback publishes a relevant event', () => {
    const rootDir = normalize('C:/workspace/app');
    const pushedFile = normalize(`${rootDir}/src/pushed.ts`);
    const pulledFile = normalize(`${rootDir}/src/pulled.ts`);
    const host = new MutableProjectInputHost();
    host.write(pushedFile, 'export const pushed = true;');
    host.write(pulledFile, 'export const pulled = true;');
    const authority = new SemanticRuntimeProjectInputAuthority(host, pushObservedFileContentPolicy(pushedFile));
    const workspace = authority.captureWorkspace({ workspaceInputKey: 'workspace', rootDir });
    workspace.host.readFile(pushedFile);
    workspace.host.readFile(pulledFile);
    const reads = workspace.readRegisteredInputs();
    const pulledRead = reads.find((read) => read.descriptor.kind === SemanticRuntimeProjectInputReadKind.FileContent
      && read.descriptor.fileName === pulledFile)!;
    const validatePulled = pulledRead.validateObservedValue.bind(pulledRead);
    vi.spyOn(pulledRead, 'validateObservedValue').mockImplementation(() => {
      const result = validatePulled();
      authority.advance([
        new SemanticRuntimeProjectInputChange(
          SemanticRuntimeProjectInputChangeKind.FileValue,
          pushedFile,
        ),
      ]);
      return result;
    });

    expect(workspace.validateRegisteredInputValues()).toMatchObject({
      isCurrent: false,
      changedFacets: [SemanticRuntimeProjectInputReadKind.FileContent],
    });
    expect(workspace.isCurrent()).toBe(true);
    expect(authority.captureWorkspace({ workspaceInputKey: 'workspace', rootDir })).not.toBe(workspace);
  });

  test('rechecks workspace generation ownership after exact-value validation returns', () => {
    const rootDir = normalize('C:/workspace/app');
    const sourceFile = normalize(`${rootDir}/src/app.ts`);
    const host = new MutableProjectInputHost();
    host.write(sourceFile, 'export const value = true;');
    const authority = new SemanticRuntimeProjectInputAuthority(host);
    const workspace = authority.captureWorkspace({ workspaceInputKey: 'workspace', rootDir });
    workspace.host.readFile(sourceFile);
    const validate = workspace.validateRegisteredInputValues.bind(workspace);
    vi.spyOn(workspace, 'validateRegisteredInputValues').mockImplementation(() => {
      const result = validate();
      authority.advance([
        new SemanticRuntimeProjectInputChange(
          SemanticRuntimeProjectInputChangeKind.StructuralMembership,
          sourceFile,
        ),
      ]);
      return result;
    });

    expect(authority.captureWorkspace({ workspaceInputKey: 'workspace', rootDir })).not.toBe(workspace);
    expect(workspace.isCurrent()).toBe(false);
  });

  test('uses exact push observation as currentness proof without polling that read', () => {
    const rootDir = normalize('C:/workspace/app');
    const sourceFile = normalize(`${rootDir}/src/app.ts`);
    const host = new MutableProjectInputHost();
    host.write(sourceFile, 'export const value = 1;');
    const authority = new SemanticRuntimeProjectInputAuthority(
      host,
      pushObservedFileContentPolicy(sourceFile),
    );
    const first = authority.capture({ projectKey: 'app', rootDir });

    expect(first.host.readFile(sourceFile)).toContain('1');
    const exactReadValidation = vi.spyOn(first.readRegisteredInputs()[0]!, 'validate');
    host.resetFileReadCounts();
    expect(first.validate().isCurrent).toBe(true);
    expect(authority.capture({ projectKey: 'app', rootDir })).toBe(first);
    expect(exactReadValidation).not.toHaveBeenCalled();
    expect(host.fileReadCount(sourceFile)).toBe(0);

    host.write(sourceFile, 'export const value = 2;');
    expect(first.validate().isCurrent).toBe(true);
    expect(host.fileReadCount(sourceFile)).toBe(0);

    authority.advance();
    expect(first.validate().isCurrent).toBe(false);
    const second = authority.capture({ projectKey: 'app', rootDir });
    expect(second).not.toBe(first);
    expect(second.host.readFile(sourceFile)).toContain('2');
    expect(host.fileReadCount(sourceFile)).toBe(1);
  });

  test('validates only the compact pull subset and replaces locally on a typed pull mismatch', () => {
    const rootDir = normalize('C:/workspace/app');
    const pushedFile = normalize(`${rootDir}/src/open.ts`);
    const snapshotFile = normalize(`${rootDir}/src/generated.ts`);
    const pulledFile = normalize(`${rootDir}/shared/dependency.ts`);
    const host = new MutableProjectInputHost();
    host.write(pushedFile, 'export const open = 1;');
    host.write(snapshotFile, 'export const generated = 1;');
    host.write(pulledFile, 'export const dependency = 1;');
    const authority = new SemanticRuntimeProjectInputAuthority(host, {
      authorityForRead(descriptor) {
        if (descriptor.kind !== SemanticRuntimeProjectInputReadKind.FileContent) return null;
        if (descriptor.fileName === pushedFile) {
          return { mode: SemanticRuntimeProjectInputCurrentnessMode.PushObserved };
        }
        if (descriptor.fileName === snapshotFile) {
          return {
            mode: SemanticRuntimeProjectInputCurrentnessMode.SessionSnapshot,
            snapshotIdentity: 'build-snapshot-1',
          };
        }
        return null;
      },
    });
    const first = authority.capture({ projectKey: 'app', rootDir });
    first.host.readFile(pushedFile);
    first.host.readFile(snapshotFile);
    first.host.readFile(pulledFile);
    const reads = first.readRegisteredInputs();
    const pushed = reads.find((read) => read.descriptor.kind === SemanticRuntimeProjectInputReadKind.FileContent
      && read.descriptor.fileName === pushedFile)!;
    const snapshot = reads.find((read) => read.descriptor.kind === SemanticRuntimeProjectInputReadKind.FileContent
      && read.descriptor.fileName === snapshotFile)!;
    const pulled = reads.find((read) => read.descriptor.kind === SemanticRuntimeProjectInputReadKind.FileContent
      && read.descriptor.fileName === pulledFile)!;
    const pushedValidation = vi.spyOn(pushed, 'validate');
    const snapshotValidation = vi.spyOn(snapshot, 'validate');
    const pulledValidation = vi.spyOn(pulled, 'validate');

    host.resetFileReadCounts();
    expect(first.validate().isCurrent).toBe(true);
    expect(pushedValidation).not.toHaveBeenCalled();
    expect(snapshotValidation).not.toHaveBeenCalled();
    expect(pulledValidation).toHaveBeenCalledOnce();
    expect(host.fileReadCount(pushedFile)).toBe(0);
    expect(host.fileReadCount(snapshotFile)).toBe(0);
    expect(host.fileReadCount(pulledFile)).toBe(1);

    host.write(pushedFile, 'export const open = 2;');
    host.write(snapshotFile, 'export const generated = 2;');
    pulledValidation.mockClear();
    host.resetFileReadCounts();
    expect(first.validate().isCurrent).toBe(true);
    expect(pulledValidation).toHaveBeenCalledOnce();
    expect(host.fileReadCount(pushedFile)).toBe(0);
    expect(host.fileReadCount(snapshotFile)).toBe(0);
    expect(host.fileReadCount(pulledFile)).toBe(1);

    host.write(pulledFile, 'export const dependency = 2;');
    const mismatch = first.validate();
    expect(mismatch).toMatchObject({
      isCurrent: false,
      changedFacets: [SemanticRuntimeProjectInputReadKind.FileContent],
    });
    expect(authority.currentEventSequence).toBe(0);
    const second = authority.capture({ projectKey: 'app', rootDir });
    expect(second).not.toBe(first);
    expect(second.eventSequence).toBe(0);
    expect(second.revision).not.toBe(first.revision);
    expect(first.isCurrent()).toBe(false);
  });

  test('recaptures mode and snapshot-identity transitions across generations', () => {
    const rootDir = normalize('C:/workspace/app');
    const sourceFile = normalize(`${rootDir}/src/app.ts`);
    const host = new MutableProjectInputHost();
    host.write(sourceFile, 'export const value = 1;');
    let mode = SemanticRuntimeProjectInputCurrentnessMode.PushObserved;
    let snapshotIdentity = 'snapshot-a';
    const authority = new SemanticRuntimeProjectInputAuthority(host, {
      authorityForRead(descriptor) {
        if (
          descriptor.kind !== SemanticRuntimeProjectInputReadKind.FileContent
          || descriptor.fileName !== sourceFile
        ) return null;
        return mode === SemanticRuntimeProjectInputCurrentnessMode.SessionSnapshot
          ? { mode, snapshotIdentity }
          : { mode };
      },
    });
    const first = authority.capture({ projectKey: 'app', rootDir });
    const scope = first.createReadScope('transitioning-consumer');
    const otherScope = first.createReadScope('other-transitioning-consumer');
    expect(scope.host.readFile(sourceFile)).toContain('1');
    expect(otherScope.host.readFile(sourceFile)).toContain('1');

    mode = SemanticRuntimeProjectInputCurrentnessMode.SessionSnapshot;
    authority.advance();
    const second = authority.capture({ projectKey: 'app', rootDir });
    host.resetFileReadCounts();
    expect(scope.tryRebaseCurrent(second)).toBe(true);
    expect(otherScope.tryRebaseCurrent(second)).toBe(true);
    expect(host.fileReadCount(sourceFile)).toBe(1);
    expect(otherScope.readRegisteredInputs()[0]).toBe(scope.readRegisteredInputs()[0]);
    expect(scope.readRegisteredInputs()[0]?.currentnessAuthority).toEqual({
      mode: SemanticRuntimeProjectInputCurrentnessMode.SessionSnapshot,
      snapshotIdentity: 'snapshot-a',
    });

    authority.advance();
    const third = authority.capture({ projectKey: 'app', rootDir });
    host.resetFileReadCounts();
    expect(scope.tryRebaseCurrent(third)).toBe(true);
    expect(host.fileReadCount(sourceFile)).toBe(0);

    host.write(sourceFile, 'export const value = 2;');
    snapshotIdentity = 'snapshot-b';
    authority.advance();
    const fourth = authority.capture({ projectKey: 'app', rootDir });
    host.resetFileReadCounts();
    expect(scope.tryRebaseCurrent(fourth)).toBe(false);
    expect(host.fileReadCount(sourceFile)).toBe(1);

    host.write(sourceFile, 'export const value = 1;');
    mode = SemanticRuntimeProjectInputCurrentnessMode.PullValidated;
    authority.advance();
    const fifth = authority.capture({ projectKey: 'app', rootDir });
    host.resetFileReadCounts();
    expect(scope.tryRebaseCurrent(fifth)).toBe(true);
    expect(host.fileReadCount(sourceFile)).toBe(1);
    expect(scope.readRegisteredInputs()[0]?.currentnessAuthority).toEqual({
      mode: SemanticRuntimeProjectInputCurrentnessMode.PullValidated,
    });
  });

  test('applies explicit push and snapshot guarantees to directory and matched-file requests', () => {
    const rootDir = normalize('C:/workspace/app');
    const sourceDir = normalize(`${rootDir}/src`);
    const host = new MutableProjectInputHost();
    host.write(`${sourceDir}/app.ts`, 'export class App {}');
    let snapshotIdentity = 'tree-1';
    const authority = new SemanticRuntimeProjectInputAuthority(host, {
      authorityForRead(descriptor) {
        switch (descriptor.kind) {
          case SemanticRuntimeProjectInputReadKind.DirectoryEntries:
            return descriptor.directoryName === sourceDir
              ? { mode: SemanticRuntimeProjectInputCurrentnessMode.PushObserved }
              : null;
          case SemanticRuntimeProjectInputReadKind.MatchedFiles:
            return descriptor.rootDir === rootDir
              ? {
                  mode: SemanticRuntimeProjectInputCurrentnessMode.SessionSnapshot,
                  snapshotIdentity,
                }
              : null;
          default:
            return null;
        }
      },
    });
    const first = authority.capture({ projectKey: 'app', rootDir });
    const directoryScope = first.createReadScope('directory-membership');
    const matchScope = first.createReadScope('matched-membership');
    expect(directoryScope.host.readDirectory(sourceDir)).toEqual(['app.ts']);
    expect(matchScope.host.matchFiles(rootDir, ['.ts'], [], ['src/**/*.ts'], 3)).toEqual([
      normalize(`${sourceDir}/app.ts`),
    ]);

    // Deliberately violate the tree-1 snapshot promise: the retained match proves why identity must name immutable
    // output, while the separately push-observed directory is revoked and recaptured by the broad event below.
    host.write(`${sourceDir}/later.ts`, 'export const later = true;');
    expect(first.validate().isCurrent).toBe(true);
    authority.advance();
    const second = authority.capture({ projectKey: 'app', rootDir });
    expect(directoryScope.tryRebaseCurrent(second)).toBe(false);
    expect(matchScope.tryRebaseCurrent(second)).toBe(true);

    snapshotIdentity = 'tree-2';
    authority.advance();
    const third = authority.capture({ projectKey: 'app', rootDir });
    expect(matchScope.tryRebaseCurrent(third)).toBe(false);
  });

  test('rejects session-snapshot currentness without an immutable snapshot identity', () => {
    const rootDir = normalize('C:/workspace/app');
    const sourceFile = normalize(`${rootDir}/src/app.ts`);
    const host = new MutableProjectInputHost();
    host.write(sourceFile, 'export class App {}');
    const authority = new SemanticRuntimeProjectInputAuthority(host, {
      authorityForRead: () => ({
        mode: SemanticRuntimeProjectInputCurrentnessMode.SessionSnapshot,
        snapshotIdentity: '   ',
      }),
    });
    const generation = authority.capture({ projectKey: 'app', rootDir });

    expect(() => generation.host.readFile(sourceFile)).toThrow(/non-empty snapshotIdentity/);
  });

  test('same-name case variants follow the checker host for the owner and an external consumer', () => {
    const owner = { projectKey: 'owner', rootDir: path.resolve('workspace/North') };
    const other = { projectKey: 'other', rootDir: path.resolve('workspace/South') };
    const file = path.join(owner.rootDir, 'card.ts');
    const host = new MutableProjectInputHost();
    host.write(file, 'export class Card {}');
    const authority = new SemanticRuntimeProjectInputAuthority(host, pushObservedFileContentPolicy(file));
    const north = authority.capture(owner);
    const south = authority.capture(other);
    expect(south.host.readFile(file)).toContain('class Card');
    authority.advance([new SemanticRuntimeProjectInputChange(
      SemanticRuntimeProjectInputChangeKind.FileValue, path.resolve('workspace/north/card.ts'),
    )]);
    expect(north.isCurrent()).toBe(ts.sys.useCaseSensitiveFileNames);
    expect(south.isCurrent()).toBe(ts.sys.useCaseSensitiveFileNames);
  });

  test('rebases unaffected consumer reads without polling after an exact file event', () => {
    const rootDir = normalize('C:/workspace/app');
    const scriptFile = normalize(`${rootDir}/src/app.ts`);
    const templateFile = normalize(`${rootDir}/src/app.html`);
    const host = new MutableProjectInputHost();
    host.write(scriptFile, 'export class App {}');
    host.write(templateFile, '<template>before</template>');
    const authority = new SemanticRuntimeProjectInputAuthority(
      host,
      pushObservedFileContentPolicy(scriptFile, templateFile),
    );
    const first = authority.capture({ projectKey: 'app', rootDir });
    const scriptConsumer = first.createReadScope('script-consumer');
    const templateConsumer = first.createReadScope('template-consumer');
    expect(scriptConsumer.host.readFile(scriptFile)).toContain('class App');
    expect(templateConsumer.host.readFile(templateFile)).toContain('before');

    host.write(templateFile, '<template>after</template>');
    host.resetFileReadCounts();
    authority.advance([
      new SemanticRuntimeProjectInputChange(SemanticRuntimeProjectInputChangeKind.FileValue, templateFile),
    ]);
    const second = authority.capture({ projectKey: 'app', rootDir });

    expect(scriptConsumer.tryRebaseCurrent(second)).toBe(true);
    expect(host.fileReadCount(scriptFile)).toBe(0);
    expect(templateConsumer.tryRebaseCurrent(second)).toBe(false);
    expect(host.fileReadCount(templateFile)).toBe(0);
  });

  test('does not transfer a revoked PushObserved proof after content cycles back to the same revision', () => {
    const rootDir = normalize('C:/workspace/app');
    const sourceFile = normalize(`${rootDir}/src/app.ts`);
    const host = new MutableProjectInputHost();
    const original = 'export const value = 1;';
    host.write(sourceFile, original);
    const authority = new SemanticRuntimeProjectInputAuthority(
      host,
      pushObservedFileContentPolicy(sourceFile),
    );
    const first = authority.capture({ projectKey: 'app', rootDir });
    const retained = first.createReadScope('retained-computation');
    expect(retained.host.readFile(sourceFile)).toBe(original);

    host.write(sourceFile, 'export const value = 2;');
    authority.advance([new SemanticRuntimeProjectInputChange(
      SemanticRuntimeProjectInputChangeKind.FileValue,
      sourceFile,
    )]);
    host.write(sourceFile, original);
    authority.advance([new SemanticRuntimeProjectInputChange(
      SemanticRuntimeProjectInputChangeKind.FileValue,
      sourceFile,
    )]);
    const restored = authority.capture({ projectKey: 'app', rootDir });
    const current = restored.createReadScope('current-computation');
    expect(current.host.readFile(sourceFile)).toBe(original);
    host.resetFileReadCounts();

    // The target generation already owns an equivalent read. Rebase must still refuse the older event capability;
    // accepting the cached value would leave a retained computation closure with an immediately stale receipt.
    expect(retained.tryRebaseCurrent(restored)).toBe(false);
    expect(host.fileReadCount(sourceFile)).toBe(0);
    expect(retained.belongsTo(first)).toBe(true);
  });

  test('does not carry a revoked push read through an intervening disk generation', () => {
    const rootDir = normalize('C:/workspace/app');
    const file = normalize(`${rootDir}/src/app.ts`);
    const peer = normalize(`${rootDir}/src/other.ts`);
    const host = new MutableProjectInputHost();
    host.write(file, 'export class App {}');
    host.write(peer, 'export class Other {}');
    let open = true;
    const policy = pushObservedFileContentPolicy(file, peer);
    const authority = new SemanticRuntimeProjectInputAuthority(host, {
      authorityForRead: descriptor =>
        !open && descriptor.kind === SemanticRuntimeProjectInputReadKind.FileContent && descriptor.fileName === file
          ? null
          : policy.authorityForRead(descriptor),
    });
    const first = authority.capture({ projectKey: 'app', rootDir });
    const retained = first.createReadScope('app');
    const unrelated = first.createReadScope('other');
    retained.host.readFile(file);
    unrelated.host.readFile(peer);
    const original = retained.readRegisteredInputs()[0]!;
    expect(original.currentnessAuthority.mode).toBe(SemanticRuntimeProjectInputCurrentnessMode.PushObserved);

    open = false;
    authority.advance([new SemanticRuntimeProjectInputChange(SemanticRuntimeProjectInputChangeKind.FileValue, file)]);
    const disk = authority.capture({ projectKey: 'app', rootDir });
    const fresh = disk.createReadScope('fresh');
    expect(fresh.host.readFile(file)).toEqual(original.value);
    expect(fresh.readRegisteredInputs()[0]!.currentnessAuthority.mode)
      .toBe(SemanticRuntimeProjectInputCurrentnessMode.PullValidated);
    expect(unrelated.tryRebaseCurrent(disk)).toBe(true);
    expect(retained.tryRebaseCurrent(disk)).toBe(false);

    open = true;
    authority.advance([new SemanticRuntimeProjectInputChange(SemanticRuntimeProjectInputChangeKind.FileValue, file)]);
    expect(original.validateObservedValue().isCurrent).toBe(false);
    expect(fresh.readRegisteredInputs()[0]!.validateObservedValue().isCurrent).toBe(true);
  });

  test('does not poll while refusing a no-op PushObserved file event', () => {
    const rootDir = normalize('C:/workspace/app');
    const sourceFile = normalize(`${rootDir}/src/app.ts`);
    const host = new MutableProjectInputHost();
    host.write(sourceFile, 'export const value = 1;');
    const authority = new SemanticRuntimeProjectInputAuthority(
      host,
      pushObservedFileContentPolicy(sourceFile),
    );
    const first = authority.capture({ projectKey: 'app', rootDir });
    const retained = first.createReadScope('retained-computation');
    retained.host.readFile(sourceFile);

    authority.advance([new SemanticRuntimeProjectInputChange(
      SemanticRuntimeProjectInputChangeKind.FileValue,
      sourceFile,
    )]);
    const second = authority.capture({ projectKey: 'app', rootDir });
    host.resetFileReadCounts();

    expect(retained.tryRebaseCurrent(second)).toBe(false);
    expect(host.fileReadCount(sourceFile)).toBe(0);
    expect(retained.belongsTo(first)).toBe(true);
  });

  test('does not publish a read-scope rebase when host validation revokes the target generation', () => {
    const rootDir = normalize('C:/workspace/app');
    const sourceFile = normalize(`${rootDir}/src/app.ts`);
    const host = new MutableProjectInputHost();
    host.write(sourceFile, 'export const value = 1;');
    const authority = new SemanticRuntimeProjectInputAuthority(host);
    const first = authority.capture({ projectKey: 'app', rootDir });
    const retained = first.createReadScope('retained-computation');
    retained.host.readFile(sourceFile);

    authority.advance();
    const second = authority.capture({ projectKey: 'app', rootDir });
    const readFile = host.readFile.bind(host);
    let advanced = false;
    vi.spyOn(host, 'readFile').mockImplementation((fileName) => {
      const value = readFile(fileName);
      if (!advanced) {
        advanced = true;
        authority.advance();
      }
      return value;
    });

    expectGenerationCurrentnessChanged(
      () => retained.tryRebaseCurrent(second),
      ['project-input-generation:app'],
    );
    expect(advanced).toBe(true);
    expect(second.readRegisteredInputs()).toEqual([]);
    expect(retained.belongsTo(first)).toBe(true);
  });

  test('retains narrow product reads inside one synchronous owner scope', () => {
    const rootDir = normalize('C:/workspace/app');
    const sourceFile = normalize(`${rootDir}/src/app.ts`);
    const missingFile = normalize(`${rootDir}/src/missing.ts`);
    const host = new MutableProjectInputHost();
    host.write(sourceFile, 'export const value = 1;');
    const generation = new SemanticRuntimeProjectInputAuthority(host)
      .capture({ projectKey: 'app', rootDir });
    const ownerScope = generation.createReadScope('app-owner');
    const productScope = generation.createReadScope('narrow-product');

    generation.withReadScope(ownerScope, () => {
      generation.host.readFile(sourceFile);
      productScope.host.fileExists(missingFile);
    });
    generation.host.directoryExists(rootDir);

    expect(ownerScope.readRegisteredInputs().map((read) => read.kind)).toEqual([
      SemanticRuntimeProjectInputReadKind.FileContent,
      SemanticRuntimeProjectInputReadKind.FileExistence,
    ]);
    expect(productScope.readRegisteredInputs().map((read) => read.kind)).toEqual([
      SemanticRuntimeProjectInputReadKind.FileExistence,
    ]);
    expect(() => generation.withReadScope(ownerScope, () => Promise.resolve()))
      .toThrow(/cannot cross an asynchronous boundary/);
  });

  test('rebases a consumer host across an event-only generation after exact positive and negative reads', () => {
    const rootDir = normalize('C:/workspace/app');
    const sourceFile = normalize(`${rootDir}/src/app.ts`);
    const missingFile = normalize(`${rootDir}/src/missing.ts`);
    const host = new MutableProjectInputHost();
    host.write(sourceFile, 'export const value = 1;');
    const authority = new SemanticRuntimeProjectInputAuthority(host);
    const first = authority.capture({ projectKey: 'app', rootDir });
    const scope = first.createReadScope('reusable-consumer');
    const stableHost = scope.host;

    expect(stableHost.readFile(sourceFile)).toContain('1');
    expect(stableHost.fileExists(missingFile)).toBe(false);
    authority.advance();
    const second = authority.capture({ projectKey: 'app', rootDir });

    expect(scope.tryRebaseCurrent(second)).toBe(true);
    expect(scope.host).toBe(stableHost);
    expect(stableHost.readFile(sourceFile)).toContain('1');
    expect(stableHost.fileExists(missingFile)).toBe(false);
    expect(scope.belongsTo(second)).toBe(true);
    expect(scope.readRegisteredInputs().every((read) => read.validate().isCurrent)).toBe(true);

    host.write(sourceFile, 'export const value = 2;');
    host.write(missingFile, 'export const admitted = true;');
    expect(stableHost.readFile(sourceFile)).toContain('1');
    expect(stableHost.fileExists(missingFile)).toBe(false);
    expect(scope.tryRebaseCurrent(second)).toBe(false);
  });

  test('rebased read callbacks do not consult their obsolete captured-generation host', () => {
    const rootDir = normalize('C:/workspace/app');
    const sourceFile = normalize(`${rootDir}/src/app.ts`);
    const host = new MutableProjectInputHost();
    host.write(sourceFile, 'export const value = 1;');
    const authority = new SemanticRuntimeProjectInputAuthority(host);
    const first = authority.capture({ projectKey: 'app', rootDir });
    const scope = first.createReadScope('reusable-consumer');
    expect(scope.host.readFile(sourceFile)).toContain('1');
    const obsoleteHost = Reflect.get(scope.host, 'current') as unknown;
    if (obsoleteHost == null || typeof obsoleteHost !== 'object') {
      throw new Error('Expected the consumer host to retain its current captured-generation host.');
    }

    authority.advance();
    const second = authority.capture({ projectKey: 'app', rootDir });
    expect(scope.tryRebaseCurrent(second)).toBe(true);

    // A rebased read keeps its original value reader. Poisoning the obsolete host's private authority carrier is a
    // deterministic ownership canary: the reader may retain the long-lived authority, but must not close over this
    // captured-generation host and thereby chain every superseded generation in memory.
    const unrelatedHost = new MutableProjectInputHost();
    unrelatedHost.write(sourceFile, 'export const value = 2;');
    expect(Reflect.set(
      obsoleteHost,
      'authority',
      new SemanticRuntimeProjectInputAuthority(unrelatedHost),
    )).toBe(true);

    authority.advance();
    const third = authority.capture({ projectKey: 'app', rootDir });
    expect(scope.tryRebaseCurrent(third)).toBe(true);
    expect(scope.host.readFile(sourceFile)).toContain('1');
    expect(scope.belongsTo(third)).toBe(true);
  });

  test('shares target-generation input capture across consumer scopes in one proof', () => {
    const rootDir = normalize('C:/workspace/app');
    const sourceFile = normalize(`${rootDir}/src/app.ts`);
    const host = new MutableProjectInputHost();
    host.write(sourceFile, 'export const value = 1;');
    const authority = new SemanticRuntimeProjectInputAuthority(host);
    const first = authority.capture({ projectKey: 'app', rootDir });
    const scopes = [
      first.createReadScope('consumer-a'),
      first.createReadScope('consumer-b'),
      first.createReadScope('consumer-c'),
    ];
    for (const scope of scopes) {
      expect(scope.host.readFile(sourceFile)).toContain('1');
    }

    authority.advance();
    const second = authority.capture({ projectKey: 'app', rootDir });
    const validationScope = new ComputationReadValidationScope();
    const targetOwnerScope = second.createReadScope('target-owner');
    host.resetFileReadCounts();

    second.withReadScope(targetOwnerScope, () => {
      for (const scope of scopes) {
        expect(scope.tryRebaseCurrentInScope(second, validationScope)).toBe(true);
      }
    });
    expect(host.fileReadCount(sourceFile)).toBe(2);
    expect(scopes.every((scope) => scope.belongsTo(second))).toBe(true);
    const sharedRead = scopes[0]?.readRegisteredInputs()[0];
    expect(sharedRead).toBeDefined();
    expect(scopes.every((scope) => scope.readRegisteredInputs()[0] === sharedRead)).toBe(true);
    expect(targetOwnerScope.readRegisteredInputs()).toEqual([sharedRead]);
  });

  test('rebases exact directory and matched-file lists and rejects later membership changes', () => {
    const rootDir = normalize('C:/workspace/app');
    const sourceDir = normalize(`${rootDir}/src`);
    const host = new MutableProjectInputHost();
    host.write(`${sourceDir}/app.ts`, 'export class App {}');
    host.write(`${sourceDir}/other.ts`, 'export const other = true;');
    const authority = new SemanticRuntimeProjectInputAuthority(host);
    const first = authority.capture({ projectKey: 'app', rootDir });
    const scope = first.createReadScope('source-membership');

    expect(scope.host.readDirectory(sourceDir)).toEqual(['app.ts', 'other.ts']);
    expect(scope.host.matchFiles(rootDir)).toHaveLength(2);

    authority.advance();
    const second = authority.capture({ projectKey: 'app', rootDir });
    expect(scope.tryRebaseCurrent(second)).toBe(true);

    host.write(`${sourceDir}/later.ts`, 'export const later = true;');
    expect(scope.tryRebaseCurrent(second)).toBe(false);
  });

  test('refuses read-scope rebase when a prior positive or negative read changed', () => {
    const rootDir = normalize('C:/workspace/app');
    const sourceFile = normalize(`${rootDir}/src/app.ts`);
    const missingFile = normalize(`${rootDir}/src/missing.ts`);
    const host = new MutableProjectInputHost();
    host.write(sourceFile, 'export const value = 1;');
    const authority = new SemanticRuntimeProjectInputAuthority(host);
    const first = authority.capture({ projectKey: 'app', rootDir });
    const contentScope = first.createReadScope('content-consumer');
    const existenceScope = first.createReadScope('existence-consumer');
    contentScope.host.readFile(sourceFile);
    existenceScope.host.fileExists(missingFile);

    host.write(sourceFile, 'export const value = 2;');
    host.write(missingFile, 'export const admitted = true;');
    authority.advance();
    const second = authority.capture({ projectKey: 'app', rootDir });

    expect(contentScope.tryRebaseCurrent(second)).toBe(false);
    expect(existenceScope.tryRebaseCurrent(second)).toBe(false);
    expect(contentScope.belongsTo(first)).toBe(true);
    expect(existenceScope.belongsTo(first)).toBe(true);
    expectGenerationCurrentnessChanged(
      () => contentScope.host.readFile(sourceFile),
      ['project-input-generation:app'],
    );
  });

  test('refuses read-scope rebase across input authorities and while the scope is active', () => {
    const rootDir = normalize('C:/workspace/app');
    const firstAuthority = new SemanticRuntimeProjectInputAuthority(new MutableProjectInputHost());
    const secondAuthority = new SemanticRuntimeProjectInputAuthority(new MutableProjectInputHost());
    const first = firstAuthority.capture({ projectKey: 'app', rootDir });
    const unrelated = secondAuthority.capture({ projectKey: 'app', rootDir });
    const scope = first.createReadScope('owned-consumer');

    expect(() => scope.tryRebaseCurrent(unrelated)).toThrow(/unrelated generation/);
    expect(() => first.withReadScope(scope, () => {
      firstAuthority.advance();
      const next = firstAuthority.capture({ projectKey: 'app', rootDir });
      scope.tryRebaseCurrent(next);
    })).toThrow(/cannot rebase while it is active/);
  });

  test('invalidates retained runtime summaries by every captured project revision', async () => {
    const packageRoot = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
    const fixtureRoot = path.join(packageRoot, 'fixtures/pressure/aliased-bindable-surfaces');
    const mainFile = path.join(fixtureRoot, 'src/main.ts');
    const overlay = new MutableProjectInputHost();
    overlay.write(mainFile, readFileSync(mainFile, 'utf8'));
    const authority = new SemanticRuntimeProjectInputAuthority(
      new NodeSemanticRuntimeProjectInputHost({
        readFile: (fileName) => overlay.readFile(fileName),
        fileExists: (fileName) => overlay.readFile(fileName) == null ? undefined : true,
      }),
    );
    const runtime = await createSemanticRuntime({
      workspaceRoot: fixtureRoot,
      storeKey: 'test:project-input-summary-revision',
      projectInputAuthority: authority,
      projects: [{
        rootDir: '.',
        projectKey: 'app',
        sourceFiles: [{ path: 'src/main.ts' }],
      }],
    });

    const first = runtime.summary({ inquiryProfile: 'mcp-orientation' });
    expect(first.value.defaultAppProjectKey).toBe('app');

    overlay.write(mainFile, 'export const noBootstrap = true;');
    authority.advance();
    const second = runtime.summary({ inquiryProfile: 'mcp-orientation' });
    expect(second.value.defaultAppProjectKey).toBeNull();
    expect(second.value.appCandidates).toHaveLength(0);
    expect(first.value.appCandidates).toHaveLength(1);

    const third = runtime.summary({ inquiryProfile: 'mcp-orientation' });
    expect(third.value).toEqual(second.value);
    const claims = runtime.analysisCacheOverview({ includeQueryClaimRows: true }).value.runtimeQueryClaimProfiles
      .find((profile) => profile.inquiryProfile === 'mcp-orientation')?.queryClaims;
    expect(claims?.retainedAnswerHits).toBeGreaterThanOrEqual(1);
  });
});

function normalize(fileName: string): string {
  return path.resolve(fileName).replace(/\\/g, '/').toLowerCase();
}

function expectGenerationCurrentnessChanged(
  operation: () => unknown,
  invalidGenerationKeys: readonly string[],
): void {
  let failure: unknown;
  try {
    operation();
  } catch (error) {
    failure = error;
  }

  expect(failure).toBeInstanceOf(GenerationCurrentnessChangedError);
  expect(failure).toBeInstanceOf(SemanticRuntimeAnalysisCurrentnessError);
  expect(failure).toMatchObject({
    code: SEMANTIC_RUNTIME_ANALYSIS_CURRENTNESS_ERROR_CODE,
    reason: 'generation-changed',
    answerLeaseKind: null,
    invalidKeys: invalidGenerationKeys,
    invalidGenerationKeys,
    changedReadKeys: [],
    changedFacets: [],
  });
}

function pushObservedFileContentPolicy(
  ...fileNames: readonly string[]
): SemanticRuntimeProjectInputCurrentnessPolicy {
  const exactFiles = new Set(fileNames);
  return {
    authorityForRead: (descriptor) =>
      descriptor.kind === SemanticRuntimeProjectInputReadKind.FileContent
      && exactFiles.has(descriptor.fileName)
        ? { mode: SemanticRuntimeProjectInputCurrentnessMode.PushObserved }
        : null,
  };
}
