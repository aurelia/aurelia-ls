import path from 'node:path';
import ts from 'typescript';

import { readPropertyName, unwrapExpression } from '../evaluation/ts-syntax.js';
import { FREEZE_PROFILE, publishedFrameworkTarget } from '../framework/versions.js';
import type { TypeSystemProject } from '../type-system/project.js';
import { canonicalTypeSystemPath, isTypeSystemPathAtOrUnder } from '../type-system/source-file-path.js';
import { literalQueryParams } from './imperative-context.js';
import { completeCall, isOptionAssignment } from './imperative-selection.js';
import type { ImperativeCallContract, ImperativeNavigationInput, ImperativeReceiver, InstructionOverloads } from './imperative-types.js';
import { routerInterpretation, type RouterInterpretation } from './interpretation.js';
import type { Placement } from './migration-context.js';
import type { RouterOptionsModel } from './model.js';

function flag(argument: ts.Expression | undefined): boolean | null | undefined {
  if (!argument) return undefined;
  const { kind } = unwrapExpression(argument);
  return kind === ts.SyntaxKind.TrueKeyword ? true : kind === ts.SyntaxKind.FalseKeyword ? false : null;
}

/** Record only the parts of an admitted call that discriminate public contracts.
 * Do not turn a successfully read option into a supported navigation argument. */
export function readImperativeCallContract(call: ts.CallExpression, operation: string): ImperativeCallContract | undefined {
  const args = call.arguments;
  if (operation === 'createViewportInstructions') {
    const open = { kind: 'open', reason: 'Check the options, parent path, traversal and lazy-resolution arguments to createViewportInstructions.' } as const;
    if (args.length < 2 || args.length > 5 || args.some(ts.isSpreadElement) || !completeCall(call)) return open;
    const third = args[2] && unwrapExpression(args[2]);
    if (!third) return { kind: 'tree', third: 'omitted' };
    if (args.length === 3 && third.kind === ts.SyntaxKind.TrueKeyword) return { kind: 'tree', third: 'true' };
    if (third.kind !== ts.SyntaxKind.NullKeyword && (!ts.isStringLiteralLike(third) || third.isUnterminated)) return open;
    const fourth = flag(args[3]);
    const fifth = flag(args[4]);
    if (fourth === null || fifth === null) return open;
    return { kind: 'tree', third: ts.isStringLiteralLike(third) && third.text ? 'path' : 'null-or-empty', fourth, fifth };
  }

  if (operation !== 'load' || args[1] == null) return;
  const options = unwrapExpression(args[1]);
  if (!ts.isObjectLiteralExpression(options)) return;
  const mentions = (name: string) => options.properties.some(field => field.name && readPropertyName(field.name) === name);
  const transition = mentions('transitionPlan');
  const state = mentions('state');
  if (!transition && !state) return;
  const open = {
    kind: 'open', state, transition,
    reason: state
      ? 'Check all load options, including the history strategy and state. Only a nonempty object of literal strings without the reserved au-nav-id key is reviewed.'
      : 'Check transitionPlan and the complete options object on a second load of the same route.',
  } as const;
  if (args.length !== 2 || args.some(ts.isSpreadElement) || !completeCall(call)) return open;
  const names = new Set<string>();
  let plan: LoadContract['plan'];
  let historyStrategy: LoadContract['historyStrategy'];
  for (const property of options.properties) {
    if (!isOptionAssignment(property)) return open;
    const name = readPropertyName(property.name);
    if (name == null || names.has(name)) return open;
    names.add(name);
    const value = unwrapExpression(property.initializer);
    if (name === 'queryParams' && literalQueryParams(value)) continue;
    if (name === 'context') continue; // Resolved against the service and owner by navigationContext.
    if (name === 'state') {
      const bag = literalQueryParams(value);
      if (!bag || !Object.keys(bag).length || Object.hasOwn(bag, 'au-nav-id')) return open;
      continue;
    }
    if (name === 'historyStrategy' && ts.isStringLiteralLike(value) && !value.isUnterminated
      && (value.text === 'none' || value.text === 'push' || value.text === 'replace')) {
      historyStrategy = value.text;
      continue;
    }
    if (name !== 'transitionPlan' || !ts.isStringLiteralLike(value) || value.isUnterminated
      || (value.text !== 'none' && value.text !== 'replace' && value.text !== 'invoke-lifecycles')) return open;
    plan = value.text;
  }
  return { kind: 'load', plan, historyStrategy, state: state ? true : undefined };
}

