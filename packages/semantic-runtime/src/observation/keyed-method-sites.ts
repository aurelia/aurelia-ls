import { sourceFileAddressHostPath } from '../boot/source-ownership.js';
import { unwrapExpressionAstNodeParens } from '../expression/parse-result-inspection.js';
import type { SemanticFrameworkObservation } from '../framework/versions.js';
import type { HotDetailReadView } from '../kernel/hot-details.js';
import type { ProductDetailReadView } from '../kernel/product-details.js';
import { authoredSourceAddressForAnchorHandle } from '../kernel/source-address.js';
import type { KernelStoreReadView } from '../kernel/store.js';
import { keyedCalls } from '../runtime-expression/keyed-call.js';
import {
  RuntimeExpressionAccessForm, RuntimeExpressionAccessOrigin, RuntimeExpressionAccessPhase, RuntimeExpressionAccessRole,
  RuntimeExpressionAccessTargetResolution,
} from '../runtime-expression/runtime-expression-access-use.js';
import { runtimeOperationMayBeReached } from '../runtime-expression/runtime-operation.js';
import { ListenerBinding } from '../template/runtime-binding.js';
import { resourceLocalRuntimeBindings } from '../template/runtime-resource-ownership.js';
import type { TemplateResourceRuntimeAnalysisEmission } from '../template/template-compilation-project-pass.js';
import { checkerTypeMemberIsCallable } from '../type-system/checker-member-surface.js';
import { TypeSystemHotDetails } from '../type-system/product-details.js';
import { isRuntimeExpressionBinding, runtimeBindingSourceExpression } from './runtime-binding-expression.js';

/** The evaluator changed, not the parser. Distinguish a call, a listener's bound function read
 * and ordinary property access. Neither registration nor a candidate method proves dispatch. */
export function collectKeyedMethodSites(
  store: KernelStoreReadView & ProductDetailReadView & HotDetailReadView,
  resource: TemplateResourceRuntimeAnalysisEmission,
  workspaceRootDir: string,
): SemanticFrameworkObservation[] {
  const rule = resource.compilation.compilerWorld.frameworkRules?.find(r => r.id === 'keyed-method-receiver');
  if (!rule) return [];
  const rows: SemanticFrameworkObservation[] = [];
  const { expressionAccesses } = resource.runtimeAnalysis;
  for (const binding of resourceLocalRuntimeBindings(store, resource)) {
    if (!isRuntimeExpressionBinding(binding)) continue;
    const uses = expressionAccesses.readAccessUsesForBinding(binding.productHandle).filter(use =>
      use.accessForm === RuntimeExpressionAccessForm.Keyed && use.origin === RuntimeExpressionAccessOrigin.Authored
      && use.phase === RuntimeExpressionAccessPhase.SourceEvaluation && runtimeOperationMayBeReached(use.reachability)
      && (use.role === RuntimeExpressionAccessRole.Call
        || (binding instanceof ListenerBinding && use.role === RuntimeExpressionAccessRole.Read)));
    if (!uses.length) continue;
    const expression = runtimeBindingSourceExpression(store, binding);
    if (!expression) continue;
    const calls = keyedCalls(expression);
    const resolutions = expressionAccesses.readAccessResolutionsForBinding(binding.productHandle);
    for (const use of uses) {
      const occurrence = resolutions.find(row => row.detailHandle === use.resolutionHandle)?.occurrence;
      const access = occurrence?.expression;
      if (access?.$kind !== 'AccessKeyed') continue;
      const invoked = calls.get(access);
      if (!invoked && use.role !== RuntimeExpressionAccessRole.Read) continue; // new, tagged template
      const callable = use.targetLinks.length > 0 && use.targetLinks.every(link => {
        const handle = link.targetTypeMemberHandle;
        const member = handle && store.readHotDetail(TypeSystemHotDetails.TypeMember, handle);
        return !!member && checkerTypeMemberIsCallable(member);
      });
      // Do not surface arbitrary indexed event arguments. A listener's *result* is invoked if it
      // is a function, so retain an unresolved dynamic action there without asserting dispatch.
      if (!invoked && !callable && (unwrapExpressionAstNodeParens(expression) !== access
        || access.key.$kind === 'PrimitiveLiteral' || use.targetLinks.length > 0)) continue;
      const source = authoredSourceAddressForAnchorHandle(store, use.sourceAddressHandle);
      if (!source?.sourceFile || !source.sourceSpan) continue;
      const { start, end } = source.sourceSpan;
      const open = rule.state === 'unknown' || !callable || use.targetResolution === RuntimeExpressionAccessTargetResolution.Open;
      const receiver = rule.state === 'enabled';
      // Entering method tracking can precede evaluation of the argument.
      // A call inside a JS method body is a different operation. The syntax
      // alone establishes neither decorator nor dispatch, so ask, don't diagnose.
      const nested = receiver && !open && !(binding instanceof ListenerBinding) && invoked?.args.some(argument => {
        const kind = unwrapExpressionAstNodeParens(argument).$kind;
        return kind === 'CallScope' || kind === 'CallMember' || kind === 'CallFunction';
      });
      rows.push({
        rule: rule.id, filePath: sourceFileAddressHostPath(workspaceRootDir, source.sourceFile), start, end,
        state: open ? 'unknown' : 'known',
        value: open ? 'unknown' : (invoked ? 'call:' : 'listener:') + rule.state,
        message: rule.state === 'unknown' ? rule.explanation
          : open ? 'Check which function this key selects at runtime before relying on its receiver or tracking.'
          : invoked ? receiver
            ? nested
              ? 'The keyed call receives its owner as this. If both methods are tracked, check initial rendering for AUR0209. Compare calling the methods inside a JavaScript getter.'
              : 'A keyed call passes its receiver as this. In tracked bindings, the same method and array tracking rules apply as for a named call.'
            : 'A keyed call invokes the function without its owning object or the method tracking of a named call.'
          : receiver ? 'This listener binds the keyed function to its owning object.'
            : 'This listener reads the keyed function without binding its owning object.',
      });
    }
  }
  return rows;
}
