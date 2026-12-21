import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test, vi } from 'vitest';
import { checkDocsPin, readDocsPin, writeReleaseDocs } from '../scripts/release-docs.mjs';

test('release docs come from the selected commit, not a checkout, a label or a self-consistent manifest', async () => {
  const parent = mkdtempSync(path.join(tmpdir(), 'docs control '));
  const repo = path.join(parent, 'guide source');
  const sourceRoot = path.join(repo, 'docs/user-docs');
  const outputRootDir = path.join(parent, 'package');
  // Keep the synthetic index and HEAD local even when invoked by a Git hook.
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')));
  const git = (...args: string[]) => execFileSync('git', [
    '-C', repo, '-c', 'user.name=Local control', '-c', 'user.email=docs@example.invalid', '-c', 'core.autocrlf=false',
    ...args,
  ], { encoding: 'utf8', windowsHide: true, env }).trim();
  const file = (name: string) => path.join(sourceRoot, name);
  try {
    vi.stubEnv('AURELIA_DOCS_SOURCE_REVISION', undefined);
    mkdirSync(sourceRoot, { recursive: true });
    git('init', '--quiet');
    writeFileSync(file('TOC.md'), '- [Entry](entry.md)\n');
    const page = '# Entry\n\nA path starts at the root.\n\n## Detail\n\n' + 'Long '.repeat(820) + 'Beyond the first excerpt.\n';
    const image = Buffer.from([0, 10, 13, 255, 13, 10]);
    writeFileSync(file('entry.md'), page);
    writeFileSync(file('image with spaces.png'), image);
    git('add', 'docs');
    const revision = git('commit-tree', git('write-tree'), '-m', 'Original page');
    const options = { sourceRoot, outputRootDir, generatedAt: '2026-01-01T00:00:00.000Z' };
    const { manifest } = await writeReleaseDocs({ ...options, revision });
    const input = {
      sourceRevision: revision, sha256: manifest.snapshot.sha256,
      sample: { documentPath: 'entry.md', sectionAnchor: 'entry', contains: 'starts at the root' },
    };
    const pinFile = path.join(parent, 'pin.json');
    writeFileSync(pinFile, JSON.stringify(input));
    const pin = readDocsPin(pinFile);
    // The bytes can be authentic, yet the promised command can still
    // fetch a different section or no evidence in its 4,000-unit window.
    for (const sample of [
      { ...pin.sample, sectionAnchor: 'missing' },
      { ...pin.sample, sectionAnchor: 'detail' },
      { ...pin.sample, sectionAnchor: 'detail', contains: 'Beyond the first excerpt.' },
    ]) {
      await expect(writeReleaseDocs({ ...options, pin: { ...pin, sample } })).rejects.toThrow(/section|excerpt/i);
    }

    writeFileSync(file('entry.md'), '# Entry\n\nA different guide.\n');
    git('add', 'docs');
    const newer = git('commit-tree', git('write-tree'), '-m', 'Replacement page');
    git('update-ref', 'HEAD', newer);
    writeFileSync(file('TOC.md'), '- [Entry](entry.md)\r\n');
    writeFileSync(file('untracked.md'), '# Not approved\n');
    const second = await writeReleaseDocs({ ...options, pin });
    expect(second.manifest).toEqual(manifest);
    const docs = path.join(outputRootDir, manifest.snapshot.rootRelativePath);
    expect(readFileSync(path.join(docs, 'entry.md'), 'utf8')).toBe(page);
    expect(readFileSync(path.join(docs, 'image with spaces.png'))).toEqual(image);
    const other = await writeReleaseDocs({ ...options, revision: newer });
    expect(() => checkDocsPin(other.manifest, pin)).toThrow(/commit/);
    expect(() => checkDocsPin({ ...other.manifest, source: manifest.source }, pin)).toThrow(/SHA-256/);
    await expect(writeReleaseDocs({ ...options, pin: { ...pin, sourceRevision: newer } })).rejects.toThrow(/SHA-256/);

    vi.stubEnv('AURELIA_DOCS_SOURCE_REVISION', newer);
    await expect(writeReleaseDocs({ ...options, pin })).rejects.toThrow(/cannot override/);
  } finally {
    vi.unstubAllEnvs();
    rmSync(parent, { recursive: true, force: true });
  }
});