function named(type: ts.TypeNode, name: string): type is ts.TypeReferenceNode {
  return ts.isTypeReferenceNode(type) && ts.isIdentifier(type.typeName) && type.typeName.text === name;
}

function nullable(type: ts.TypeNode | undefined, predicate: (node: ts.TypeNode) => boolean): boolean {
  return type != null && ts.isUnionTypeNode(type) && type.types.length === 2 && type.types.some(predicate)
    && type.types.some(node => ts.isLiteralTypeNode(node) && node.literal.kind === ts.SyntaxKind.NullKeyword);
}

function navigationInstructions(type: ts.TypeNode | undefined): boolean {
  // Both the original array and the later readonly spelling occur in published declarations.
  return type != null && ts.isUnionTypeNode(type) && type.types.length === 2
    && type.types.some(node => named(node, 'NavigationInstruction'))
    && type.types.some(node => {
      const list = ts.isTypeOperatorNode(node) && node.operator === ts.SyntaxKind.ReadonlyKeyword ? node.type : node;
      return ts.isArrayTypeNode(list) && named(list.elementType, 'NavigationInstruction');
    });
}

/** An invalid authored call can still resolve a recovery signature. Read the
 * actual pair, not just that signature or the implementation's JS arity.
 * Inspect syntax so nullable parameters stay visible without strictNullChecks. */
export function declaredInstructionOverloads(
  types: TypeSystemProject, call: ts.CallExpression, receiver: ImperativeReceiver,
): InstructionOverloads | undefined {
  if (!receiver.routerManifest) return;
  const owner = types.forSourceFile(call.getSourceFile().fileName);
  const signatures = owner.readProgramTypeAtLocation(call.expression)?.getCallSignatures();
  if (signatures?.length !== 2) return;
  const root = canonicalTypeSystemPath(path.dirname(receiver.routerManifest));
  let base = 0;
  let overloads: InstructionOverloads | undefined;
  for (const signature of signatures) {
    const method = signature.getDeclaration();
    if (!method || !(ts.isMethodDeclaration(method) || ts.isMethodSignature(method))
      || method.questionToken || method.typeParameters || readPropertyName(method.name) !== 'createViewportInstructions'
      || !(ts.isClassDeclaration(method.parent) || ts.isInterfaceDeclaration(method.parent))
      || method.parent.name?.text !== receiver.receiver.slice(1)
      || !isTypeSystemPathAtOrUnder(canonicalTypeSystemPath(method.getSourceFile().fileName), root)) return;
    const args = method.parameters;
    if (args.some((arg, i) => arg.dotDotDotToken || (i !== 4 && arg.questionToken) || arg.initializer)
      || !navigationInstructions(args[0]?.type)
      || !nullable(args[1]?.type, type => named(type, 'INavigationOptions'))) return;
    const parent = nullable(args[2]?.type, type => type.kind === ts.SyntaxKind.StringKeyword);
    const count = parent ? 3 : 2;
    const last = args[count]?.type;
    const result = method.type;
    if (args.length === count && result && named(result, 'ViewportInstructionTree')) {
      base = count;
      continue;
    }
    if (!(result && ts.isUnionTypeNode(result) && result.types.length === 2
      && result.types.some(type => named(type, 'ViewportInstructionTree'))
      && result.types.some(type => named(type, 'Promise') && type.typeArguments?.length === 1
        && named(type.typeArguments[0]!, 'ViewportInstructionTree')))) return;
    if (args.length === count + 1 && last && ts.isLiteralTypeNode(last) && last.literal.kind === ts.SyntaxKind.TrueKeyword) {
      overloads = parent ? 'fourth-true' : 'third-true';
    } else if (parent && args.length === 5 && last?.kind === ts.SyntaxKind.BooleanKeyword
      && args[4]?.questionToken && args[4].type?.kind === ts.SyntaxKind.BooleanKeyword) {
      overloads = 'independent-flags';
    } else return;
  }
  return base === (overloads === 'third-true' ? 2 : 3) ? overloads : undefined;
}

