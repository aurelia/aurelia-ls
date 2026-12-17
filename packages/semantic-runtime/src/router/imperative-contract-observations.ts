import ts from 'typescript';

import { readPropertyName, unwrapExpression } from '../evaluation/ts-syntax.js';
import { publishedFrameworkTarget } from '../framework/versions.js';
import { completeCall, isOptionAssignment, literalQueryParams } from './imperative-context.js';
import type { ImperativeCallContract, ImperativeNavigationInput } from './imperative-types.js';
import { routerInterpretation } from './interpretation.js';
import type { RouterOptionsModel } from './model.js';

/** Record only the parts of an admitted call that discriminate public contracts.
 * Do not turn a successfully read option into a supported navigation argument. */
export function readImperativeCallContract(call: ts.CallExpression, operation: string): ImperativeCallContract | undefined {
  const args = call.arguments;
  if (operation === 'createViewportInstructions') {
    const open = { kind: 'open', reason: 'Check the options, parent path and child traversal arguments to createViewportInstructions.' } as const;
    if (args.length < 2 || args.length > 4 || args.some(ts.isSpreadElement) || !completeCall(call)) return open;
    const third = args[2] && unwrapExpression(args[2]);
    const fourth = args[3] && unwrapExpression(args[3]);
    if (!third) return { kind: 'tree', third: 'omitted', fourth: false };
    if (!fourth && third.kind === ts.SyntaxKind.TrueKeyword) return { kind: 'tree', third: 'true', fourth: false };
    if (fourth && fourth.kind !== ts.SyntaxKind.TrueKeyword) return open;
    if (third.kind !== ts.SyntaxKind.NullKeyword && (!ts.isStringLiteralLike(third) || third.isUnterminated)) return open;
    return { kind: 'tree', third: ts.isStringLiteralLike(third) && third.text ? 'path' : 'null-or-empty', fourth: !!fourth };
  }

  if (operation !== 'load' || args[1] == null) return;
  const options = unwrapExpression(args[1]);
  if (!ts.isObjectLiteralExpression(options) || !options.properties.some(field => field.name
    && readPropertyName(field.name) === 'transitionPlan')) return;
  const open = { kind: 'open', reason: 'Check transitionPlan and the complete options object on a second load of the same route.' } as const;
  if (args.length !== 2 || args.some(ts.isSpreadElement) || !completeCall(call)) return open;
  const names = new Set<string>();
  let override: ImperativeCallContract | undefined;
  for (const property of options.properties) {
    if (!isOptionAssignment(property)) return open;
    const name = readPropertyName(property.name);
    if (name == null || names.has(name)) return open;
    names.add(name);
    const value = unwrapExpression(property.initializer);
    if (name === 'queryParams' && literalQueryParams(value)) continue;
    if (name === 'context' && value.kind === ts.SyntaxKind.NullKeyword) continue;
    if (name !== 'transitionPlan' || !ts.isStringLiteralLike(value) || value.isUnterminated
      || (value.text !== 'none' && value.text !== 'replace' && value.text !== 'invoke-lifecycles')) return open;
    override = { kind: 'override', plan: value.text };
  }
  return override;
}

/** Published API observations, independent of destination or activation proof. */
export function imperativeContractObservation(
  input: ImperativeNavigationInput,
  options: Pick<RouterOptionsModel, 'activeProfile' | 'registrationProblem'>,
): { value: string } | string | null {
  const contract = input.callContract;
  if (!contract || input.ownership !== 'router' || input.kind !== 'imperative') return null;
  if (contract.kind === 'open') return contract.reason;
  if (input.receiverOverride) return 'Check which service supplies the inherited navigation call.';
  if (options.registrationProblem) return options.registrationProblem;
  const rules = routerInterpretation(publishedFrameworkTarget(options.activeProfile));
  if (!rules) return 'Verify the registered router version before relying on its published call signature.';
  if (input.receiver === 'IContextRouter' && !rules.contextRouter) return 'This router does not supply IContextRouter.';
  if (contract.kind === 'override') {
    // #2369 changed precedence, not availability. The option already existed
    // and still does not imply a particular route will activate.
    const action = !rules.contextRouter || contract.plan === 'none' ? 'skip replacement and lifecycle hooks'
      : contract.plan === 'replace' ? 'replace the component' : 'invoke lifecycle hooks without replacing the component';
    return { value: `load with transitionPlan "${contract.plan}": for the same component, path and route parameters, ${action}.` };
  }

  // #2355 inserted parentRoutePath before traverseChildren. A JavaScript
  // caller can still obtain an instruction tree with the wrong child paths.
  const { third, fourth } = contract;
  if (rules.eagerLoading) {
    if (third === 'omitted') return { value: 'createViewportInstructions: the typed API requires a parent path or null after options.' };
    if (third === 'true') return { value: 'createViewportInstructions: true in position 3 is not a parent path. Only true in position 4 requests child traversal.' };
    return { value: fourth
      ? 'createViewportInstructions: true after the parent path requests child traversal. The tree may be asynchronous.'
      : 'createViewportInstructions: parent path or null follows options. No child traversal requested.' };
  }
  if (third === 'omitted') return { value: 'createViewportInstructions: options may be last. No child traversal requested.' };
  if (third === 'true') return { value: 'createViewportInstructions: true after options requests child traversal. The tree may be asynchronous.' };
  const runtime = third === 'path' ? 'A nonempty string can trigger traversal in JavaScript.' : 'No child traversal requested.';
  return { value: `createViewportInstructions: no parent path slot. Only true is supported after options. ${runtime}` };
}
