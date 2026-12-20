import { sourceFileAddressHostPath } from '../boot/source-ownership.js';
import { ConfigurationProductDetails } from '../configuration/product-details.js';
import { BindingScopeLookupKind } from '../configuration/scope.js';
import type { ProductDetailReadView } from '../kernel/product-details.js';
import { RuntimeBindingExpressionAccessContextKind } from '../runtime-expression/runtime-binding-expression-access-resolution.js';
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
  store: KernelStoreReadView & ProductDetailReadView,
  resource: TemplateResourceRuntimeAnalysisEmission,
  workspaceRootDir: string,
): SemanticFrameworkObservation[] {
  const rows: SemanticFrameworkObservation[] = [];
  const rule = resource.compilation.compilerWorld.frameworkRules?.find(rule => rule.id === 'optional-ancestor');
  const seen = new Set<string>();
  const reads = resource.compilation.compilerWorld.frameworkRules?.find(rule => rule.id === 'ancestor-missing-read');
  for (const resolution of resourceLocalRuntimeBindingExpressionAccessResolutions(store, resource)) {
    const { occurrence } = resolution;
    const node = occurrence.expression;
    if (node.$kind !== 'AccessScope' && node.$kind !== 'CallScope') continue;
    if (node.authoredScopePath?.pathKind !== AuthoredScopePathKind.AncestorBindingContext) continue;
    if (node.$kind === 'CallScope' && !node.optionalAccess) continue;
    const plainRead = node.$kind === 'AccessScope' && !node.optional;
    if (plainRead) {
      // Only a missing context triggers this difference, not a missing
      // property on an existing context.
      if (resolution.contextKind !== RuntimeBindingExpressionAccessContextKind.SourceValue
        || resolution.scopeProductHandle == null || resolution.callbackScopeDepth) continue;
      const scope = store.readProductDetail(ConfigurationProductDetails.BindingScope, resolution.scopeProductHandle);
      if (scope?.locateThis(node.ancestor).lookupKind !== BindingScopeLookupKind.MissingAncestor) continue;
    }
    if (seen.has(occurrence.detailHandle)) continue;
    seen.add(occurrence.detailHandle);
    const source = authoredSourceAddressForAnchorHandle(store, occurrence.sourceAddressHandle);
    if (source?.sourceSpan == null || source.sourceFile == null) continue;
    if (plainRead) {
      const forgiving = node.forgivingMissingAncestor;
      const verified = reads?.state === (forgiving ? 'enabled' : 'disabled');
      rows.push({
        rule: 'ancestor-missing-read', filePath: sourceFileAddressHostPath(workspaceRootDir, source.sourceFile),
        start: source.sourceSpan.start, end: source.sourceSpan.end,
        state: verified ? 'known' : 'unknown', value: !verified ? 'unknown' : forgiving ? 'strict-only' : 'throws',
        message: !verified ? 'The runtime handling of missing parent contexts is unverified.'
          : forgiving ? 'With no matching ancestor, the read returns undefined unless strict mode requires AUR0114.'
            : 'With no matching ancestor, the read can fail even in non-strict mode (AUR0199 in a tracked binding).',
      });
      continue;
    }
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
