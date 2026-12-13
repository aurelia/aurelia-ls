import { sourceFileAddressHostPath } from '../boot/source-ownership.js';
import { AuthoredScopePathKind, scopeOptionalAncestor } from '../expression/ast.js';
import type { SemanticFrameworkObservation } from '../framework/versions.js';
import { authoredSourceAddressForAnchorHandle } from '../kernel/source-address.js';
import type { KernelStoreReadView } from '../kernel/store.js';
import { resourceLocalRuntimeBindingExpressionAccessResolutions } from './runtime-resource-ownership.js';
import type { TemplateResourceRuntimeAnalysisEmission } from './template-compilation-project-pass.js';

/**
 * Inspect named scope lookups retained by rendered bindings, not every question mark in the source.
 * The parser already distinguished grouped receivers, optional calls and arrow-adjusted depth.
 */
export function collectOptionalAncestorObservations(
  store: KernelStoreReadView,
  resource: TemplateResourceRuntimeAnalysisEmission,
  workspaceRootDir: string,
): SemanticFrameworkObservation[] {
  const rows: SemanticFrameworkObservation[] = [];
  const rule = resource.compilation.compilerWorld.frameworkRules?.find(rule => rule.id === 'optional-ancestor');
  const seen = new Set<string>();
  for (const { occurrence } of resourceLocalRuntimeBindingExpressionAccessResolutions(store, resource)) {
    const node = occurrence.expression;
    if (node.$kind !== 'AccessScope' && node.$kind !== 'CallScope') continue;
    if (node.authoredScopePath?.pathKind !== AuthoredScopePathKind.AncestorBindingContext
      || !(node.$kind === 'CallScope' ? node.optionalAccess : node.optional)) continue;
    if (seen.has(occurrence.detailHandle)) continue;
    seen.add(occurrence.detailHandle);
    const source = authoredSourceAddressForAnchorHandle(store, occurrence.sourceAddressHandle);
    if (source?.sourceSpan == null || source.sourceFile == null) continue;
    const guard = scopeOptionalAncestor(node);
    const known = rule?.state === (guard == null ? 'disabled' : 'enabled');
    const receiver = `Ancestor lookup of '${node.name.name}' at depth ${node.ancestor}`;
    rows.push({
      rule: 'optional-ancestor',
      filePath: sourceFileAddressHostPath(workspaceRootDir, source.sourceFile),
      start: source.sourceSpan.start, end: source.sourceSpan.end,
      state: known ? 'known' : 'unknown',
      value: !known ? 'unknown' : guard == null ? 'unguarded' : `guard:${guard}`,
      message: !known
        ? `${receiver}: the expression-parser and runtime versions do not establish whether ?. guards the receiver.`
        : guard == null
          ? `${receiver}: ?. does not guard the receiver. A missing scope can fail${node.$kind === 'CallScope' ? ' in strict mode' : ' even outside strict mode'}.`
          : `${receiver}: ?. returns undefined if depth ${guard} is missing${node.$kind === 'CallScope' ? ', skipping the call and its arguments' : ''}.`
            + (guard < node.ancestor ? ' A later missing ancestor can still fail in strict mode.' : ''),
    });
  }
  return rows;
}
