import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, expect, test, vi } from 'vitest';

import { hashFileRoots } from '../src/source-identity.js';

// Model a deduplicated regular file on Windows. The directory entry looks like a
// link, but the file itself still answers lstat as regular, unlike a real link.
vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...fs,
    async readdir(dir: string, options: { withFileTypes: true }) {
      const entries = await fs.readdir(dir, options);
      return entries.map((entry) => entry.name === 'app.js.map'
        ? { name: entry.name, isDirectory: () => false, isFile: () => false, isSymbolicLink: () => true }
        : entry);
    },
  };
});

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function repository(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), 'benchmark-identity-'));
  roots.push(root);
  await mkdir(path.join(root, 'out', 'view'), { recursive: true });
  return root;
}

test('fingerprints optimized files but never descends into a linked output directory', async () => {
  const root = await repository();
  const output = path.join(root, 'out', 'view');
  await writeFile(path.join(output, 'app.js'), 'code');
  await writeFile(path.join(output, 'app.js.map'), 'before');
  const sibling = path.join(root, 'sibling');
  await mkdir(sibling);
  await writeFile(path.join(sibling, 'private.js'), 'not part of this output');
  await symlink(sibling, path.join(root, 'out', 'external'), process.platform === 'win32' ? 'junction' : 'dir');

  const expected = (map: string) => createHash('sha256')
    .update('out/view/app.js\0code\0')
    .update('out/view/app.js.map\0').update(map).update('\0')
    .digest('hex');
  await expect(hashFileRoots(root, ['out'])).resolves.toBe(expected('before'));
  await writeFile(path.join(output, 'app.js.map'), 'after!');
  await expect(hashFileRoots(root, ['out'])).resolves.toBe(expected('after!'));
});

test('rejects empty and unavailable output instead of inventing an identity', async () => {
  const root = await repository();
  await expect(hashFileRoots(root, ['out'])).rejects.toThrow(/contain no files/u);
  await expect(hashFileRoots(root, ['missing'])).rejects.toMatchObject({ code: 'ENOENT' });
});
