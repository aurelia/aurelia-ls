import type { AureliaAppWorldProjectEmission } from '../configuration/app-world-project-pass.js';
import { ExpressionParseResultInspector, stableExpressionRoots, visitExpressionAstNodes } from '../expression/parse-result-inspection.js';
import type { KernelStore } from '../kernel/store.js';
import { resourceLocalAuthoredTemplateExpressionParses } from '../template/runtime-resource-ownership.js';
import { bindingScopesForTemplateExpressionParse } from '../template/template-expression-selection.js';
import { CheckerExpressionAccessTargetResolutionKind, literalPropertyKeyForExpression } from '../type-system/expression-access-target.js';
import { CheckerExpressionTypeEvaluationContext } from '../type-system/expression-type-context.js';
import { describeAddress, sourceReferenceForParserSpan, type SemanticSourceReference } from './source-reference.js';

/** Recovery can retain closed, navigable subtrees even though there is no
 * executable binding. Ask the same scoped evaluator, but never offer an
 * edit or publish these fragments as actual runtime dependencies. */
export function incompleteExpressionReads(
  store: KernelStore, emission: AureliaAppWorldProjectEmission, name: string,
  owns: (source: SemanticSourceReference | null) => boolean,
) {
  const reads: { definitionName: string; source: SemanticSourceReference | null }[] = [];
  for (const resource of [...emission.templates.resources, ...emission.templates.authoringResources]) {
    for (const parse of resourceLocalAuthoredTemplateExpressionParses(store, resource)) {
      if (ExpressionParseResultInspector.hasCanonicalAst(parse.result)) continue;
      const roots = stableExpressionRoots(parse.result);
      if (!roots.length) continue;
      const scopes = bindingScopesForTemplateExpressionParse(resource, parse);
      if (!scopes.length) continue; // not selected for compilation
      const { compilerWorld, definition } = resource.compilation;
      const evaluator = resource.runtimeAnalysis.expressionWorld.freshInquiryGeneration().evaluator(compilerWorld.resourceScope);
      const carrier = describeAddress(store, parse.sourceAddressHandle);
      for (const root of roots) visitExpressionAstNodes(root, node => {
        if (node.$kind !== 'AccessScope' && node.$kind !== 'CallScope'
          && node.$kind !== 'AccessMember' && node.$kind !== 'CallMember' && node.$kind !== 'AccessKeyed') return;
        const span = node.$kind === 'AccessKeyed'
          ? literalPropertyKeyForExpression(node.key) === name ? node.key.span : null
          : node.name.name === name ? node.name.span : null;
        if (!span) return;
        const possible = scopes.some(scope => {
          const context = CheckerExpressionTypeEvaluationContext.knownScope(
            root, scope, 'rename-fragment:' + parse.productHandle + ':' + span.start, parse.sourceAddressHandle, null,
          );
          const result = evaluator.resolveAccessTarget(context, node);
          return result.kind === CheckerExpressionAccessTargetResolutionKind.Open
            || result.kind === CheckerExpressionAccessTargetResolutionKind.IndexSignature
            || result.targets.some(target => owns(describeAddress(store, target.declarationSourceAddressHandle)));
        });
        if (possible) reads.push({
          definitionName: definition.name,
          source: carrier?.path ? sourceReferenceForParserSpan(carrier.path, span, 'incomplete-expression', carrier) : null,
        });
      });
    }
  }
  return reads;
}
