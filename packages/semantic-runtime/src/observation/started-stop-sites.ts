import path from 'node:path';
import ts from 'typescript';

import { isNestedExecutionBoundary, readEffectiveObjectProperty, unwrapExpression } from '../evaluation/ts-syntax.js';
import {
  CANDIDATE_PROFILE, isRouterRedesignProfile, type SemanticFrameworkObservation,
  type SemanticFrameworkProfile, type SemanticFrameworkSelection,
} from '../framework/versions.js';
import { checkerLocalSymbol } from '../type-system/checker-node-helpers.js';
import { canonicalTypeSystemPath, isDefaultLibrarySourceFile } from '../type-system/source-file-path.js';
import { aureliaInstanceImport, hasRuntimeHtmlOwner } from './aurelia-instance.js';
import { observeRule } from './release-observation.js';

type Handler = ts.ArrowFunction | ts.FunctionExpression;
interface Application {
  host: ts.Symbol;
  source: ts.StringLiteralLike;
  instance?: ts.Symbol;
  configured?: ts.Symbol;
}

function platformMember(node: ts.Node, checker: ts.TypeChecker): boolean {
  const declarations = checkerLocalSymbol(checker, node)?.declarations;
  return !!declarations?.length && declarations.every(declaration =>
    isDefaultLibrarySourceFile(canonicalTypeSystemPath(declaration.getSourceFile().fileName)));
}

function local(value: ts.Expression, checker: ts.TypeChecker): ts.Symbol | undefined {
  const name = unwrapExpression(value);
  if (!ts.isIdentifier(name)) return;
  const symbol = ts.isShorthandPropertyAssignment(name.parent)
    ? checker.getShorthandAssignmentValueSymbol(name.parent) : checkerLocalSymbol(checker, name);
  const declaration = symbol?.valueDeclaration;
  if (declaration && ts.isVariableDeclaration(declaration) && declaration.initializer
    && (declaration.parent.flags & ts.NodeFlags.Const)) return symbol;
}

function hostIdentity(value: ts.Expression, checker: ts.TypeChecker): ts.Symbol | undefined {
  const host = unwrapExpression(value);
  if (ts.isPropertyAccessExpression(host) && host.name.text === 'body' && ts.isIdentifier(host.expression)
    && host.expression.text === 'document' && platformMember(host.expression, checker)) {
    return checkerLocalSymbol(checker, host.name);
  }
  return local(host, checker);
}

function application(call: ts.CallExpression, receiver: ts.Expression, checker: ts.TypeChecker): Application | undefined {
  const config = call.arguments[0] && unwrapExpression(call.arguments[0]);
  if (!config || !ts.isObjectLiteralExpression(config)) return;
  const source = aureliaInstanceImport(receiver, checker, true);
  if (!source) return;
  const element = readEffectiveObjectProperty(config, 'host');
  const host = element && hostIdentity(element, checker);
  if (!host) return;
  const declaration = ts.findAncestor(call, ts.isVariableDeclaration);
  return {
    source, host,
    // app() returns the instance. The static facade is not itself that instance.
    instance: aureliaInstanceImport(receiver, checker) ? local(receiver, checker) : undefined,
    configured: declaration?.initializer && unwrapExpression(declaration.initializer) === call
      && ts.isIdentifier(declaration.name) ? local(declaration.name, checker) : undefined,
  };
}

function inlineHandler(arg: ts.Expression | undefined): Handler | undefined {
  const value = arg && unwrapExpression(arg);
  if (value && (ts.isArrowFunction(value) || ts.isFunctionExpression(value)) && !value.asteriskToken) return value;
}

/** Only the listener's initial execution and one directly posted microtask
 * have timing evidence. A listener-local callback may be used for both.
 * Don't follow arbitrary closures or cross an await. */
