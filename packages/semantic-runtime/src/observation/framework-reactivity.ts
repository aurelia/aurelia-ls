import { sourceFileAddressHostPath } from '../boot/source-ownership.js';
import { ExpressionFrameworkErrorCode } from '../expression/framework-error-code.js';
import { ExpressionParseResultKind } from '../expression/parse-result-algebra.js';
import { admitRepeatObjectBindingPattern } from '../expression/repeat-object-binding-pattern.js';
import type { SemanticFrameworkObservation } from '../framework/versions.js';
import type { AddressHandle } from '../kernel/handles.js';
import type { ProductDetailReadView } from '../kernel/product-details.js';
import { authoredSourceAddressForAnchorHandle } from '../kernel/source-address.js';
import type { KernelStoreReadView } from '../kernel/store.js';
import {
  RuntimeExpressionAccessPhase,
  RuntimeExpressionExecutionQualifierKind,
  RuntimeExpressionOperationKind,
} from '../runtime-expression/runtime-expression-access-use.js';
import { RuntimeOperationReachability } from '../runtime-expression/runtime-operation.js';
import { readTemplateExpressionParse } from '../template/expression-parse-product.js';
import { HydrateTemplateControllerInstruction } from '../template/instruction-ir.js';
import { ContentBinding, IteratorBindingScopeEffect } from '../template/runtime-binding.js';
import { RuntimeBindingScopeIssueKind } from '../template/runtime-binding-scope-issue.js';
import { resourceLocalRuntimeBindings, resourceLocalTemplateInstructions } from '../template/runtime-resource-ownership.js';
import type { TemplateResourceRuntimeAnalysisEmission } from '../template/template-compilation-project-pass.js';
import {
  BuiltInTemplateControllerName,
  frameworkTemplateControllerSemanticsForInstruction,
} from '../template/template-controller-semantics.js';
import { isRuntimeArrayInstanceType } from '../type-system/checker-collection-types.js';
import { readCheckerTypeShape } from '../type-system/checker-type-shape-access.js';

