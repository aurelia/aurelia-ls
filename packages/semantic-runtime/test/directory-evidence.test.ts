import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';

import { resolveSemanticSourceWorld, SemanticSourceWorldCurrentnessKind } from '../src/boot/source-world.js';
import { DirectoryEvidence } from '../src/kernel/directory-evidence.js';
import {
  NodeSemanticRuntimeProjectInputHost,
  SemanticRuntimeProjectInputAuthority,
  SemanticRuntimeProjectInputRead,
} from '../src/kernel/project-input.js';

const fixtures: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of fixtures.splice(0)) fs.rmSync(dir, { force: true, recursive: true });
});

function fixture() {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'disk-proof-'));
  fixtures.push(rootDir);
  return { rootDir, file: (name: string) => path.join(rootDir, name) };
}

test('default disk discovery and validation use separate listings but keep exactly the scalar receipt', () => {
  const { rootDir, file } = fixture();
  const source = file('booking.ts');
  fs.writeFileSync(source, 'export class Booking {}');
  const listings = vi.spyOn(DirectoryEvidence.prototype, 'read');
  const world = resolveSemanticSourceWorld({ rootDir });
  expect(listings).toHaveBeenCalled();
  listings.mockClear();
  const scalar = resolveSemanticSourceWorld({
    rootDir, projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost()),
  });
  expect(listings).not.toHaveBeenCalled();
  const facts = (receipt: typeof world.receipt) =>
    receipt.reads.map(read => [read.readKey, read.observedRevision, read.currentnessAuthority]);
  expect(facts(world.receipt)).toEqual(facts(scalar.receipt));
  expect(world.sourceWorldRevision).toBe(scalar.sourceWorldRevision);
  expect(world.receipt.validate().isCurrent).toBe(true);
  expect(listings).toHaveBeenCalled();
  fs.unlinkSync(source);
  fs.mkdirSync(source);
  expect(world.receipt.validate().changedFacets).toContain('directory-existence');
  expect(world.resolveCurrent().kind).toBe(SemanticSourceWorldCurrentnessKind.FreshBootRequired);
});

test('disk sibling sampling still observes a new candidate and a retargeted ancestor without events', () => {
  const { rootDir, file } = fixture();
  const mount = file('alias');
  const link = (target: string) => fs.symlinkSync(file(target), mount, process.platform === 'win32' ? 'junction' : 'dir');
  fs.mkdirSync(file('east'));
  fs.mkdirSync(file('west'));
  link('east');
  const group = Array.from({ length: 12 }, (_, i) => path.join(mount, 'candidate-' + i + '.ts'));
  fs.writeFileSync(group[0]!, '');
  const generation = new SemanticRuntimeProjectInputAuthority().capture({ rootDir, projectKey: 'test' });
  generation.host.directoryExists(rootDir);
  for (const name of group) generation.host.fileExists(name);
  const reads = generation.readRegisteredInputs();
  const sample = vi.spyOn(DirectoryEvidence, 'siblings');
  const changes = () => {
    const changed: string[] = [];
    SemanticRuntimeProjectInputRead.validateOrdered(reads, read => changed.push(read.readKey));
    return changed;
  };
  expect(changes()).toEqual([]);
  expect(sample).toHaveBeenCalledOnce();
  fs.writeFileSync(group[1]!, '');
  expect(changes()).toEqual([expect.stringContaining('candidate-1.ts')]);
  fs.unlinkSync(mount);
  link('west');
  expect(changes()).toEqual([expect.stringContaining('candidate-0.ts')]);
});

test('a custom host or classification callback does not silently opt into physical listings', () => {
  const { rootDir, file } = fixture();
  class Custom extends NodeSemanticRuntimeProjectInputHost {
    override fileExists(): boolean { return true; }
  }
  const custom = new SemanticRuntimeProjectInputAuthority(new Custom());
  expect(custom.host.createValidationView).toBeUndefined();
  expect(custom.host.fileExists(file('virtual.ts'))).toBe(true);
  const policy = new SemanticRuntimeProjectInputAuthority(undefined, { authorityForRead: () => null });
  expect(policy.host.createDiscoveryView).toBeUndefined();
  expect(policy.host.createValidationView).toBeUndefined();
});

test('declines an oversized directory and refuses to infer absence across ambiguous names', () => {
  const { rootDir, file } = fixture();
  fs.writeFileSync(file('café.ts'), '');
  expect(DirectoryEvidence.siblings(rootDir, 10)?.fileExists(file('alternative.ts'))).toBeUndefined();
  for (let i = 0; i < 40; i++) fs.writeFileSync(file('extra-' + i + '.ts'), '');
  expect(DirectoryEvidence.siblings(rootDir, 10)).toBeUndefined();
});