function listenerStops(handler: Handler, app: Application, checker: ts.TypeChecker): Set<ts.MemberName> {
  const stops = new Set<ts.MemberName>();
  const event = handler.parameters[0]?.name;
  const parameter = event && ts.isIdentifier(event) && checkerLocalSymbol(checker, event);
  function scan(body: ts.Node, nested: boolean): void {
    let suspended = false;
    function inspect(node: ts.Node): void {
      if (suspended || isNestedExecutionBoundary(node)) return;
      ts.forEachChild(node, inspect);
      if (ts.isAwaitExpression(node)) suspended = true;
      if (suspended || !ts.isCallExpression(node)) return;
      const method = unwrapExpression(node.expression);
      if (!nested && ts.isIdentifier(method)) {
        const queued = method.text === 'queueMicrotask' && platformMember(method, checker);
        const target = queued ? node.arguments[0] : method;
        const localFn = target && local(target, checker)?.valueDeclaration;
        const callback = localFn && ts.isVariableDeclaration(localFn) && ts.findAncestor(localFn, ts.isFunctionLike) === handler
          ? inlineHandler(localFn.initializer) : queued ? inlineHandler(target) : undefined;
        if (callback) scan(callback.body, true);
      }
      if (!ts.isPropertyAccessExpression(method) || method.name.text !== 'stop') return;
      const receiver = unwrapExpression(method.expression);
      const instance = local(receiver, checker);
      if (instance && (instance === app.instance || instance === app.configured)) stops.add(method.name);
      if (parameter && ts.isPropertyAccessExpression(receiver) && receiver.name.text === 'detail'
        && checkerLocalSymbol(checker, unwrapExpression(receiver.expression)) === parameter) stops.add(method.name);
    }
    inspect(body);
  }
  scan(handler.body, false);
  return stops;
}

/** Match a listener to its host, not just an event name or an Aurelia type.
 * An authored request does not establish that startup is asynchronous, that
 * the event fires, or that no other code has already requested shutdown. */
export function startedStopSites(
  rootDir: string, file: ts.SourceFile, checker: ts.TypeChecker,
  framework: SemanticFrameworkSelection, base: SemanticFrameworkProfile,
): SemanticFrameworkObservation[] {
  const rule = framework.rules.find(row => row.id === 'stop-from-started');
  if (!rule) return [];
  const apps: Application[] = [];
  const listeners: { host: ts.Symbol; handler: Handler }[] = [];
  function visit(node: ts.Node): void {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const { name, expression } = node.expression;
      if (name.text === 'app') {
        const app = application(node, expression, checker);
        if (app) apps.push(app);
      } else if (name.text === 'addEventListener') {
        const event = node.arguments[0];
        if (event && ts.isStringLiteralLike(event) && event.text === 'au-started' && platformMember(name, checker)) {
          const host = hostIdentity(expression, checker);
          const handler = inlineHandler(node.arguments[1]);
          if (host && handler) listeners.push({ host, handler });
        }
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(file);

  const readings: SemanticFrameworkObservation[] = [];
  // RCs also honor this stop, but can begin teardown before start settles.
  const profile = isRouterRedesignProfile(framework.profile) ? base : framework.profile;
  const queued = profile === CANDIDATE_PROFILE;
  const filePath = path.resolve(rootDir, file.fileName);
  for (const { host, handler } of listeners) {
    const matches = apps.filter(app => app.host === host);
    const [app] = matches;
    if (!app || matches.length !== 1) continue;
    const open = rule.basis === 'installed' && !hasRuntimeHtmlOwner(app.source, framework)
      ? 'Check which runtime-html implementation owns this application before relying on stop timing.' : undefined;
    for (const method of listenerStops(handler, app, checker)) {
      const row = observeRule({ filePath, start: method.getStart(), end: method.end }, rule,
        'During asynchronous startup, a first stop from au-started can remain pending and leave the app mounted.',
        queued ? 'During asynchronous startup, a first stop from au-started queues teardown after start succeeds.'
          : 'During asynchronous startup, a first stop from au-started can begin teardown before start settles.', open);
      readings.push(row.state === 'known' && queued ? { ...row, value: 'queued-stop' } : row);
    }
  }
  return readings;
}