/** Project actual Repeat scope effects and ContentBinding refresh calls, not attribute names or snippets. */
export function collectReactivityObservations(
  store: KernelStoreReadView & ProductDetailReadView,
  resource: TemplateResourceRuntimeAnalysisEmission,
  workspaceRootDir: string,
): SemanticFrameworkObservation[] {
  const rows: SemanticFrameworkObservation[] = [];
  const { runtimeRendering, bindingDataFlow, expressionAccesses } = resource.runtimeAnalysis;
  const nullishIssues = new Map(resource.runtimeAnalysis.scopes.scopeIssues
    .filter(issue => issue.issueKind === RuntimeBindingScopeIssueKind.RepeatObjectBindingNullish)
    .map(issue => [issue.ownerProductHandle, issue]));
  const rules = resource.compilation.compilerWorld.frameworkRules;
  function record(handle: AddressHandle | null, rule: string, value: string, message: string): void {
    const source = authoredSourceAddressForAnchorHandle(store, handle);
    if (source?.sourceFile == null || source.sourceSpan == null) return;
    const { start, end } = source.sourceSpan;
    const selected = rules?.find(candidate => candidate.id === rule);
    const known = selected != null && selected.state !== 'unknown';
    rows.push({
      filePath: sourceFileAddressHostPath(workspaceRootDir, source.sourceFile), start, end, rule,
      state: known ? 'known' : 'unknown',
      value: known ? value : 'unknown',
      message: known ? message : selected?.explanation ?? 'Framework behavior is not established for this site.',
    });
  }

  for (const controller of resourceLocalTemplateInstructions(resource)) {
    if (!(controller instanceof HydrateTemplateControllerInstruction)
      || frameworkTemplateControllerSemanticsForInstruction(store, controller)?.controllerName !== BuiltInTemplateControllerName.Repeat) {
      continue;
    }
    for (const effect of runtimeRendering.readScopeEffectsForOwner(controller.productHandle)) {
      if (!(effect instanceof IteratorBindingScopeEffect)) continue;
      const parse = readTemplateExpressionParse(store, effect.iterableExpressionProductHandle);
      if (parse == null) continue;
      const result = parse.result;
      if (result.kind === ExpressionParseResultKind.CompleteInputParseError) {
        if (result.frameworkErrorCode === ExpressionFrameworkErrorCode.ParseUnsupportedObjectBindingPattern) {
          record(parse.sourceAddressHandle, 'repeat-object-pattern', 'AUR0177',
            'AUR0177: use unique, non-reserved local names or repeat a single item and access its properties.');
        } else if (result.frameworkErrorCode === ExpressionFrameworkErrorCode.ParseUnexpectedTokenDestructuring) {
          record(parse.sourceAddressHandle, 'repeat-array-adjacent-of', 'AUR0170',
            'AUR0170: array repeat declarations require simple identifiers or empty positions.');
        }
      }
      if (result.kind !== ExpressionParseResultKind.IteratorSuccess) continue;
      const declaration = result.ast.declaration;
      if (declaration.$kind === 'ArrayBindingPattern' && declaration.unspacedOf != null) {
        record(parse.sourceAddressHandle, 'repeat-array-adjacent-of', declaration.unspacedOf,
          declaration.unspacedOf === 'array-binding'
            ? 'Repeat does not assign array locals here. Use simple identifiers with spaces around “of”, as in [key, value] of entries.'
            : 'Repeat destructures the array even without spaces around “of”.');
      }
      // Even {} requires a non-nullish row when projection is enabled.
      if (declaration.$kind !== 'ObjectBindingPattern') continue;
      if (!admitRepeatObjectBindingPattern(declaration).admitted) {
        record(parse.sourceAddressHandle, 'repeat-object-pattern', 'accepted',
          'The iterator parser accepts this object pattern. Parsing does not establish row locals.');
        continue;
      }
      const issue = nullishIssues.get(effect.productHandle);
      if (issue != null) {
        record(parse.sourceAddressHandle, 'repeat-object-reactivity', issue.issueKind + ':' + issue.certainty,
          issue.frameworkErrorCode + ': ' + issue.message + ' Filter out nullish items before destructuring.');
        continue;
      }
      const projections = effect.localNames.map((name, i) => String(effect.objectBindingSourceKeys[i]) + ' → ' + name);
      if (declaration.properties.length === 0) {
        record(parse.sourceAddressHandle, 'repeat-object-reactivity', 'no-row-locals',
          'This empty pattern introduces no local names. Check for nullish rows before destructuring.');
        continue;
      }
      record(parse.sourceAddressHandle, 'repeat-object-reactivity',
        projections.length === 0 ? 'no-row-locals' : JSON.stringify(projections),
        projections.length === 0
          ? 'Repeat does not create row locals from this pattern. Names can resolve to the outer scope. Repeat a single item and read its properties instead.'
          : 'Repeat projects ' + projections.join(', ') + ' into reactive row locals. Assigning a local does not write back to the item.');
    }
  }

  // The runtime has a conditional Array guard even for weak and primitive checker types.
  // Only surface migration advice for a checker-backed Array/tuple result, never attribute interpolation.
  for (const binding of resourceLocalRuntimeBindings(store, resource)) {
    if (!(binding instanceof ContentBinding)) continue;
    const refresh = expressionAccesses.readAccessUsesForBinding(binding.productHandle).find(use =>
      use.operationKind === RuntimeExpressionOperationKind.BindingResultObservation
      && use.phase === RuntimeExpressionAccessPhase.SourceEvaluation
      && use.reachability === RuntimeOperationReachability.Reached);
    if (refresh == null || !bindingDataFlow.readDataFlowsForBinding(binding.productHandle).some(flow => {
      const carrier = readCheckerTypeShape(store, flow.sourceType)?.carrier;
      return carrier != null && isRuntimeArrayInstanceType(carrier.checker, carrier.type);
    })) continue;
    const changedOnly = refresh.executionQualifiers.some(
      q => q.kind === RuntimeExpressionExecutionQualifierKind.BindingResultChangedGuard,
    );
    record(refresh.sourceAddressHandle, 'array-result-reconnect', changedOnly ? 'identity-change' : 'reconnect',
      changedOnly
        ? 'When the source refresh returns the same array, this text binding can lose observation of later mutations.'
        : 'When the source refresh returns the same array, this text binding reconnects collection observation.');
  }
  return rows;
}
