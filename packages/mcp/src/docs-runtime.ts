import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  AURELIA_USER_DOCS_SNAPSHOT_ROOT,
  AURELIA_USER_DOCS_MANIFEST_FILE,
  type DocsCorpus,
  officialAureliaDocsUrl,
  readBundledAureliaUserDocsManifest,
  readDocsCorpusFromFileSystem,
} from '@aurelia-ls/patterns';

export interface DocsSource {
  readonly kind: 'bundled' | 'checkout';
  readonly revision: string | null;
}

let cached: { corpus: DocsCorpus; source: DocsSource } | undefined;

export function readAureliaDocsForMcp(): { corpus: DocsCorpus; source: DocsSource } {
  if (cached != null) return cached;

  const packageRoot = mcpPackageRoot();
  const bundledDocsRoot = path.join(packageRoot, AURELIA_USER_DOCS_SNAPSHOT_ROOT);
  if (fs.existsSync(bundledDocsRoot)) {
    const revision = fs.existsSync(path.join(packageRoot, AURELIA_USER_DOCS_MANIFEST_FILE))
      ? readBundledAureliaUserDocsManifest(packageRoot).source.sourceRevision ?? null : null;
    return cached = {
      corpus: readDocsCorpusFromFileSystem(bundledDocsRoot),
      source: { kind: 'bundled', revision },
    };
  }

  const devDocsRoot = path.resolve(packageRoot, '..', '..', 'aurelia', 'docs', 'user-docs');
  if (fs.existsSync(devDocsRoot)) {
    return cached = {
      corpus: readDocsCorpusFromFileSystem(devDocsRoot),
      source: { kind: 'checkout', revision: null },
    };
  }

  throw new Error([
    'Unable to locate bundled Aurelia docs corpus.',
    `Expected bundled docs at ${bundledDocsRoot}.`,
    `Expected development docs at ${devDocsRoot}.`,
    'Run pnpm --filter @aurelia-ls/mcp release:pack for a packaged build, or keep aurelia/docs/user-docs available in the repository checkout.',
  ].join(' '));
}

export function aureliaDocsIndexResourceValue(): {
  readonly source: DocsSource;
  readonly corpusRoot: string;
  readonly markdownDocumentCount: number;
  readonly topLevelCount: number;
  readonly tools: readonly string[];
  readonly topLevel: readonly { title: string; documentPath?: string; url?: string }[];
} {
  const { corpus, source } = readAureliaDocsForMcp();
  const entries = corpus.navigation.nodes.filter(node => node.depth === 1);
  return {
    source,
    corpusRoot: corpus.rootDir,
    markdownDocumentCount: corpus.markdownDocuments.filter((document) => document.relativePath !== 'TOC.md').length,
    tools: ['aurelia_docs_search', 'aurelia_docs_fetch'],
    topLevelCount: entries.length,
    topLevel: entries
      .slice(0, 40)
      .map((node) => ({
        title: node.title,
        ...(node.targetPath !== undefined ? { documentPath: node.targetPath } : {}),
        ...(node.targetPath !== undefined ? { url: officialAureliaDocsUrl(node.targetPath) } : {}),
      })),
  };
}

function mcpPackageRoot(): string {
  const moduleDir = path.dirname(fileURLToPath(import.meta.url));
  return path.basename(moduleDir) === 'out'
    ? path.dirname(moduleDir)
    : moduleDir;
}

export function docsSourceText(source: DocsSource): string {
  return `Docs source: ${source.kind}, revision ${source.revision ?? 'unknown'}. Not matched to an installed project.`;
}
