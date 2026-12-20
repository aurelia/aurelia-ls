import { lstat, readdir } from 'node:fs/promises';
import path from 'node:path';

/** One stable file set for output hashes and the browser manifest. */
export async function listBenchmarkFiles(
  repositoryRoot: string,
  roots: readonly string[] = [''],
): Promise<string[]> {
  const files: string[] = [];
  async function visit(directory: string): Promise<void> {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const absolute = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        await visit(absolute);
      } else if (entry.isFile() || (await lstat(absolute)).isFile()) {
        // Optimized Windows files can look like links to readdir. lstat
        // recognizes those regular files without following a true link.
        files.push(path.relative(repositoryRoot, absolute).replaceAll('\\', '/'));
      }
    }
  }
  for (const root of roots) await visit(path.resolve(repositoryRoot, root));
  return files.sort((left, right) => left.localeCompare(right));
}
