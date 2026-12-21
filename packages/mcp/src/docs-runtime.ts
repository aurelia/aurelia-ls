import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CANDIDATE_PROFILE, FREEZE_PROFILE, semanticFrameworkProfileLabel } from '@aurelia-ls/semantic-runtime';
import {
  AURELIA_USER_DOCS_SNAPSHOT_ROOT,
  AURELIA_USER_DOCS_MANIFEST_FILE,
  type AureliaDocsFetchInput,
  type AureliaDocsFetchResult,
  type DocsCorpus,
  type MarkdownDocument,
  fetchAureliaDocs,
  officialAureliaDocsUrl,
  readBundledAureliaUserDocsManifest,
  readDocsCorpusFromFileSystem,
} from '@aurelia-ls/patterns';

export interface DocsSource {
  readonly kind: 'bundled' | 'checkout';
  readonly revision: string | null;
}

let cached: { corpus: DocsCorpus; source: DocsSource } | undefined;

const quickStart = 'getting-started/quick-start-guide/bonus.md';
const portal = 'getting-to-know-aurelia/portalling-elements.md';
const extensionId = 'AureliaEffect.aurelia-2';
const correction = 'Aurelia LS correction: ';

// Correct this guide in the MCP reading view, before search snippets and
// excerpt budgets. Keep the snapshot, file hashes, headings and anchors
// intact. The cited lines identify the replaced advice, not a quoted example.
function editorGuidance(document: MarkdownDocument): MarkdownDocument {
  if (document.relativePath !== quickStart) return document;
  const replaced = new Set<string>();
  const sections = document.sections.map(section => {
    if (section.codeFenceIds.length !== 1) return section;
    const fence = document.codeFences.find(item => item.fenceId === section.codeFenceIds[0]);
    if (!fence) return section;
    let prose: string;
    if (section.heading === 'Installation' && fence.code.trim() === 'code --install-extension AureliaEffect.aurelia') {
      prose = 'Install the Aurelia 2 VS Code extension with `code --install-extension ' + extensionId + '`.';
    } else if (section.heading === 'VS Code Settings for Aurelia' && fence.code.includes('"aurelia.featureToggles"')) {
      prose = '`aurelia.featureToggles` is not an Aurelia 2 setting. Open Extension Settings for `' + extensionId + '`.';
    } else {
      return section;
    }
    replaced.add(fence.fenceId);
    return { ...section, prose: correction + prose, codeFenceIds: [] };
  });
  return { ...document, sections, codeFences: document.codeFences.filter(fence => !replaced.has(fence.fenceId)) };
}

// Only correct multi-binding keys in this guide's HTML. Do not rename
// callbackContext or renderContext in the JS, bindings' values or API.
function portalGuidance(document: MarkdownDocument): MarkdownDocument {
  if (document.relativePath !== portal) return document;
  const codeFences = document.codeFences.map(fence => {
    if (fence.language !== 'html') return fence;
    const code = fence.code.replace(/\bportal="[^"]*"/gu, attribute =>
      attribute.replace(/(;\s*)(render|callback)Context(?=(?:\.bind)?:)/gu, '$1$2-context'));
    return { ...fence, code };
  });
  const sections = document.sections.map(section => ({
    ...section, prose: section.prose.replaceAll('`renderContext.bind`', '`render-context.bind`'),
  }));
  return { ...document, sections, codeFences };
}

export function readMcpDocsCorpus(root: string): DocsCorpus {
  const corpus = readDocsCorpusFromFileSystem(root);
  return { ...corpus, markdownDocuments: corpus.markdownDocuments.map(doc => portalGuidance(editorGuidance(doc))) };
}

export function fetchMcpDocs(corpus: DocsCorpus, input: AureliaDocsFetchInput): AureliaDocsFetchResult {
  const result = fetchAureliaDocs(corpus, input);
  // The offline guide can still recommend route IDs in href. Keep
  // the source excerpt intact and label the different rule explicitly.
  if (result.documentPath === 'router/navigating.md') {
    return { ...result, cautions: [
      `Aurelia LS note for ${semanticFrameworkProfileLabel(CANDIDATE_PROFILE)} and ${semanticFrameworkProfileLabel(FREEZE_PROFILE)}: href strings are paths, not route IDs. Check old examples against the selected router before adapting.`,
      ...result.cautions,
    ] };
  }
  if (result.documentPath === portal) {
    return { ...result, cautions: [
      correction + 'Use render-context and callback-context in portal markup, not JS property spelling. '
        + 'For strict targets put #destination inside #scope.',
      `In ${CANDIDATE_PROFILE} (unreleased), null or undefined callbackContext selects the current receiver on each call. `
        + 'Attaching does not fill an empty callback-context.two-way source. Explicit changes still propagate. '
        + `On RC.0–RC.2 and ${FREEZE_PROFILE}, attaching can fill it with the first receiver. Check both this and the bound value after reopening on another record.`,
      ...result.cautions,
    ] };
  }
  // Cutting just before "-2" would yield the old, executable command.
  // Leave the heading available for a direct read instead of quoting a prefix.
  const last = result.sections.at(-1);
  if (result.documentPath === quickStart && last?.truncated && last.prose.startsWith(correction)) {
    return { ...result, sections: result.sections.slice(0, -1) };
  }
  return result;
}

export function readAureliaDocsForMcp(): { corpus: DocsCorpus; source: DocsSource } {
  if (cached != null) return cached;

  const packageRoot = mcpPackageRoot();
  const bundledDocsRoot = path.join(packageRoot, AURELIA_USER_DOCS_SNAPSHOT_ROOT);
  if (fs.existsSync(bundledDocsRoot)) {
    const revision = fs.existsSync(path.join(packageRoot, AURELIA_USER_DOCS_MANIFEST_FILE))
      ? readBundledAureliaUserDocsManifest(packageRoot).source.sourceRevision ?? null : null;
    return cached = {
      corpus: readMcpDocsCorpus(bundledDocsRoot),
      source: { kind: 'bundled', revision },
    };
  }

  const devDocsRoot = path.resolve(packageRoot, '..', '..', 'aurelia', 'docs', 'user-docs');
  if (fs.existsSync(devDocsRoot)) {
    return cached = {
      corpus: readMcpDocsCorpus(devDocsRoot),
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
  // Source consumers and tsc load this module one directory below the
  // package; the bundled launchers sit beside the docs themselves.
  const file = fileURLToPath(import.meta.url);
  const dir = path.dirname(file);
  return path.basename(file) === 'docs-runtime.ts' || path.basename(dir) === 'out' ? path.dirname(dir) : dir;
}

export function docsSourceText(source: DocsSource): string {
  return `Docs source: ${source.kind}, revision ${source.revision ?? 'unknown'}. Not matched to an installed project. Neither compareTo nor frameworkProfile switches these docs.`;
}
