import ts from 'typescript';

import type { AureliaAppWorldProjectEmission } from '../configuration/app-world-project-pass.js';
import { DefaultStaticEvaluationGuardrails } from '../evaluation/policy.js';
import { hasStaticModifier, readPropertyName, unwrapExpression } from '../evaluation/ts-syntax.js';
import { canonicalTypeSystemPath } from '../type-system/source-file-path.js';
import type { ImperativeNavigationInput, ImperativeOwner, ImperativeReceiver } from './imperative-types.js';
import { constantExpression } from './imperative-values.js';

type Context = ImperativeNavigationInput['context'];
type ContextProof = Pick<ImperativeNavigationInput, 'context' | 'reason' | 'needsHydratedContext' | 'kernelManifest' | 'queryParams' | 'serviceMembers'>;
type ReadReceiver = (receiver: ts.Expression) => ImperativeReceiver | null;

/** The parser can recover a perfectly shaped options bag from a missing
 * comma. Error flags on its children need not have reached the parent.
 * Use existing parse locations only, not diagnostics for the program. */
export function completeCall(call: ts.CallExpression): boolean {
  // A missing ')' may be reported at the next token, beyond the call's end.
  if (call.flags & (ts.NodeFlags.ThisNodeHasError | ts.NodeFlags.ThisNodeOrAnySubNodesHasError)) return false;
  const file: ts.SourceFile & { readonly parseDiagnostics?: readonly ts.DiagnosticWithLocation[] } = call.getSourceFile();
  if (file.parseDiagnostics == null) return false;
  const start = call.getStart(file);
  return !file.parseDiagnostics.some(error => error.start >= start && error.start <= call.end);
}

/** TS can recover a property like `transitionPlan?: 'replace'` as a
 * PropertyAssignment and defer its grammar error past parseDiagnostics. */
export function isOptionAssignment(field: ts.ObjectLiteralElementLike): field is ts.PropertyAssignment {
  return ts.isPropertyAssignment(field)
    && !('questionToken' in field && field.questionToken != null)
    && !('exclamationToken' in field && field.exclamationToken != null)
    && !('modifiers' in field && field.modifiers != null);
}

/** Only direct data properties. Do not evaluate getters or guess the
 * runtime contents of an alias from a type or initializer. */
export function literalQueryParams(expression: ts.Expression): Readonly<Record<string, string>> | null {
  const node = unwrapExpression(expression);
  if (!ts.isObjectLiteralExpression(node) || node.properties.length > DefaultStaticEvaluationGuardrails.maxStatements
    || node.flags & (ts.NodeFlags.ThisNodeHasError | ts.NodeFlags.ThisNodeOrAnySubNodesHasError)) return null;
  const fields = new Map<string, string>();
  for (const field of node.properties) {
    if (!isOptionAssignment(field)) return null;
    const name = readPropertyName(field.name);
    const value = unwrapExpression(field.initializer);
    if (name == null || name === '__proto__' || fields.has(name) || !ts.isStringLiteralLike(value) || value.isUnterminated) return null;
    fields.set(name, value.text);
  }
  // The router enumerates an object, not the source: integer keys come first.
  return Object.fromEntries(fields);
}

/** Router.load and ContextRouter.load do not agree on an omitted context.
 * ContextRouter spreads options AFTER the injected context, so an own null or
 * undefined property resets to root. RouteContext itself defaults to this. */
