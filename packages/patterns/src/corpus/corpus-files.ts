import fs from 'node:fs';
import path from 'node:path';
import type { CorpusFileKind } from './corpus-types.js';
import { normalizeMarkdownPath } from './markdown-parser.js';

export function discoverCorpusFiles(rootDir: string): string[] {
  const results: string[] = [];

  const visit = (absoluteDir: string): void => {
    const entries = fs.readdirSync(absoluteDir, { withFileTypes: true })
      .sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) {
      const absolutePath = path.join(absoluteDir, entry.name);
      if (entry.isDirectory()) {
        visit(absolutePath);
        continue;
      }
      // Windows can label non-link reparse files as symlinks in a directory
      // listing. Check the entry itself, never a link's target.
      if (entry.isFile() || (entry.isSymbolicLink() && fs.lstatSync(absolutePath).isFile())) {
        results.push(normalizeMarkdownPath(path.relative(rootDir, absolutePath)));
      }
    }
  };

  visit(rootDir);
  return results;
}

export function classifyFileKind(relativePath: string): CorpusFileKind {
  const extension = path.extname(relativePath).toLowerCase();
  if (extension === '.md') {
    return 'markdown';
  }
  if (extension === '.png' || extension === '.jpg' || extension === '.jpeg' || extension === '.webp') {
    return 'image';
  }
  return 'other';
}