type ContractOptions = Pick<RouterOptionsModel, 'activeProfile' | 'registrationProblem'>
  & Partial<Pick<RouterOptionsModel, 'historyStrategy' | 'linkOptionsClosed'>>;
type ContractResult = { value: string } | string;
interface ContractObservation {
  readonly rule: 'router.eager-loading' | 'router.context' | 'router.contextual-transition'
    | 'router.navigation-state' | 'router.reload-state';
  readonly result: ContractResult;
}

/** API observations, independent of destination or activation proof. A load
 * can both request a transition and supply state for its history entry. */
export function imperativeContractObservations(
  input: ImperativeNavigationInput,
  options: ContractOptions,
  installed = false,
  placement: Placement | null = null,
): readonly ContractObservation[] {
  const contract = input.callContract;
  if (!contract || input.ownership !== 'router' || input.kind !== 'imperative') return [];
  const rules = routerInterpretation(options.activeProfile);
  const problem = options.registrationProblem
    ?? (input.receiverOverride ? 'Check which service supplies the inherited navigation call.'
      : !rules ? 'Verify the registered router version before relying on its published call signature.'
      : input.receiver === 'IContextRouter' && !rules.contextRouter ? 'This router does not supply IContextRouter.'
      : contract.kind === 'open' ? contract.reason : null);
  if (input.operation === 'createViewportInstructions') {
    const frozen = options.activeProfile === FREEZE_PROFILE;
    const result = problem ?? (contract.kind === 'tree' && rules && (frozen || publishedFrameworkTarget(options.activeProfile))
      ? treeContract(contract, rules, frozen, installed)
      : 'Check the traversal and lazy-resolution overloads in this development profile.');
    return [{ rule: 'router.eager-loading', result }];
  }
  if (contract.kind === 'tree') return [];

  const rows: ContractObservation[] = [];
  const load = contract.kind === 'load' ? contract : null;
  const origin = load && loadOrigin(input, load.context, placement);
  if (load?.plan || (contract.kind === 'open' && contract.transition)) {
    rows.push({
      rule: origin === 'child' || (origin == null && input.receiver === 'IContextRouter')
        ? 'router.contextual-transition' : 'router.context',
      result: problem ?? (origin && rules && load?.plan
        ? transitionPlan(load.plan, origin, rules)
        : 'Check the starting context and transitionPlan for this navigation.'),
    });
  }
  if (contract.state) {
    if (problem || !origin || !rules || !load) {
      rows.push({ rule: 'router.navigation-state', result: problem ?? 'Verify the load and its navigation context before relying on history state.' });
    } else rows.push(...historyState(load, options, rules));
  }
  return rows;
}

type LoadContract = Extract<ImperativeCallContract, { kind: 'load' }>;

/** A placement supplies the context, not necessarily the effective origin.
 * Prefixes, query-only changes, and identity searches can change that origin. */
function loadOrigin(
  input: ImperativeNavigationInput, context: LoadContract['context'], placement: Placement | null,
): 'root' | 'child' | null {
  if (input.value.kind !== 'string' || context == null || context === 'unknown') return null;
  const target = input.value.value;
  if (context === 'root') return /^\/?[\w-]+(?:\/[\w-]+)*$/u.test(target) ? 'root' : null;
  if (!placement || input.ownerIdentity == null || !/^[\w-]+(?:\/[\w-]+)*$/u.test(target)) return null;
  // A free-standing service may be associated with the only app root for
  // service-level inspection. That does not identify a routed receiver.
  if (!placement.parent && placement.owner.component?.resolvedIdentityHandle !== input.ownerIdentity) return null;
  const start = context === 'parent' ? placement.parent : placement;
  return start?.parent ? 'child' : 'root';
}

function transitionPlan(plan: NonNullable<LoadContract['plan']>, origin: 'root' | 'child', rules: RouterInterpretation) {
  if (origin === 'child') {
    // #2589: before the fix a cloned route tree kept its previous options.
    const effect = rules.contextualTransition
      ? 'the call uses its own plan for the named components, not for ancestors or sibling viewports.'
      : 'the previous plan can override this call and reach ancestors or siblings. An earlier replace can cause AUR3352.';
    return { value: `Child-context load with transitionPlan "${plan}": ${effect}` };
  }
  // #2369 changed precedence, not availability. The option already existed
  // and still does not imply a particular route will activate.
  const action = !rules.contextRouter || plan === 'none' ? 'skip replacement and lifecycle hooks'
    : plan === 'replace' ? 'replace the component' : 'invoke lifecycle hooks without replacing the component';
  return { value: `load with transitionPlan "${plan}": for the same component, path and route parameters, ${action}.` };
}

