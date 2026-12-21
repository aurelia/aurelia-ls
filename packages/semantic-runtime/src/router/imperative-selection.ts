import ts from 'typescript';

import { readPropertyName, unwrapExpression } from '../evaluation/ts-syntax.js';
import type { ImperativeReceiver } from './imperative-types.js';
import { parameterCandidates } from './parameter-syntax.js';
import { hookCandidates } from './lifecycle-parameter-syntax.js';

const routerMethods = new Set(['load', 'generatePath', 'isActive', 'createViewportInstructions']);
const contextMethods = new Set(['generateRelativePath', 'generateRootedPath', 'createViewportInstructions']);
const methodText = new RegExp('\\b(?:' + [...routerMethods, ...contextMethods].join('|') + ')\\b');

export function isNavigationMethod(name: string, receiver?: ImperativeReceiver['receiver']): boolean {
  if (receiver == null) return routerMethods.has(name) || contextMethods.has(name);
  return (receiver === 'IRouteContext' ? contextMethods : routerMethods).has(name);
}

/** The parser can recover a perfectly shaped options bag from a missing comma. Error flags on its
 * children need not have reached the parent. Use existing parse locations only, not diagnostics for the program. */
export function completeCall(call: ts.CallExpression, source = call.getSourceFile()): boolean {
  if (call.flags & (ts.NodeFlags.ThisNodeHasError | ts.NodeFlags.ThisNodeOrAnySubNodesHasError)) return false;
  const file: ts.SourceFile & { readonly parseDiagnostics?: readonly ts.DiagnosticWithLocation[] } = source;
  if (file.parseDiagnostics == null) return false;
  const start = call.getStart(file);
  return !file.parseDiagnostics.some(error => error.start >= start && error.start <= call.end);
}

/** TS can recover invalid optional properties and destructuring defaults as ordinary object fields
 * without a parse diagnostic. Do not select or interpret those as instruction or context evidence. */
export function isNavigationDataField(
  field: ts.ObjectLiteralElementLike,
): field is ts.PropertyAssignment | ts.ShorthandPropertyAssignment {
  return (ts.isPropertyAssignment(field) || ts.isShorthandPropertyAssignment(field) && !field.objectAssignmentInitializer)
    && !('questionToken' in field && field.questionToken != null)
    && !('exclamationToken' in field && field.exclamationToken != null)
    && !('modifiers' in field && field.modifiers != null);
}

export function isOptionAssignment(field: ts.ObjectLiteralElementLike): field is ts.PropertyAssignment {
  return ts.isPropertyAssignment(field) && isNavigationDataField(field);
}

type Span = { readonly start: number; readonly end: number };

/** Exactly one local target. A spread, computed key or second target might replace or invalidate it.
 * Never descend into children, viewport, parameters, navigation options or a referenced declaration. */
function instructionTarget(object: ts.ObjectLiteralExpression): ts.Expression | null {
  let target: ts.Expression | null = null;
  for (const field of object.properties) {
    if (!isNavigationDataField(field)) return null;
    const key = ts.isComputedPropertyName(field.name) && ts.isStringLiteralLike(field.name.expression)
      ? field.name.expression.text : readPropertyName(field.name);
    if (key == null || key === '__proto__') return null;
    if (key !== 'component' && key !== 'path' && key !== 'route') continue;
    if (target != null) return null;
    target = ts.isPropertyAssignment(field) ? unwrapExpression(field.initializer) : field.name;
  }
  return target;
}

/** One half-open, raw UTF-16 range shared by the cheap syntax filter and the confirmed semantic call.
 * The larger argument is still the migration site. This token is not an edit or a route resolution. */
export function imperativeNavigationToken(call: ts.CallExpression, file = call.getSourceFile()): Span | null {
  const method = unwrapExpression(call.expression);
  const name = ts.isPropertyAccessExpression(method) ? method.name.text
    : ts.isElementAccessExpression(method) && ts.isStringLiteralLike(method.argumentExpression)
      ? method.argumentExpression.text : null;
  const first = call.arguments[0];
  if (!name || !isNavigationMethod(name) || !first || !completeCall(call, file) || file.text[call.end - 1] !== ')') return null;
  const argument = unwrapExpression(first);
  const target = ts.isObjectLiteralExpression(argument) ? instructionTarget(argument) : argument;
  if (target == null) return null;
  if (ts.isTemplateExpression(target)) {
    // Hover the literal head, not an identifier, function call or comment in an interpolation.
    const start = target.head.getStart(file);
    const end = target.head.end - 2;
    return end > start + 1 ? { start, end } : null;
  }
  const token = ts.isPropertyAccessExpression(target) ? target.name
    : ts.isElementAccessExpression(target) && ts.isStringLiteralLike(target.argumentExpression)
      ? target.argumentExpression : target;
  if (!ts.isIdentifier(token) && !(ts.isStringLiteralLike(token) && !token.isUnterminated)) return null;
  const start = token.getStart(file);
  return token.end > start ? { start, end: token.end } : null;
}

interface CandidateSpans {
  readonly filePath: string;
  readonly text: string;
  readonly spans: readonly Span[];
}

// No AST, project or service is retained. The most recent text can disappear under memory pressure.
let last: WeakRef<CandidateSpans> | undefined;

/** Syntax only: a local namesake may pass here. The project still has to prove the receiver and owner. */
export function maybeImperativeNavigationTarget(filePath: string, text: string, offset: number): boolean {
  if (!Number.isInteger(offset) || offset < 0 || offset >= text.length || !/\.(?:[cm]?[jt]s|[jt]sx)$/i.test(filePath)) return false;
  let candidates = last?.deref();
  if (candidates?.filePath !== filePath || candidates.text !== text) {
    const spans: Span[] = [];
    // Escaped identifiers and bracketed string keys need the parser's decoded method name.
    const escaped = /\\[ux]/.test(text);
    const navigation = methodText.test(text) || escaped;
    const parameters = text.includes('getRouteParameters') || escaped;
    const hooks = /\b(?:loading|canLoad)\b/.test(text) || escaped;
    if (navigation || parameters || hooks) {
      const file = ts.createSourceFile(filePath, text, ts.ScriptTarget.Latest, hooks);
      const call = (node: ts.CallExpression) => {
        const token = imperativeNavigationToken(node, file);
        if (token) spans.push(token);
      };
      const token = (node: ts.Node) => spans.push({ start: node.getStart(file), end: node.end });
      const hook = (node: ts.ClassLikeDeclarationBase) => hookCandidates(node, token);
      if (!file.isDeclarationFile) {
        if (parameters) parameterCandidates(file, (_node, key) => token(key), navigation ? call : undefined,
          undefined, hooks ? hook : undefined);
        else {
          const visit = (node: ts.Node): void => {
            if (navigation && ts.isCallExpression(node)) call(node);
            if (hooks && ts.isClassLike(node)) hook(node);
            ts.forEachChild(node, visit);
          };
          visit(file);
        }
      }
    }
    candidates = { filePath, text, spans };
    last = new WeakRef(candidates);
  }
  return candidates.spans.some(span => span.start <= offset && offset < span.end);
}
