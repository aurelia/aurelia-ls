import { lstatSync, readdirSync } from 'node:fs';
import path from 'node:path';

// Directory-entry type flags can describe a Windows reparse point even
// when lstat identifies an ordinary deduplicated file. Never follow links
// to resolve that ambiguity. Fail on read errors and disappearing children.
export function inputEntries(root, { optional = false } = {}) {
  const parent = lstatSync(root, { throwIfNoEntry: !optional });
  if (!parent?.isDirectory() || parent.isSymbolicLink()) return [];
  const entries = [];
  for (const name of readdirSync(root).sort()) {
    const file = path.join(root, name);
    const stat = lstatSync(file);
    if (!stat.isSymbolicLink() && (stat.isFile() || stat.isDirectory())) {
      entries.push({ name, path: file, directory: stat.isDirectory() });
    }
  }
  return entries;
}

export function* inputFiles(root, options) {
  for (const entry of inputEntries(root, options)) {
    if (entry.directory) yield* inputFiles(entry.path);
    else yield entry.path;
  }
}

// Each requested tree contributes, even when its neighbor is nonempty.
// Emit the visited paths only on request, keeping the ordinary CI log small.
export function visitContractInputs(roots, extensions, visit) {
  const inputs = [];
  for (const root of roots) {
    const before = inputs.length;
    for (const file of inputFiles(root)) {
      if (!extensions.some(extension => file.endsWith(extension))) continue;
      visit(file);
      inputs.push(file);
    }
    if (inputs.length === before) throw new Error(`No eligible contract inputs under ${root}`);
  }
  return {
    inputCount: inputs.length,
    ...(process.argv.includes('--report-inputs') && { inputs }),
  };
}