function historyState(load: LoadContract, options: ContractOptions, rules: RouterInterpretation): ContractObservation[] {
  const configured = options.linkOptionsClosed ? options.historyStrategy : null;
  const strategy = load.historyStrategy ?? configured;
  if (strategy === 'none') return [{ rule: 'router.navigation-state', result: {
    value: 'historyStrategy "none": this load writes no browser history entry or state.',
  } }];
  if (strategy !== 'push' && strategy !== 'replace') return [{
    rule: 'router.navigation-state', result: 'Check the effective history strategy before relying on the state option.',
  }];
  // #2591: writing a history entry and retaining its data during startup
  // are independent. In particular the two historical snapshots only write.
  const write = rules.navigationState ? 'copies the state option alongside au-nav-id'
    : 'ignores the state option and stores only au-nav-id';
  const rows: ContractObservation[] = [{
    rule: 'router.navigation-state',
    result: { value: `On a successful direct load, the browser history ${strategy} ${write}. State is not in the URL.` },
  }];
  if (configured !== 'push' && configured !== 'replace') {
    rows.push({ rule: 'router.reload-state', result: 'Check the startup history strategy separately from this call’s history write.' });
  } else {
    const reload = rules.reloadState
      ? 'keeps the data and reports it in NavigationStartEvent.managedState'
      : 'replaces the data with just a new au-nav-id';
    rows.push({ rule: 'router.reload-state', result: {
      value: `When reloading a browser entry that already carries managed data, normal router startup ${reload}.`,
    } });
  }
  return rows;
}

function treeContract(
  contract: Extract<ImperativeCallContract, { kind: 'tree' }>, rules: RouterInterpretation, frozen: boolean, installed: boolean,
): ContractResult {
  // #2355 inserted parentRoutePath before traverseChildren. A JavaScript
  // caller can still obtain an instruction tree with the wrong child paths.
  const expected = frozen ? 'independent-flags' : rules.eagerLoading ? 'fourth-true' : 'third-true';
  if (installed && contract.declaredOverloads !== expected) {
    return 'The resolved createViewportInstructions overloads do not confirm the registered router version. Check the installed declarations and traversal argument.';
  }
  const { third, fourth, fifth } = contract;
  if (rules.eagerLoading) {
    if (third === 'omitted') return { value: 'createViewportInstructions: the typed API requires a parent path or null after options.' };
    if (third === 'true') return { value: 'createViewportInstructions: true in position 3 is not a parent path. Only true in position 4 requests child traversal.' };
    // At the freeze, traversal for generation and waiting for route
    // discovery are separate. If omitted, resolveLazyRoutes follows
    // traverseChildren. Neither flag says a specific module will load.
    if (fourth === false || fifth !== undefined) {
      if (!frozen) return { value: 'createViewportInstructions: the typed API accepts only true in position 4 and has no fifth argument.' };
      const traversal = fourth ? 'child traversal requested' : 'no child traversal requested';
      const waiting = (fifth ?? fourth) ? 'may wait for lazy route discovery' : 'no waiting for lazy route discovery requested';
      return { value: `createViewportInstructions: ${traversal}; ${waiting}.` };
    }
    return { value: fourth
      ? 'createViewportInstructions: true after the parent path requests child traversal. The tree may be asynchronous.'
      : 'createViewportInstructions: parent path or null follows options. No child traversal requested.' };
  }
  if (third === 'omitted') return { value: 'createViewportInstructions: options may be last. No child traversal requested.' };
  if (third === 'true') return { value: 'createViewportInstructions: true after options requests child traversal. The tree may be asynchronous.' };
  const runtime = third === 'path' ? 'A nonempty string can trigger traversal in JavaScript.' : 'No child traversal requested.';
  return { value: `createViewportInstructions: no parent path slot. Only true is supported after options. ${runtime}` };
}