test('a directory does not shadow a later module, including scalar and grouped fallback reads', () => {
  const { rootDir, file } = fixture();
  const candidate = file('override.ts');
  const target = file('actual.ts');
  const names = [candidate, target, ...Array.from({ length: 10 }, (_, i) => file('option-' + i + '.ts'))];
  fs.mkdirSync(candidate);
  fs.writeFileSync(target, '');
  const scalar = new NodeSemanticRuntimeProjectInputHost();
  const authority = new SemanticRuntimeProjectInputAuthority();
  const generation = authority.capture({ rootDir, projectKey: 'test' });
  generation.host.directoryExists(rootDir);
  expect(names.map(name => generation.host.fileExists(name))).toEqual(names.map(name => name === target));
  const reads = generation.readRegisteredInputs();
  const changed = () => {
    const changes: string[] = [];
    SemanticRuntimeProjectInputRead.validateOrdered(reads, read => changes.push(read.readKey));
    return changes;
  };
  expect(scalar.fileExists(candidate)).toBe(false);
  expect(changed()).toEqual([]);
  fs.writeFileSync(file('café.ts'), ''); // force an uncertain listing back to exact lookups
  expect(changed()).toEqual([]);
  fs.rmdirSync(candidate);
  fs.writeFileSync(candidate, '');
  expect(changed()).toEqual([expect.stringContaining('file-existence:')]);
  expect(scalar.fileExists(candidate)).toBe(true);
  fs.unlinkSync(candidate);
  fs.mkdirSync(candidate);
  expect(changed()).toEqual([]);
});

test('a source-world check samples one parent across interleaved folders and their source files', () => {
  const { rootDir, file } = fixture();
  fs.writeFileSync(file('aurelia.project.json'), '{"version":1}');
  for (let i = 0; i < 12; i++) {
    fs.mkdirSync(file('area-' + i));
    fs.writeFileSync(file('area-' + i + '/index.ts'), '');
  }
  const world = resolveSemanticSourceWorld({ rootDir });
  const sample = vi.spyOn(DirectoryEvidence, 'siblings');
  expect(world.receipt.validate().isCurrent).toBe(true);
  expect(sample).toHaveBeenCalledOnce();
  expect(sample.mock.calls[0]![1]).toBe(12);
  fs.unlinkSync(file('area-8/index.ts'));
  fs.rmdirSync(file('area-8'));
  fs.writeFileSync(file('area-8'), '');
  const changed = world.receipt.validate();
  expect(changed.changedReadKeys).toEqual(expect.arrayContaining([
    expect.stringMatching(/directory-existence:.*\/area-8$/),
    expect.stringMatching(/file-existence:.*\/area-8\/index.ts$/),
  ]));
  expect(world.resolveCurrent().sourceWorld.projects[0]?.sourceFiles.map(row => row.path))
    .not.toContain('area-8/index.ts');
});

test('only a fresh physical sample may resolve exact regular leaves; retargeting invalidates each locator', () => {
  const { rootDir, file } = fixture();
  const alias = file('alias');
  const names = Array.from({ length: 12 }, (_, i) => 'option-' + i + '.ts');
  for (const folder of ['east', 'west']) {
    fs.mkdirSync(file(folder));
    for (const name of names) fs.writeFileSync(file(folder + '/' + name), '');
    fs.symlinkSync(rootDir, file(folder + '/link'), process.platform === 'win32' ? 'junction' : 'dir');
  }
  const mount = (folder: string) => fs.symlinkSync(file(folder), alias, process.platform === 'win32' ? 'junction' : 'dir');
  mount('east');
  const probe = (name: string) => path.join(alias, name);
  const sample = DirectoryEvidence.siblings(alias, names.length, true)!;
  expect(sample.realpath(probe(names[0]!))).toBe(fs.realpathSync.native(probe(names[0]!)));
  expect(sample.realpath(probe(names[0]!.toUpperCase()))).toBeUndefined();
  expect(sample.realpath(probe('link'))).toBeUndefined();
  expect(sample.realpath(probe('missing.ts'))).toBeUndefined();
  expect(DirectoryEvidence.siblings(alias, names.length)?.realpath(probe(names[0]!))).toBeUndefined();
  const generation = new SemanticRuntimeProjectInputAuthority().capture({ rootDir, projectKey: 'test' });
  generation.host.directoryExists(rootDir);
  for (const name of names) generation.host.realpath(probe(name));
  const reads = generation.readRegisteredInputs();
  const samples = vi.spyOn(DirectoryEvidence, 'siblings');
  const changes = () => {
    const paths: string[] = [];
    SemanticRuntimeProjectInputRead.validateOrdered(reads, read => paths.push(read.readKey));
    return paths;
  };
  expect(changes()).toEqual([]);
  expect(samples).toHaveBeenCalledOnce();
  fs.unlinkSync(alias);
  mount('west');
  expect(changes()).toHaveLength(names.length);
});
