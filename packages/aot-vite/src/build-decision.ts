import path from 'node:path';
import type { AotBuildDecision, AotBuildReceipt, AotBuildSession, AotCompilationPlan } from './contracts.js';
import { sourcePathKey } from './framework-links.js';
import { runtimeModuleId } from './aot-template-query.js';

/** Match claims to the session that issued them. A semantic choice is not
 * itself a request from Vite, and a requested module can be tree-shaken. */
export function buildDecision(
  receipt: AotBuildReceipt,
  requested: AotBuildDecision['requested'],
  session: AotBuildSession | undefined,
): AotBuildDecision {
  const plan = session?.describeCompilation?.();
  const advisories = (session?.advisories ?? []).map(({ code, message, sourcePath, loc }) => ({
    code, message, sourcePath, ...(loc ? { loc: { ...loc } } : {}),
  }));
  if (!plan) return { requested, advisories, compilation: null };

  // A raw HTML bridge and its payload are not two compiled definitions.
  const claimed = new Map(receipt.artifacts.flatMap(a => a.compilerVariantKey ? [[a.compilerVariantKey, a] as const] : []));
  const runtime = new Map(receipt.runtimeTemplates?.map(file => [sourcePathKey(file), runtimeModuleId(file)]));
  const graph = new Set(receipt.graph.map(m => m.id));
  const contributions = new Map<string, string[]>();
  for (const chunk of receipt.chunks) {
    for (const { id, renderedLength } of chunk.modules) {
      if (renderedLength <= 0) continue;
      const files = contributions.get(id);
      if (files) files.push(chunk.fileName);
      else contributions.set(id, [chunk.fileName]);
    }
  }

  function moduleFor(row: AotCompilationPlan['resources'][number]) {
    if (row.disposition !== 'compile') {
      // Inline fallback can have no external loader module at all.
      return row.sourcePath == null ? undefined : runtime.get(sourcePathKey(row.sourcePath));
    }
    const claim = row.compilerVariantKey == null ? undefined : claimed.get(row.compilerVariantKey);
    if (!claim || row.digest == null) return undefined;
    if (claim.resourceKey !== row.resourceKey || claim.definitionName !== row.definitionName
      || claim.digest !== row.digest || row.carrierSourcePath == null
      || sourcePathKey(claim.sourcePath) !== sourcePathKey(row.carrierSourcePath)) return null;
    return claim.virtualId;
  }

  const resources: NonNullable<AotBuildDecision['compilation']>['resources'] = plan.resources.map(row => {
    const id = moduleFor(row);
    const observed = id != null && graph.has(id);
    const chunks = observed ? contributions.get(id) ?? [] : [];
    return {
      ...row, moduleId: id ?? null, chunks,
      output: id === null ? 'mismatch' : !observed ? 'unobserved'
        : chunks.length ? 'retained' : 'not-rendered',
    };
  });
  return { requested, advisories, compilation: { ...plan, resources } };
}

/** A short, server-side explanation. The v1 graph stays available separately for inspection. */
export function formatAotBuildDecision({ requested, compilation, advisories }: AotBuildDecision): string {
  const site = ({ sourcePath, start, end }: { sourcePath: string | null; start: number | null; end: number | null }) => {
    if (!sourcePath) return '(unknown source)';
    const file = path.relative(requested.root, sourcePath).split(path.sep).join('/');
    return start == null || end == null ? file : `${file}@${start}..${end}`;
  };
  const lines = [
    `Aurelia ${requested.mode} · ${requested.compilerTarget} · ${requested.compilationMode} · requested ${requested.runtimeConfiguration}`,
  ];
  if (compilation) {
    lines.push(`Fallback scope: ${compilation.fallbackScope} · runtime configuration: ${compilation.runtimeConfiguration}`);
    for (const row of compilation.occurrences) {
      lines.push(`  ${site(row)}: ${row.disposition}${row.reason ? ' · ' + row.reason : ''}`);
    }
    for (const row of compilation.resources) {
      const output = row.chunks.length ? 'retained in ' + row.chunks.join(', ') : row.output;
      lines.push(`  ${row.definitionName} (${site(row)}): ${row.disposition} · ${output}`);
    }
  } else {
    lines.push('No compilation decisions reported by this provider.');
  }
  for (const { code, message } of advisories) lines.push(`[${code}] ${message}`);
  lines.push('Vite output hook only. A retained module does not prove a completed write or browser execution.');
  return lines.join('\n');
}
