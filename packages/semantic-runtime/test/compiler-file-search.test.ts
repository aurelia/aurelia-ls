import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { afterEach, expect, test, vi } from 'vitest';

import {
  NodeSemanticRuntimeProjectInputHost,
  SemanticRuntimeProjectInputAuthority,
} from '../src/kernel/project-input.js';

const fixtures: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of fixtures.splice(0)) fs.rmSync(dir, { force: true, recursive: true });
});

function fixture() {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'compiler-search-'));
  fixtures.push(rootDir);
  for (const name of ['src/a/a.ts', 'src/b/b.ts', 'src/b/temp.js', 'src/c/c.ts', 'types/index.d.ts']) {
    const file = path.join(rootDir, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'export {};');
  }
  return rootDir;
}

test('cancellation interrupts a compiler glob without capturing a partial file list', () => {
  const rootDir = fixture();
  const stop = new Error('stop matching');
  let polls = 0;
  const host = new NodeSemanticRuntimeProjectInputHost(null, () => {
    if (++polls === 4) throw stop;
  });
  const generation = new SemanticRuntimeProjectInputAuthority(host).capture({ rootDir, projectKey: 'example' });
  const scan = () => generation.host.matchFiles(rootDir, ['.ts'], [], ['src']);
  const resolved = vi.spyOn(ts.sys, 'realpath');
  expect(scan).toThrow(stop);
  expect(resolved.mock.calls.map(([dir]) => path.relative(rootDir, dir))).toEqual(['', 'src']);
  expect(resolved.mock.contexts.every(receiver => receiver === ts.sys)).toBe(true);
  expect(generation.readRegisteredInputs()).toEqual([]);
  expect(scan()).toEqual(ts.sys.readDirectory(rootDir, ['.ts'], [], ['src']));
  const [read] = generation.readRegisteredInputs();
  expect(read!.validate().isCurrent).toBe(true);
  polls = 0;
  expect(() => read!.validate()).toThrow(stop);
  fs.writeFileSync(path.join(rootDir, 'src/b/new.ts'), '');
  expect(read!.validate().isCurrent).toBe(false);
});

test('a checkpointed search keeps compiler include order, depth, exclusions and physical visits', () => {
  const rootDir = fixture();
  const alias = path.join(rootDir, 'src/alias');
  const link = (dir: string) => fs.symlinkSync(
    path.join(rootDir, dir), alias, process.platform === 'win32' ? 'junction' : 'dir',
  );
  const host = new NodeSemanticRuntimeProjectInputHost(null, () => {});
  const files = (depth?: number) => {
    const args = [rootDir, ['.ts', '.js'], ['src/c'], ['src/b', 'src'], depth] as const;
    const actual = host.matchFiles(...args);
    expect(actual).toEqual(ts.sys.readDirectory(...args));
    return actual.map(file => path.basename(file));
  };
  link('src/a');
  expect(files()).toEqual(['b.ts', 'temp.js', 'a.ts']);
  expect(files(2)).toEqual([]);
  fs.unlinkSync(alias);
  link('types');
  expect(files()).toEqual(['b.ts', 'temp.js', 'a.ts', 'index.d.ts']);
});

test('a compiler without the traversal hooks retains its ordinary directory search', () => {
  const rootDir = fixture();
  const args = [rootDir, ['.ts'], ['src/a'], ['src'], 3] as const;
  const expected = ts.sys.readDirectory(...args);
  const read = vi.spyOn(ts.sys, 'readDirectory');
  const realpath = ts.sys.realpath;
  try {
    delete ts.sys.realpath;
    const host = new NodeSemanticRuntimeProjectInputHost(null, () => {});
    expect(host.matchFiles(...args)).toEqual(expected);
    expect(read).toHaveBeenCalledWith(...args);
  } finally {
    ts.sys.realpath = realpath;
  }
});
