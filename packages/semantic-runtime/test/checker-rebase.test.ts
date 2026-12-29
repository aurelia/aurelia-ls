import path from 'node:path';
import { expect, test } from 'vitest';
import {
  acquireWithRebaseProof,
  SemanticRuntimeProjectInputAuthority,
  SemanticRuntimeProjectInputChange,
  SemanticRuntimeProjectInputChangeKind,
  SemanticRuntimeProjectInputRead,
  type SemanticRuntimeProjectInputHost,
} from '../src/kernel/project-input.js';
import { ComputationReadValidationScope } from '../src/kernel/computation-lifecycle.js';

function setup() {
  const rootDir = path.resolve('checker-rebase-test');
  const positive = path.join(rootDir, 'project.d.ts');
  const negative = path.join(rootDir, 'preferred.ts');
  const state = { text: 'first', exists: false, target: positive, reads: 0, onRead: () => {} };
  const host: SemanticRuntimeProjectInputHost = {
    readFile() { state.reads++; state.onRead(); return state.text; },
    fileExists() { state.reads++; state.onRead(); return state.exists; },
    realpath() { state.reads++; return state.target; },
    matchFiles: () => [], readDirectory: () => [], directoryExists: () => true,
  };
  const authority = new SemanticRuntimeProjectInputAuthority(host);
  const capture = () => authority.capture({ projectKey: 'market', rootDir });
  const retained = capture().createReadScope('type-system-project');
  retained.host.readFile(positive);
  retained.host.fileExists(negative);
  retained.host.realpath(positive);
  authority.advance();
  const next = capture();
  const proof = new ComputationReadValidationScope();
  const bind = () => retained.tryRebaseCurrentInScope(next, proof);
  const confirm = () => proof.validateAll(retained.readRegisteredInputs()).every(x => x.isCurrent);
  state.reads = 0;
  return { state, authority, retained, next, proof, bind, confirm, positive };
}

test('one rebase observation in a private acquisition, then fresh publication and final delivery', () => {
  const { state, retained, next, proof, bind, confirm } = setup();
  acquireWithRebaseProof(next, proof, () => {
    expect(bind()).toBe(true);
    expect(confirm()).toBe(true);
    expect(state.reads).toBe(3);
  });
  const reads = retained.readRegisteredInputs();
  state.text = 'other';
  state.exists = true;
  state.target += '.next';
  expect(new ComputationReadValidationScope().validateAll(reads).map(x => x.isCurrent)).toEqual([false, false, false]);
  let misses = 0;
  SemanticRuntimeProjectInputRead.validateOrdered(reads, () => { misses++; });
  expect(misses).toBe(3);
  expect(state.reads).toBe(9);
});

test('public rebase still confirms independently, and late proof mismatch is not skipped', () => {
  const { state, bind, confirm } = setup();
  expect(bind()).toBe(true);
  state.exists = true;
  expect(confirm()).toBe(false);
  expect(state.reads).toBe(6);
});

test('aborted acquisition leaves no delayed approval in the calling proof', () => {
  const { state, next, proof, bind, confirm } = setup();
  expect(() => acquireWithRebaseProof(next, proof, () => {
    expect(bind()).toBe(true);
    throw new Error('abandoned');
  })).toThrow('abandoned');
  state.text = 'other';
  expect(confirm()).toBe(false);
});

test('existing captured values cannot substitute for a fresh observation', () => {
  const { state, next, proof, bind, positive } = setup();
  next.host.readFile(positive);
  state.text = 'other';
  expect(acquireWithRebaseProof(next, proof, bind)).toBe(false);
});

test('affected event after the actual samples still vetoes confirmation', () => {
  const { next, proof, authority, positive, bind, confirm } = setup();
  acquireWithRebaseProof(next, proof, () => {
    expect(bind()).toBe(true);
    authority.advance([new SemanticRuntimeProjectInputChange(
      SemanticRuntimeProjectInputChangeKind.FileValue, positive,
    )]);
    expect(confirm()).toBe(false);
  });
});

test('a late failed rebase does not reassign the checker scope or approve a later ordinary check', () => {
  const { state, next, proof, retained, bind } = setup();
  state.target += '.next';
  expect(acquireWithRebaseProof(next, proof, bind)).toBe(false);
  expect(retained.belongsTo(next)).toBe(false);
  state.text = 'wrong';
  expect(next.validate().isCurrent).toBe(false);
});

test('revocation during a pull cannot transfer a revoked checker generation', () => {
  const { state, next, proof, retained, authority, bind } = setup();
  state.onRead = () => { authority.advance(); };
  expect(() => acquireWithRebaseProof(next, proof, bind)).toThrow();
  expect(retained.belongsTo(next)).toBe(false);
});

test('a later host call cannot spend an earlier sample from an unfinished batch', () => {
  const project = { rootDir: path.resolve('checker-rebase-test'), projectKey: 'market' };
  const proof = new ComputationReadValidationScope();
  let first = 'before';
  let observed: boolean | undefined;
  let check = () => {};
  const authority = new SemanticRuntimeProjectInputAuthority({
    readFile(file) {
      if (file.endsWith('a.ts')) return first;
      check();
      return 'stable';
    },
    fileExists: () => true, realpath: file => file,
    matchFiles: () => [], readDirectory: () => [], directoryExists: () => true,
  });
  const retained = authority.capture(project).createReadScope('type-system-project');
  for (const name of ['a.ts', 'b.ts']) retained.host.readFile(path.join(project.rootDir, name));
  authority.advance();
  const next = authority.capture(project);
  check = () => {
    first = 'changed while sampling';
    observed = proof.validate(next.readRegisteredInputs()[0]!).isCurrent;
  };
  acquireWithRebaseProof(next, proof, () => {
    retained.tryRebaseCurrentInScope(next, proof);
    expect(observed).toBe(false);
    expect(proof.validate(next.readRegisteredInputs()[0]!).isCurrent).toBe(false);
  });
});

test('nested acquisitions cannot spend another caller’s observations', () => {
  const { state, next, proof, bind, confirm } = setup();
  acquireWithRebaseProof(next, proof, () => {
    expect(bind()).toBe(true);
    state.text = 'changed between callers';
    expect(acquireWithRebaseProof(next, proof, confirm)).toBe(false);
    expect(confirm()).toBe(false);
  });
});

for (const restore of [false, true]) {
  test('an independently observed disagreement forces a real recheck; restore=' + restore, () => {
    const { next, proof, state, bind, confirm } = setup();
    let seen: boolean | undefined;
    state.onRead = () => {
      if (state.reads !== 2) return;
      state.text = 'other';
      const first = next.readRegisteredInputs()[0]!;
      seen = new ComputationReadValidationScope().validate(first).isCurrent;
      if (restore) state.text = 'first';
    };
    acquireWithRebaseProof(next, proof, () => {
      expect(bind()).toBe(true);
      expect(seen).toBe(false);
      const before = state.reads;
      expect(confirm()).toBe(restore);
      expect(state.reads).toBeGreaterThan(before);
    });
  });
}
