import ts from 'typescript';
import { resolveValueAlias } from '../evaluation/import-bindings.js';
import { unwrapExpression } from '../evaluation/ts-syntax.js';
import { checkerValueImportName } from '../type-system/checker-node-helpers.js';
import type { TypeSystemProject } from '../type-system/project.js';
import { AURELIA_OBSERVABLE_DECORATOR_MODULES } from './observable-decorator-recognition.js';

const watchModules = new Set(['aurelia', '@aurelia/runtime-html']);
type Notification = 'watch' | 'observable' | 'computed' | 'astTrack';
type DecoratorKind = Notification | `wrapped-${Notification}` | 'open' | 'other' | null;

/** Keep the value import's identity through a barrel. A local decorator
 * spelled watch or observable does not create an Aurelia rename edge. */
export function notificationDecorator(
  project: TypeSystemProject,
  expression: ts.Expression,
): DecoratorKind {
  const { checker } = project;
  const seen = new Set<ts.Symbol>();
  let node = project.readProgramNode(unwrapExpression(expression));
  let open = false;
  let wrapped = false;
  function classify(kind: Notification): DecoratorKind {
    if (open) return 'open';
    return wrapped ? `wrapped-${kind}` : kind;
  }
  while (node && (ts.isIdentifier(node) || ts.isPropertyAccessExpression(node))) {
    const fromHtml = checkerValueImportName(node, checker, watchModules);
    const fromRuntime = checkerValueImportName(node, checker, AURELIA_OBSERVABLE_DECORATOR_MODULES);
    if (fromHtml === 'watch') return classify('watch');
    if (fromRuntime === 'observable' || fromRuntime === 'computed' || fromRuntime === 'astTrack') return classify(fromRuntime);
    if (fromHtml || fromRuntime) return 'other';

    const binding = project.readProgramSymbolAtLocation(ts.isPropertyAccessExpression(node) ? node.name : node);
    const target = resolveValueAlias(checker, binding);
    if (!target?.declarations?.length || seen.has(target)) return null;
    seen.add(target);
    if (target !== binding || ts.isPropertyAccessExpression(node)) {
      for (const specifier of watchModules) {
        if (project.readProgramExportedSymbol(specifier, 'watch') === target) return classify('watch');
      }
      for (const specifier of AURELIA_OBSERVABLE_DECORATOR_MODULES) {
        for (const name of ['observable', 'computed', 'astTrack'] as const) {
          if (project.readProgramExportedSymbol(specifier, name) === target) return classify(name);
        }
      }
    }

    // A JS barrel may bind a value instead of re-exporting an import alias.
    // Only an immutable value alias can preserve decorator identity.
    const value = target.valueDeclaration;
    if (!value) return 'other';
    let fn: DecoratorFunction;
    if (ts.isFunctionDeclaration(value)) {
      if (!value.body) return 'other';
      fn = value;
    } else {
      if (!ts.isVariableDeclaration(value) || !ts.isIdentifier(value.name)
        || !value.initializer || !ts.isVariableDeclarationList(value.parent)) return 'other';
      open ||= !(value.parent.flags & ts.NodeFlags.Const);
      node = unwrapExpression(value.initializer);
      if (!ts.isArrowFunction(node) && !ts.isFunctionExpression(node)) continue;
      if (open) return 'open';
      fn = node;
    }
    // A direct call is evidence of a possible notification, never permission
    // to edit the wrapper's input. Resolve its callee through the same symbols
    // (and cycle guard) as the decorator, not through its spelling.
    const call = singleExpression(fn);
    if (!call || !ts.isCallExpression(call)) {
      if (ts.isFunctionDeclaration(fn) || inertFunction(fn)) return 'other';
      return null;
    }
    open ||= !forwardsArguments(fn, call);
    wrapped = true;
    node = unwrapExpression(call.expression);
  }
  return null;
}

type DecoratorFunction = ts.ArrowFunction | ts.FunctionExpression | ts.FunctionDeclaration;

/** A decorator can install behavior without returning the result of its call. */
function singleExpression(fn: DecoratorFunction): ts.Expression | null {
  const { body } = fn;
  if (!body) return null;
  if (!ts.isBlock(body)) return unwrapExpression(body);
  const only = body.statements.length === 1 && body.statements[0];
  if (!only || !(ts.isReturnStatement(only) || ts.isExpressionStatement(only))) return null;
  return only.expression ? unwrapExpression(only.expression) : null;
}

function forwardsArguments(fn: DecoratorFunction, call: ts.CallExpression): boolean {
  return fn.parameters.length > 0 && fn.parameters.length === call.arguments.length && fn.parameters.every((param, i) => {
    const arg = call.arguments[i]!;
    if (param.initializer || !ts.isIdentifier(param.name) || !!param.dotDotDotToken !== ts.isSpreadElement(arg)) return false;
    const value = unwrapExpression(ts.isSpreadElement(arg) ? arg.expression : arg);
    return ts.isIdentifier(value) && value.text === param.name.text;
  });
}

/** Empty decorator or factory returning an empty decorator. No evaluation. */
function inertFunction(fn: DecoratorFunction): boolean {
  if (fn.parameters.some(parameter => parameter.initializer || !ts.isIdentifier(parameter.name))) return false;
  if (fn.body && ts.isBlock(fn.body) && fn.body.statements.length === 0) return true;
  const returned = singleExpression(fn);
  return !!returned && (ts.isArrowFunction(returned) || ts.isFunctionExpression(returned)) && inertFunction(returned);
}
