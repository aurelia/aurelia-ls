import { mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { describe, expect, test, vi } from 'vitest';

import {
  type ExistingProjectInputProbe,
  NodeSemanticRuntimeProjectInputHost,
  SemanticRuntimeProjectInputAuthority,
  type SemanticRuntimeProjectInputHost,
  SemanticRuntimeProjectInputReadKind,
} from '../src/kernel/project-input.js';

const project = { projectKey: 'app', rootDir: path.resolve('inputs', 'existing') };
const file = path.join(project.rootDir, 'leaf.ts');
const missing = path.join(project.rootDir, 'missing.ts');

function fixture() {
  const values = { text: 'one', missing: false, target: 'original.ts' };
  const host: SemanticRuntimeProjectInputHost = {
    readFile: name => name.endsWith('leaf.ts') ? values.text : undefined,
    fileExists: name => name.endsWith('leaf.ts') || values.missing,
    directoryExists: () => true,
    readDirectory: () => ['leaf.ts'],
    realpath: () => values.target,
    matchFiles: () => [file],
  };
  const policy = vi.fn(() => undefined);
  const authority = new SemanticRuntimeProjectInputAuthority(host, { authorityForRead: policy });
  const generation = authority.capture(project);
  return { values, host, policy, authority, generation };
}

function observeAll(host: SemanticRuntimeProjectInputHost) {
  return [
    host.readFile(file),
    host.fileExists(missing),
    host.readDirectory(project.rootDir),
    host.directoryExists(project.rootDir),
    host.realpath(file),
    host.matchFiles(project.rootDir, ['.ts'], [], ['*'], 1),
  ];
}

describe('Existing project-input handoff', () => {
  test('nominal lookup neither admits a new owner nor pulls, replaces or revives an existing one', () => {
    const { authority, generation, host } = fixture();
    generation.host.readFile(file);
    const read = vi.spyOn(host, 'readFile');
    const peer = SemanticRuntimeProjectInputAuthority.forManagedSession(authority).authority;
    expect(peer.admittedProject(project)).toBeNull();
    expect(authority.admittedProject({ ...project, projectKey: 'other' })).toBeNull();
    expect(authority.admittedProject({ ...project, rootDir: file })).toBeNull();
    expect(authority.admittedProject(project)).toBe(generation);
    authority.advance();
    expect(authority.admittedProject(project)).toBeNull();
    const callback = vi.fn();
    expect(generation.tryReadExisting(callback)).toBeNull();
    expect(callback).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    expect(authority.capture(project)).not.toBe(generation);
  });

  test('all borrowed facts (including negatives) must arrive at the proof with their own witnesses', () => {
    const { authority, generation, policy } = fixture();
    const expected = observeAll(generation.host);
    generation.host.readFile(missing); // Not consumed by this answer.
    const scope = generation.createReadScope('selection');
    const result = generation.tryReadExisting(probe => {
      const actual = generation.withReadScope(scope, () => observeAll(generation.host));
      probe.requireCoveredBy(scope.readRegisteredInputs());
      return actual;
    });
    expect(result).toEqual({ value: expected });
    const reads = scope.readRegisteredInputs();
    expect(reads).toHaveLength(6);
    for (const omitted of reads) {
      expect(generation.tryReadExisting(probe => {
        observeAll(scope.host);
        probe.requireCoveredBy(reads.filter(read => read !== omitted));
      })).toBeNull();
    }
    expect(policy).toHaveBeenCalledTimes(7);

    const other = authority.capture({ ...project, projectKey: 'peer' });
    observeAll(other.host);
    expect(generation.tryReadExisting(probe => {
      observeAll(generation.host);
      probe.requireCoveredBy(other.readRegisteredInputs());
    })).toBeNull();
    const known = reads[0]!;
    expect(generation.tryReadExisting(probe => {
      generation.observeScopedRead(known); // cached checker hit, no host call
      probe.requireCoveredBy([]);
    })).toBeNull();
    expect(generation.tryReadExisting(probe => {
      generation.observeScopedRead(other.readRegisteredInputs()[0]!);
      probe.requireCoveredBy(other.readRegisteredInputs());
    })).toBeNull();
  });

  test('unseen descriptors decline before policy, host, rebase or enrollment, even if a materializer catches', () => {
    const { authority, generation, host, policy } = fixture();
    observeAll(generation.host);
    const before = generation.readRegisteredInputs();
    const detached = authority.captureExactFileContentRead(missing);
    const operation = generation.createReadScope('side', 'operation');
    operation.host.readFile(missing);
    const retained = generation.createReadScope('retained');
    const read = vi.spyOn(host, 'readFile');
    policy.mockClear();
    const demands = [
      () => generation.host.readFile(missing),
      () => generation.host.readFile(path.join(project.rootDir, 'Leaf.ts')),
      () => generation.host.matchFiles(project.rootDir, ['.ts'], [], ['*'], 2),
      () => generation.host.matchFiles(project.rootDir, ['.ts'], ['ignored'], ['*'], 1),
      () => generation.host.fileExists(file),
      () => operation.host.readFile(missing),
      () => generation.tryRebaseRead(detached),
      () => retained.tryRebaseCurrent(generation),
    ];
    for (const demand of demands) {
      expect(generation.tryReadExisting(probe => {
        expect(demand).toThrow();
        probe.requireCoveredBy([...before, detached, ...operation.readRegisteredInputs()]);
      })).toBeNull();
    }
    expect(read).not.toHaveBeenCalled();
    expect(policy).not.toHaveBeenCalled();
    expect(generation.readRegisteredInputs()).toEqual(before);
    expect(generation.hasCapturedRead(detached.readKey)).toBe(false);
    expect(generation.host.readFile(missing)).toBeUndefined();
    expect(read).toHaveBeenCalledOnce();
  });

  test('a nominal hit does not authorize stale links or an absence that became positive', () => {
    const { authority, generation, values } = fixture();
    observeAll(generation.host);
    values.target = 'replaced.ts';
    values.missing = true;
    const receipt = generation.readRegisteredInputs();
    const result = generation.tryReadExisting(probe => {
      observeAll(generation.host);
      probe.requireCoveredBy(receipt);
      return receipt.filter(read => !read.validateObservedValue().isCurrent).map(read => read.kind);
    });
    expect(result).toEqual({ value: [
      SemanticRuntimeProjectInputReadKind.FileExistence,
      SemanticRuntimeProjectInputReadKind.Realpath,
    ] });
    expect(authority.capture(project)).not.toBe(generation);
  });

  test('after handoff a real live pull still catches same-length, same-mtime replacement', () => {
    const rootDir = mkdtempSync(path.join(tmpdir(), 'input-transfer-'));
    const name = path.join(rootDir, 'sample.ts');
    try {
      const write = (value: string) => {
        writeFileSync(name, value);
        utimesSync(name, 1700000000, 1700000000);
        return statSync(name).mtimeMs;
      };
      const pulls = vi.fn();
      const authority = new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(null, pulls));
      const generation = authority.capture({ projectKey: 'sample', rootDir });
      const time = write('before');
      expect(generation.host.readFile(name)).toBe('before');
      expect(write('after!')).toBe(time);
      const receipt = generation.readRegisteredInputs();
      const checked = generation.tryReadExisting(probe => {
        generation.host.readFile(name);
        probe.requireCoveredBy(receipt);
        expect(pulls).toHaveBeenCalledOnce();
        return receipt[0]!.validateObservedValue().isCurrent;
      });
      expect(checked).toEqual({ value: false });
      expect(pulls).toHaveBeenCalledTimes(2);
      expect(authority.capture({ projectKey: 'sample', rootDir }).host.readFile(name)).toBe('after!');
    } finally {
      rmSync(rootDir, { recursive: true, force: true });
    }
  });

  test('ordinary reentry takes priority; nested attempts cannot certify the outer one', () => {
    const { authority, generation } = fixture();
    generation.host.readFile(file);
    const before = generation.readRegisteredInputs();
    const enclosing = generation.createReadScope('enclosing');
    generation.withReadScope(enclosing, () => {
      expect(generation.tryReadExisting(() => generation.host.readFile(file))).toBeNull();
    });
    expect(enclosing.readRegisteredInputs()).toHaveLength(0);
    const completed = vi.fn();
    const observed = generation.observedHost(() => {
      const ordinary = authority.capture(project);
      expect(ordinary).toBe(generation);
      expect(ordinary.host.readFile(missing)).toBeUndefined();
      completed();
    });
    expect(generation.tryReadExisting(probe => {
      observed.readFile(file);
      probe.requireCoveredBy(before);
    })).toBeNull();
    // An inner read aborted by the outer probe would also yield null.
    expect(completed).toHaveBeenCalledOnce();
    const nested = vi.fn();
    expect(generation.tryReadExisting(probe => {
      expect(generation.tryReadExisting(nested)).toBeNull();
      probe.requireCoveredBy(before);
    })).toBeNull();
    expect(nested).not.toHaveBeenCalled();
    expect(generation.tryReadExisting(probe => {
      generation.host.readFile(file);
      authority.advance();
      probe.requireCoveredBy(before);
    })).toBeNull();
  });

  test('handoff ends the barrier before validation callbacks and cannot be replayed or abandoned as success', () => {
    const { authority, generation, host } = fixture();
    generation.host.readFile(file);
    const before = generation.readRegisteredInputs();
    let escaped!: ExistingProjectInputProbe;
    expect(generation.tryReadExisting(probe => { escaped = probe; })).toBeNull();
    expect(() => escaped.requireCoveredBy(before)).toThrow();
    expect(() => generation.tryReadExisting(() => Promise.resolve())).toThrow(/asynchronous/);
    const readFile = host.readFile;
    vi.spyOn(host, 'readFile').mockImplementationOnce(name => {
      // Re-enter the existing generation directly. A fresh capture would
      // remove even a mistakenly lingering barrier and hide the bug.
      expect(generation.host.fileExists(missing)).toBe(false);
      return readFile(name);
    });
    const actual = generation.tryReadExisting(probe => {
      generation.host.readFile(file);
      probe.requireCoveredBy(before);
      expect(() => probe.requireCoveredBy(before)).toThrow();
      expect(before[0]!.validateObservedValue().isCurrent).toBe(true);
      expect(authority.capture(project).host.readFile(missing)).toBeUndefined();
      return null;
    });
    expect(actual).toEqual({ value: null });
    const fault = new Error('ordinary failure');
    expect(() => generation.tryReadExisting(() => { throw fault; })).toThrow(fault);
    expect(() => generation.tryReadExisting(probe => {
      probe.requireCoveredBy([]);
      throw fault;
    })).toThrow(fault);
  });
});
