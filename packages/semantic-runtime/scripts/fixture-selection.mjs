import { lstat } from 'node:fs/promises';
import path from 'node:path';

const packageRoot = path.resolve(import.meta.dirname, '..');
const workspaceRoot = path.resolve(packageRoot, '../..');

// Account for each input before combining collections, slicing shards or touching any output.
// The individual runners own what counts as an eligible fixture and where recursion stops.
export async function selectFixturePaths({ args, defaults, collect, manifestName }) {
  const requested = args.length > 1 && args[0] === '--' ? args.slice(1) : args;
  const specs = requested.length ? requested.map((root) => ({ root })) : defaults;
  const paths = [];
  const errors = [];
  for (const { root, include } of specs) {
    if (!root.trim()) {
      errors.push({ root, reason: 'empty-path' });
      continue;
    }
    const match = await resolveRoot(root, manifestName);
    if (match.reason) {
      errors.push({ root, reason: match.reason });
      continue;
    }
    const before = paths.length;
    if (match.file) {
      paths.push(match.file);
    } else {
      await collect(match.directory, paths, include);
    }
    if (paths.length === before) {
      errors.push({ root, reason: 'no-eligible-fixtures' });
    }
  }
  return { paths: [...new Set(paths)].sort(), errors };
}

async function resolveRoot(root, manifestName) {
  const candidates = path.isAbsolute(root)
    ? [path.resolve(root)]
    : [packageRoot, workspaceRoot, process.cwd()].map((base) => path.resolve(base, root));
  let reason = 'missing';
  for (const candidate of candidates) {
    try {
      const info = await lstat(candidate);
      if (info.isSymbolicLink()) return { reason: 'link' };
      if (info.isDirectory()) return { directory: candidate };
      if (info.isFile() && path.basename(candidate) === manifestName) return { file: candidate };
      reason = 'unsupported-file';
    } catch (error) {
      if (error?.code !== 'ENOENT' && error?.code !== 'ENOTDIR') throw error;
    }
  }
  return { reason };
}

export function reportFixtureSelectionErrors(selectionErrors) {
  console.error(JSON.stringify({ ok: false, fixtureCount: 0, fixtures: [], selectionErrors }, null, 2));
  process.exitCode = 1;
}
