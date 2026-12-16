import { mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';
import {
  matchesSemanticProjectInput, NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority,
} from '../src/api/index.js';

test('a detached input proof compares exactly the captured request, not the live generation or file length', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'semantic-detached-'));
  const host = new NodeSemanticRuntimeProjectInputHost();
  const generation = new SemanticRuntimeProjectInputAuthority(host);
  const { host: snapshot } = generation.capture({ projectKey: 'consumer', rootDir });
  const file = (name: string) => path.join(rootDir, name);
  try {
    const manifest = file('package.json');
    writeFileSync(manifest, '{"version":"1"}');
    snapshot.readFile(manifest);
    snapshot.fileExists(manifest);
    snapshot.directoryExists(file('nested'));
    snapshot.readDirectory(rootDir);
    snapshot.matchFiles(rootDir, ['.ts'], [], ['*.ts']);
    const detached = generation.capture({ projectKey: 'consumer', rootDir }).readRegisteredInputs()
      .map(({ descriptor, observedRevision }) => structuredClone({ descriptor, observedRevision }));
    generation.advance();
    const changed = () => detached.filter(item => !matchesSemanticProjectInput(host, item))
      .map(item => item.descriptor.kind).sort();
    expect(detached).toHaveLength(5);
    expect(changed()).toEqual([]);
    writeFileSync(manifest, '{"version":"2"}');
    expect(changed()).toEqual(['file-content']);
    renameSync(manifest, file('moved.json'));
    expect(changed()).toEqual(['directory-entries', 'file-content', 'file-existence']);
    renameSync(file('moved.json'), manifest);
    writeFileSync(manifest, '{"version":"1"}');
    mkdirSync(file('nested'));
    writeFileSync(file('new.ts'), '');
    expect(changed()).toEqual(['directory-entries', 'directory-existence', 'matched-files']);
  } finally { rmSync(rootDir, { recursive: true, force: true }); }
});

test('retargeting a package can change realpath even when both manifests are byte identical', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'semantic-link-'));
  const host = new NodeSemanticRuntimeProjectInputHost();
  const generation = new SemanticRuntimeProjectInputAuthority(host).capture({ projectKey: 'consumer', rootDir });
  const link = path.join(rootDir, 'linked');
  const manifest = path.join(link, 'package.json');
  const connect = (name: string) => {
    const dir = path.join(rootDir, name);
    mkdirSync(dir);
    writeFileSync(path.join(dir, 'package.json'), '{}');
    symlinkSync(dir, link, process.platform === 'win32' ? 'junction' : 'dir');
  };
  try {
    connect('first');
    generation.host.realpath(manifest);
    generation.host.readFile(manifest);
    const detached = generation.readRegisteredInputs().map(({ descriptor, observedRevision }) => ({ descriptor, observedRevision }));
    expect(detached.every(input => matchesSemanticProjectInput(host, input))).toBe(true);
    unlinkSync(link);
    connect('second');
    expect(detached.filter(input => !matchesSemanticProjectInput(host, input)).map(input => input.descriptor.kind))
      .toEqual(['realpath']);
  } finally { rmSync(rootDir, { recursive: true, force: true }); }
});
