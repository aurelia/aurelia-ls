import { mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { describe, expect, test, vi } from 'vitest';

import { SemanticSourceWorldInputReceipt } from '../src/boot/source-world.js';
import { ComputationCommitState, ComputationLifecycleRegistry, ComputationReadValidationScope } from '../src/kernel/computation-lifecycle.js';
import { KernelStore } from '../src/kernel/store.js';
import {
  type ExistingProjectInputProbe,
  NodeSemanticRuntimeProjectInputHost,
  SemanticRuntimeProjectInputAuthority,
  SemanticRuntimeProjectInputChange,
  SemanticRuntimeProjectInputChangeKind,
  SemanticRuntimeProjectInputCurrentnessMode as Mode,
  SemanticRuntimeProjectInputRead,
  type SemanticRuntimeProjectInputReadCurrentness,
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

function changed(fileName: string) {
  return new SemanticRuntimeProjectInputChange(SemanticRuntimeProjectInputChangeKind.FileValue, fileName);
}

describe('Ordered answer validation', () => {
  test('sealed computations sample siblings but compare each exact input and keep the last witness veto', () => {
    const { host } = fixture();
    const present = new Set<string>();
    let checkpoint: () => void = () => {};
    const groups: number[] = [];
    const scalar = vi.fn((name: string) => present.has(name));
    const authority = new SemanticRuntimeProjectInputAuthority({
      ...host, fileExists: scalar,
      createValidationView: () => ({
        ...host, fileExists: scalar,
        sampleSiblingExistence(_directory, files, check) {
          groups.push(files.length);
          files.forEach((_, i) => { expect(check(i)).toBe(true); });
          checkpoint();
          return files.map(name => present.has(name));
        },
      }),
    });
    const generation = authority.capture(project);
    generation.host.readFile(file);
    for (let i = 0; i < 30; i++) generation.host.fileExists(path.join(project.rootDir, 'candidate-' + i + '.ts'));
    const reads = generation.readRegisteredInputs();
    const lifecycle = new ComputationLifecycleRegistry(new KernelStore('input-sequence'));
    const start = () => {
      const run = lifecycle.begin({ kind: 'test', reconciliationKey: 'example', summary: 'sample' });
      for (const read of reads) run.observe(read);
      return run;
    };
    scalar.mockClear();
    const scope = new ComputationReadValidationScope();
    expect(scope.validate(reads[15]!).isCurrent).toBe(true);
    expect(scope.validateAll(reads).every(v => v.isCurrent)).toBe(true);
    expect(groups).toEqual([14, 15]); // a previously validated leaf breaks the run
    expect(scalar).toHaveBeenCalledOnce();
    groups.length = 0;
    const interrupted = new ComputationReadValidationScope();
    const late = reads[17]!;
    checkpoint = () => {
      expect(() => interrupted.validateAll(reads)).toThrow(/cycle/);
      // Reentrant validation must not seed the scope with a different
      // sibling's old answer just before the host observes its replacement.
      expect(() => interrupted.validate(late)).toThrow(/cycle/);
      throw new Error('cancelled');
    };
    expect(() => interrupted.validateAll(reads)).toThrow('cancelled');
    checkpoint = () => {};
    expect(interrupted.validateAll(reads).every(v => v.isCurrent)).toBe(true);
    expect(start().commit().state).toBe(ComputationCommitState.Committed);
    expect(groups).toEqual([30, 30, 30]);
    if (!('fileName' in late.descriptor)) throw new Error('Expected file lookup.');
    const name = late.descriptor.fileName;
    checkpoint = () => { present.add(name); };
    const stale = start().commit();
    expect(stale.state).toBe(ComputationCommitState.RejectedInputsChanged);
    expect(stale.transition.invalidReads.map(read => read.readKey)).toEqual([late.readKey]);
    present.clear();
    checkpoint = () => { authority.advance(); };
    const revoked = start().commit();
    expect(revoked.state).toBe(ComputationCommitState.RejectedInputsChanged);
    expect(revoked.transition.invalidReads).toHaveLength(30);
  });

  test('directory runs recheck every nested locator without borrowing a file sample or an earlier proof', () => {
    const { host, policy } = fixture();
    const names = Array.from({ length: 130 }, (_, i) =>
      path.join(project.rootDir, 'child-' + Math.floor(i / 2), i % 2 ? 'nested' : ''));
    const absent = new Set<string>();
    const scalar = vi.fn((name: string) => !absent.has(path.normalize(name)));
    const files = vi.fn(() => null);
    const groups: string[][] = [];
    let decline = false;
    let atLastCheck: (() => void) | undefined;
    const view = (): SemanticRuntimeProjectInputHost => ({
      ...host, directoryExists: scalar, sampleSiblingExistence: files,
      sampleDirectoryExistence(directories, check) {
        if (decline) return null;
        groups.push([...directories]);
        directories.forEach((_, i) => { expect(check(i)).toBe(true); });
        atLastCheck?.();
        return directories.map(name => !absent.has(path.normalize(name)));
      },
    });
    const authority = new SemanticRuntimeProjectInputAuthority(
      { ...host, createValidationView: view }, { authorityForRead: policy },
    );
    const generation = authority.capture(project);
    generation.host.readDirectory(project.rootDir);
    for (const name of names) {
      generation.host.directoryExists(name);
      generation.host.fileExists(path.join(project.rootDir, path.relative(project.rootDir, name).replaceAll(path.sep, '-')));
    }
    const receipt = new SemanticSourceWorldInputReceipt(authority, generation.readRegisteredInputs());
    const directories = receipt.reads.filter(read => read.kind === SemanticRuntimeProjectInputReadKind.DirectoryExistence);
    const paths = directories.map(read => ('directoryName' in read.descriptor ? read.descriptor.directoryName : ''));
    policy.mockClear();
    expect(receipt.validate().isCurrent).toBe(true);
    expect(policy).toHaveBeenCalledTimes(receipt.reads.length);
    expect(groups).toEqual([paths.slice(0, 128)]);
    expect(scalar).toHaveBeenCalledTimes(2);
    expect(files).not.toHaveBeenCalled(); // discovery has already pulled actual directory listings
    atLastCheck = () => { absent.add(path.normalize(paths[4]!)); };
    absent.add(path.normalize(paths[128]!));
    const stale = {
      isCurrent: false, changedReadKeys: [directories[4]!.readKey, directories[128]!.readKey].sort(),
      changedFacets: ['directory-existence'],
    };
    expect(receipt.validate()).toEqual(stale);
    decline = true;
    scalar.mockClear();
    expect(receipt.validate()).toEqual(stale);
    expect(scalar).toHaveBeenCalledTimes(names.length);
    decline = false;
    absent.clear();
    atLastCheck = () => { authority.advance(); };
    expect(receipt.validate().changedReadKeys).toEqual(receipt.reads.map(read => read.readKey).sort());
    atLastCheck = undefined;
    expect(receipt.validate().isCurrent).toBe(true);
  });

  test('validates each sibling and reports exact changes in order, even when the host declines a run', () => {
    const root = path.join(project.rootDir, 'alternatives');
    const names = Array.from({ length: 265 }, (_, i) =>
      path.join(root, 'candidate-' + String(i).padStart(3, '0') + '.ts').replaceAll('\\', '/'));
    const present = new Set<string>();
    const { host, policy } = fixture();
    const scalar = vi.fn((name: string) => present.has(name));
    const groups: number[] = [];
    let decline = false;
    const view = (): SemanticRuntimeProjectInputHost => ({
      ...host,
      fileExists: scalar,
      sampleSiblingExistence(_directory, files, check) {
        groups.push(files.length);
        if (decline) return null;
        return files.map((name, i) => {
          expect(check(i)).toBe(true);
          return present.has(name);
        });
      },
    });
    const authority = new SemanticRuntimeProjectInputAuthority(
      { ...host, fileExists: scalar, createValidationView: view }, { authorityForRead: policy },
    );
    const generation = authority.capture(project);
    generation.host.readFile(file); // the ordinary first pull establishes this proof's view
    for (const name of names) generation.host.fileExists(name);
    const receipt = generation.readRegisteredInputs();
    const verify = (count: number) => {
      scalar.mockClear();
      policy.mockClear();
      groups.length = 0;
      const failures: string[] = [];
      SemanticRuntimeProjectInputRead.validateOrdered(receipt, (read, facets) => {
        expect(facets).toEqual([SemanticRuntimeProjectInputReadKind.FileExistence]);
        failures.push(read.readKey);
      });
      expect(policy).toHaveBeenCalledTimes(receipt.length);
      expect(groups).toEqual([128, 128]); // leave the last nine probes scalar
      expect(scalar).toHaveBeenCalledTimes(count);
      expect(failures).toEqual(receipt.filter(read =>
        'fileName' in read.descriptor && present.has(read.descriptor.fileName)).map(read => read.readKey));
    };
    verify(9);
    for (const i of [1, 150, 264]) present.add(names[i]!);
    verify(9);
    decline = true;
    verify(names.length);
    present.clear();
    verify(names.length);
  });
});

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

  test('only an active loan can displace an equivalent, superseded pull from its own project', () => {
    const { authority, generation, host } = fixture();
    const side = generation.createReadScope('one-call', 'operation');
    side.host.readFile(file);
    generation.host.readFile(file);
    const original = generation.readRegisteredInputs()[0]!;
    const operation = authority.captureExactFileContentRead(file);
    const peer = authority.capture({ ...project, projectKey: 'peer' });
    const otherOwner = new SemanticRuntimeProjectInputAuthority(host);
    const foreign = otherOwner.capture(project);
    const differentRoot = authority.capture({ ...project, rootDir: path.dirname(project.rootDir) });
    for (const owner of [peer, foreign, differentRoot]) owner.host.readFile(file);
    const template = path.join(project.rootDir, 'leaf.html');
    authority.advance([changed(template)]);
    otherOwner.advance([changed(template)]);
    const current = authority.capture(project);
    current.host.readFile(file);
    const receipt = current.readRegisteredInputs();
    const loan = receipt[0]!;
    expect(loan.canReplaceSupersededObservation(original)).toBe(false);
    expect(current.tryReadExisting(probe => {
      expect(loan.canReplaceSupersededObservation(original)).toBe(false);
      current.host.readFile(file);
      expect(loan.canReplaceSupersededObservation(original)).toBe(true);
      // Same bytes, same key, but not a committed observation of this owner.
      for (const read of [operation, ...[side, peer, foreign, differentRoot].flatMap(o => o.readRegisteredInputs())]) {
        expect(read.readKey).toBe(loan.readKey);
        expect(read.observedRevision).toBe(loan.observedRevision);
        expect(loan.canReplaceSupersededObservation(read)).toBe(false);
      }
      probe.requireCoveredBy(receipt);
      return loan.canReplaceSupersededObservation(original);
    })).toEqual({ value: false });
  });

  test('a file-value event forbids replacement of content, not an unchanged existence observation', () => {
    const { authority, generation } = fixture();
    generation.host.readFile(file);
    generation.host.fileExists(file);
    generation.host.fileExists(path.join(project.rootDir, 'Missing.ts'));
    const [content, exists, alias] = generation.readRegisteredInputs();
    authority.advance([changed(file)]);
    const current = authority.capture(project);
    current.host.readFile(file);
    current.host.fileExists(file);
    current.host.fileExists(missing);
    const reads = current.readRegisteredInputs();
    expect(current.tryReadExisting(probe => {
      for (const read of reads) current.observeScopedRead(read);
      expect(reads[0]!.canReplaceSupersededObservation(content!)).toBe(false);
      expect(reads[1]!.canReplaceSupersededObservation(exists!)).toBe(true);
      expect(reads[2]!.canReplaceSupersededObservation(alias!)).toBe(false);
      probe.requireCoveredBy(reads);
    })).not.toBeNull();
  });

  test('only a live, same-owner existence grant survives a checker rebase across an unrelated event', () => {
    for (const change of ['template', 'source', 'replace', 'withdraw', 'negative', 'broad']) {
      const { host } = fixture();
      const first = SemanticRuntimeProjectInputAuthority.fileExistenceGrant();
      let owner = first;
      const authority = new SemanticRuntimeProjectInputAuthority(host, { authorityForRead: () => owner.currentness });
      const old = authority.capture(project);
      const name = change === 'negative' ? missing : file;
      old.host.fileExists(name);
      const prior = old.readRegisteredInputs()[0]!;
      authority.advance(change === 'broad' ? null : [
        changed(change === 'source' ? file : path.join(project.rootDir, 'leaf.html')),
      ]);
      if (change === 'replace') owner = SemanticRuntimeProjectInputAuthority.fileExistenceGrant();
      const current = authority.capture(project);
      current.host.fileExists(name);
      const reads = current.readRegisteredInputs();
      expect(current.tryReadExisting(probe => {
        current.host.fileExists(name);
        if (change === 'withdraw') first.revoke();
        expect(reads[0]!.canReplaceSupersededObservation(prior), change).toBe(change === 'template');
        probe.requireCoveredBy(reads);
      })).not.toBeNull();
      // Even if a caller holds onto an expired grant, a fresh proof must
      // consult the actual host, not the historical observation.
      owner.revoke();
      vi.spyOn(host, 'fileExists').mockReturnValue(change === 'negative');
      expect(reads[0]!.validateObservedValue().isCurrent).toBe(false);
    }
  });

  test('an active loan cannot replace changed bytes or carry policy evidence between generations', () => {
    const pull = { mode: Mode.PullValidated } as const;
    const push = { mode: Mode.PushObserved } as const;
    const snapshot = { mode: Mode.SessionSnapshot, snapshotIdentity: 'fixed' } as const;
    for (const [before, after] of [
      [pull, pull], [pull, push], [push, pull], [push, push], [snapshot, snapshot],
    ] as const) {
      const { values, host } = fixture();
      let policy: SemanticRuntimeProjectInputReadCurrentness = before;
      const authority = new SemanticRuntimeProjectInputAuthority(host, { authorityForRead: () => policy });
      const old = authority.capture(project);
      old.host.readFile(file);
      const oldRead = old.readRegisteredInputs()[0]!;
      authority.advance([changed(path.join(project.rootDir, 'other.html'))]);
      policy = after;
      if (before === pull && after === pull) values.text = 'two';
      const current = authority.capture(project);
      expect(current.tryReadExisting(probe => {
        current.host.readFile(file);
        const reads = current.readRegisteredInputs();
        probe.requireCoveredBy(reads);
      })).toBeNull(); // a new observation is never a loan
      current.host.readFile(file);
      expect(current.tryReadExisting(probe => {
        current.host.readFile(file);
        const reads = current.readRegisteredInputs();
        expect(reads[0]!.canReplaceSupersededObservation(oldRead)).toBe(false);
        probe.requireCoveredBy(reads);
      })).not.toBeNull();
    }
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

test('a failed answer only prioritizes a fresh pull and cannot certify a match', () => {
  const { authority, generation, host, values } = fixture();
  const first = authority.fileContentReadKey(file);
  const text = vi.spyOn(host, 'readFile');
  const lookup = vi.spyOn(host, 'fileExists');
  expect(generation.host.readFile(file)).toBe('one');
  expect(generation.host.fileExists(missing)).toBe(false);
  text.mockClear();
  lookup.mockClear();
  // A hint cannot revoke an unchanged generation. A fresh match also cannot
  // skip a different negative lookup that became positive between sweeps.
  expect(authority.capture(project, undefined, [first])).toBe(generation);
  expect(text).toHaveBeenCalled();
  expect(lookup).toHaveBeenCalledOnce();
  values.missing = true;
  const next = authority.capture(project, undefined, [first]);
  expect(next).not.toBe(generation);
  expect(next.host.readFile(file)).toBe('one');
  expect(next.host.fileExists(missing)).toBe(true);
  text.mockClear();
  lookup.mockClear();
  // An actual contradiction from this generation's own host is sufficient
  // to refuse reuse. There is no reason to complete the rejecting sweep.
  values.text = 'two';
  const fresh = authority.capture(project, undefined, [first]);
  expect(fresh).not.toBe(next);
  expect(text).toHaveBeenCalledOnce();
  expect(lookup).not.toHaveBeenCalled();
  expect(fresh.host.readFile(file)).toBe('two');
});