export function navigationContext(
  app: AureliaAppWorldProjectEmission,
  call: ts.CallExpression,
  operation: string,
  receiver: ImperativeReceiver,
  owner: ImperativeOwner,
  readReceiver: ReadReceiver,
  contractOnly = false,
): ContextProof {
  const local = receiver.receiver !== 'IRouter';
  const base: Context = receiver.context ?? (local ? 'owner' : 'root');
  const argumentsList = call.arguments;
  const needsHydratedContext = local && !receiver.deferred ? true : undefined;
  const known = (context: Context, eager = false): ContextProof => ({
    context, reason: null, needsHydratedContext: eager ? true : needsHydratedContext,
  });
  const unknown = (reason: string): ContextProof => ({ context: 'unknown', reason });
  if (local && receiver.contract) {
    return unknown('A contextual router supplied by the caller does not establish this component’s injection context.');
  }
  if (argumentsList.some(ts.isSpreadElement)) return unknown('A spread can change the instruction or navigation options.');
  if (operation === 'createViewportInstructions') {
    // Older APIs don't share the parent-path/traversal argument order.
    if (argumentsList.length > 3 || (argumentsList[2] != null && !isNullish(app, argumentsList[2]))) {
      return unknown('Instruction creation depends on the parent path, traversal or lazy-route arguments.');
    }
  } else if (argumentsList.length > (operation === 'load' || !local ? 2 : 1)) {
    return unknown('Additional arguments do not have a supported interpretation for this router overload.');
  }
  const second = argumentsList[1];
  if (second == null) return known(base);
  if (operation === 'load' || operation === 'createViewportInstructions') {
    if (isNullish(app, second)) return known(base);
    const options = constantExpression(app, second);
    if (options == null || !ts.isObjectLiteralExpression(options)) {
      return unknown('Navigation options can supply a different context, query, fragment or history policy.');
    }
    let explicit: ts.Expression | null = null;
    let queryParams: ImperativeNavigationInput['queryParams'];
    for (const property of options.properties) {
      if (isOptionAssignment(property) || ts.isShorthandPropertyAssignment(property)) {
        const name = readPropertyName(property.name);
        // A separate call-contract read has already validated these fields.
        // It must not turn them into a supported URL, click or edit proof.
        if (contractOnly && operation === 'load'
          && (name === 'transitionPlan' || name === 'state' || name === 'historyStrategy')) continue;
        if (name === 'context' && explicit == null) {
          explicit = ts.isPropertyAssignment(property) ? property.initializer : property.name;
          continue;
        }
        if (name === 'queryParams' && operation === 'load') {
          if (!completeCall(call)) return unknown('Finish the load call and queryParams syntax before reviewing its URL.');
          const values = queryParams == null && options === unwrapExpression(second) && ts.isPropertyAssignment(property)
            ? literalQueryParams(property.initializer) : null;
          if (!values) return unknown('Check queryParams at runtime. Only one direct object of literal string values is reviewed.');
          queryParams = values;
          continue;
        }
      }
      return unknown('Check additional, computed or spread navigation options and their effects on the address and history.');
    }
    const proof = explicit == null ? known(base)
      : isNullish(app, explicit) ? known(receiver.receiver === 'IRouteContext' ? base : 'root') : contextArgument(explicit);
    return queryParams == null ? proof : { ...proof, queryParams };
  }
  // IRouter.generatePath and IRouter.isActive take a context directly, not an options bag.
  return isNullish(app, second) ? known('root') : contextArgument(second);

  function contextArgument(argument: ts.Expression): ContextProof {
    let source = constantExpression(app, argument) ?? unwrapExpression(argument);
    if (ts.isBinaryExpression(source) && source.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken
      && isNullish(app, source.right)) source = unwrapExpression(source.left);
    if (source.kind === ts.SyntaxKind.ThisKeyword) {
      if (receiver.receiver === 'IRouteContext') return unknown('RouteContext instruction creation requires a route context.');
      return owner.ownerIdentity != null && hasLexicalComponentThis(source)
        ? known('owner') : unknown('This callback or service does not establish a component routing context.');
    }
    const proof = readRouteContext(source, readReceiver);
    if (proof == null || proof.reason != null || proof.contract) {
      return unknown(proof?.reason ?? 'The supplied context could not be tied to a route placement.');
    }
    if (proof.routerManifest == null || receiver.routerManifest == null
      || canonicalTypeSystemPath(proof.routerManifest) !== canonicalTypeSystemPath(receiver.routerManifest)) {
      return unknown('The context and router do not have a verified shared package instance.');
    }
    if (proof.kernelManifest != null && receiver.kernelManifest != null
      && canonicalTypeSystemPath(proof.kernelManifest) !== canonicalTypeSystemPath(receiver.kernelManifest)) {
      return unknown('The context and router were resolved through different kernel instances.');
    }
    return {
      ...known(proof.context ?? 'owner', !proof.deferred), serviceMembers: proof.serviceMembers,
      kernelManifest: proof.kernelManifest ?? receiver.kernelManifest,
    };
  }
}

function readRouteContext(source: ts.Expression, readReceiver: ReadReceiver): ImperativeReceiver | null {
  const direct = readReceiver(source);
  if (direct?.receiver === 'IRouteContext') return direct;
  if (!ts.isPropertyAccessExpression(source) || (source.name.text !== 'root' && source.name.text !== 'parent')) return null;
  const parent = readReceiver(source.expression);
  if (parent?.receiver !== 'IRouteContext' || (source.name.text === 'parent' && parent.context != null)) return null;
  return { ...parent, context: source.name.text };
}

function isNullish(app: AureliaAppWorldProjectEmission, expression: ts.Expression): boolean {
  const node = constantExpression(app, expression) ?? unwrapExpression(expression);
  if (node.kind === ts.SyntaxKind.NullKeyword) return true;
  if (!ts.isIdentifier(node) || node.text !== 'undefined') return false;
  const types = app.typeSystem.forSourceFile(node.getSourceFile().fileName);
  return !types.readProgramSymbolAtLocation(node)?.declarations?.length;
}

/** An ordinary callback or a static member breaks the lexical owner of this. */
export function hasLexicalComponentThis(source: ts.Node): boolean {
  for (let node = source.parent; node != null; node = node.parent) {
    if (ts.isClassElement(node) && ts.isClassLike(node.parent)) return !hasStaticModifier(node);
    if (ts.isFunctionLike(node) && !ts.isArrowFunction(node)) return false;
  }
  return false;
}
