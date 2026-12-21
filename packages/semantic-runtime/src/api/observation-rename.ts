import ts from 'typescript';
import type { AureliaAppWorldProjectEmission } from '../configuration/app-world-project-pass.js';
import { DiClassDependencyProjectView } from '../di/class-dependency-plan.js';
import { resolveValueAlias } from '../evaluation/import-bindings.js';
import { readPropertyName, unwrapExpression } from '../evaluation/ts-syntax.js';
import { ExpressionParser } from '../expression/expression-parser.js';
import { ExpressionParseResultKind } from '../expression/parse-result-algebra.js';
import { serviceProviderContradicted } from '../framework/service-provider.js';
import { closedObservationOptions } from '../observation/rc-observation-authority.js';
import { expressionCreatesObservationRoot, parameterIsInjectedObservation } from '../observation/runtime-effect-materializer.js';
import { checkerLocalSymbol, checkerValueImportName } from '../type-system/checker-node-helpers.js';
import type { TypeSystemProject } from '../type-system/project.js';
import type { TypeSystemRelatedMemberFamily } from '../type-system/related-member-symbols.js';
import { typeSystemSourcePathIndex } from '../type-system/source-path-index.js';
import {
  dependencyClassOwners, dependencyKeyValues, memberDependencyOwner, visitDependencyExpression, visitDependencySelector,
  type DependencyOccurrence, type DependencyOwner,
} from './dependency-occurrence.js';
import { sourceReferenceForProjectTsNode, sourceReferenceForProjectTypeScriptSpan, type SemanticSourceReference } from './source-reference.js';

const locatorKeys = new Set(['getObserver', 'getAccessor', 'getComputedObserver']);
const runtimeModule = new Set(['@aurelia/runtime']);

/** An assertion does not change the object handed to the framework. Follow only unredirectable locals. */
function origin(checker: ts.TypeChecker, expression: ts.Expression): ts.Expression {
  const seen = new Set<ts.Node>();
  let node = unwrapExpression(expression);
  while (ts.isIdentifier(node) && !seen.has(node)) {
    seen.add(node);
    const declaration = checkerLocalSymbol(checker, node)?.valueDeclaration;
    if (!declaration || !ts.isVariableDeclaration(declaration) || !ts.isIdentifier(declaration.name)
      || !(declaration.parent.flags & ts.NodeFlags.Const) || !declaration.initializer) break;
    node = unwrapExpression(declaration.initializer);
  }
  return node;
}

/**
 * Observation.watch delegates strings to the expression observer. In contrast getObserver(obj, 'a.b')
 * observes one property named "a.b". Neither spelling alone nor a checker method shape proves the service.
 */
export function observationRename(
  emission: AureliaAppWorldProjectEmission, target: SemanticSourceReference,
  family: TypeSystemRelatedMemberFamily | null | undefined, oldName: string, newName: string | null,
): readonly DependencyOccurrence[] {
  const { typeSystem, project } = emission;
  const owns = memberDependencyOwner(emission, target, family, oldName);
  const rows: DependencyOccurrence[] = [];
  let paths: ReadonlyMap<string, string> | undefined;
  let dependencies: DiClassDependencyProjectView | undefined;
  const parser = new ExpressionParser();

  // Follow value initialization, not the name of the variable. A mutable service can be reassigned.
  function service(types: TypeSystemProject, expression: ts.Expression, token: 'IObservation' | 'IObserverLocator'): string | null | undefined {
    const { checker } = types;
    const implementation = token === 'IObservation' ? 'Observation' : 'ObserverLocator';
    const seen = new Set<ts.Node>();
    let node = unwrapExpression(expression);
    let open: string | null = null;
    while (!seen.has(node)) {
      seen.add(node);
      if (ts.isNewExpression(node) && checkerValueImportName(node.expression, checker, runtimeModule) === implementation) {
        return serviceProviderContradicted(node.expression, checker, emission.preTemplate.framework, '@aurelia/runtime')
          ? 'Check the observation service import before renaming.' : open;
      }
      const key = ts.isCallExpression(node) && node.arguments[0];
      const concrete = key && checkerValueImportName(key, checker, runtimeModule) === implementation;
      if (ts.isCallExpression(node) && expressionCreatesObservationRoot(node, types,
        paths ??= typeSystemSourcePathIndex(project, typeSystem), concrete ? implementation : token)) {
        const framework = emission.preTemplate.framework;
        return serviceProviderContradicted(node.expression, checker, framework, '@aurelia/kernel')
          || serviceProviderContradicted(node.arguments[0]!, checker, framework, '@aurelia/runtime')
          ? 'Check the resolver and observation service imports before renaming.' : open;
      }
      const name = ts.isPropertyAccessExpression(node) ? node.name : node;
      const symbol = resolveValueAlias(checker, checkerLocalSymbol(checker, name));
      const declaration = symbol?.valueDeclaration;
      if (!declaration) break;
      if (ts.isParameter(declaration) && ts.isConstructorDeclaration(declaration.parent)
        && parameterIsInjectedObservation(declaration, types,
          dependencies ??= new DiClassDependencyProjectView(emission.evaluation, typeSystem), token)) {
        return ts.isParameterPropertyDeclaration(declaration, declaration.parent)
          && !(ts.getCombinedModifierFlags(declaration) & ts.ModifierFlags.Readonly)
          ? `Check that this mutable service still holds ${token} at the call.` : open;
      }
      if ((!ts.isPropertyDeclaration(declaration) && !ts.isVariableDeclaration(declaration)) || !declaration.initializer) break;
      const stable = ts.isVariableDeclaration(declaration) ? !!(declaration.parent.flags & ts.NodeFlags.Const)
        : !!(ts.getCombinedModifierFlags(declaration) & ts.ModifierFlags.Readonly);
      if (!stable) open = `Check that this mutable service still holds ${token} at the call.`;
      node = unwrapExpression(declaration.initializer);
    }
    const contract = checker.getNonNullableType(checker.getTypeAtLocation(expression)).getSymbol();
    if (contract && ['aurelia', '@aurelia/runtime'].some(pkg => types.readProgramExportedSymbol(pkg, token) === contract)) {
      return `Verify the ${token} implementation; the receiver type alone does not establish the service.`;
    }
    return undefined;
  }

  function inspect(call: ts.CallExpression) {
    const method = unwrapExpression(call.expression);
    const name = ts.isPropertyAccessExpression(method) ? method.name.text
      : ts.isElementAccessExpression(method) && ts.isStringLiteralLike(method.argumentExpression)
        ? method.argumentExpression.text : null;
    if (!name || !(name === 'watch' || name === 'getExpressionObserver' || locatorKeys.has(name))) return;
    if (!ts.isPropertyAccessExpression(method) && !ts.isElementAccessExpression(method)) return;
    const [model, argument] = call.arguments;
    if (!model || !argument) return;
    const token = name === 'watch' ? 'IObservation' : 'IObserverLocator';
    const types = typeSystem.forSourceFile(call.getSourceFile().fileName);
    const { checker } = types;
    const owner = (type: ts.Type) => owns(type, checker);
    const problem = service(types, method.expression, token);
    if (problem === undefined) return;
    const declared = checker.getTypeAtLocation(model);
    const root = owner(declared);
    const operand = origin(checker, model);
    const actual = operand === model ? declared : checker.getTypeAtLocation(operand);
    const observed = actual === declared ? root : owner(actual);
    const receivers = new Map<ts.Type, DependencyOwner>();
    receivers.set(root === 'unknown' ? actual : declared,
      root !== observed && (root === 'selected' || observed === 'selected') ? 'ambiguous' : root);
    if (operand.kind === ts.SyntaxKind.ThisKeyword && actual.getConstructSignatures().length === 0) {
      const base = ts.findAncestor(operand, ts.isClassLike);
      if (base && ts.isClassLike(base)) {
        for (const derived of dependencyClassOwners(emission).get(base) ?? []) {
          if (derived === base) continue;
          const instance = checker.getTypeAtLocation(derived);
          receivers.set(instance, owner(instance));
        }
      }
    }
    const label = `${token}.${name}`;
    const involved = [...receivers.values()].some(match => match === 'selected' || match === 'ambiguous');
    checkKey(unwrapExpression(argument), !locatorKeys.has(name));

    // The second operand is the writable property. ControlledComputedObserver additionally
    // subscribes to expressions from its fourth operand; these are not literal locator keys.
    const options = call.arguments[3];
    if (name === 'getComputedObserver' && options) {
      const config = origin(checker, options);
      const closed = closedObservationOptions(config);
      if (!closed && involved) rows.push({
        kind: 'observation', source: sourceReferenceForProjectTsNode(project, options), state: 'uncertain',
        reason: 'Check the computed observer options and spell out its dependency list before renaming.',
      });
      if (ts.isObjectLiteralExpression(config)) {
        for (const property of config.properties) {
          if (!property.name || readPropertyName(property.name) !== 'deps') continue;
          const list = ts.isPropertyAssignment(property) ? property.initializer
            : ts.isShorthandPropertyAssignment(property) ? property.name : null;
          if (!list) continue;
          const entries = origin(checker, list);
          if (!ts.isArrayLiteralExpression(entries)) {
            if (involved && entries.kind !== ts.SyntaxKind.NullKeyword) rows.push({
              kind: 'observation', source: sourceReferenceForProjectTsNode(project, list), state: 'uncertain',
              reason: 'Check the computed observer dependency list before renaming.',
            });
            continue;
          }
          const shared = !closed || config !== unwrapExpression(options) || entries !== unwrapExpression(list);
          for (const entry of entries.elements) checkKey(unwrapExpression(entry), true, shared);
        }
      }
    }

    function checkKey(key: ts.Expression, expression: boolean, shared = false) {
      const argumentSource = sourceReferenceForProjectTsNode(project, key);
      const uncertain = (message: string, source = argumentSource) =>
        rows.push({ kind: 'observation', source, state: 'uncertain', reason: `${label}: ${message}` });
      const keyType = checker.getTypeAtLocation(key);
      const value = origin(checker, key);
      const declaration = ts.isIdentifier(value) || ts.isPropertyAccessExpression(value)
        ? resolveValueAlias(checker, checkerLocalSymbol(checker, ts.isIdentifier(value) ? value : value.name))?.valueDeclaration
        : undefined;
      const selector = ts.isFunctionExpression(value) || ts.isArrowFunction(value) ? value
        : declaration && (ts.isFunctionDeclaration(declaration) || ts.isMethodDeclaration(declaration)) ? declaration : null;
      if (selector?.body) {
        visitDependencySelector(checker, selector, owner, involved, family, oldName, newName, node =>
          uncertain('Type the selector receiver and use a direct property read before renaming.',
            sourceReferenceForProjectTsNode(project, node)),
        node => rows.push({ kind: 'observation', source: sourceReferenceForProjectTsNode(project, node), state: 'receiver' }));
        return;
      }
      const alternatives = dependencyKeyValues(key, checker);
      if (!alternatives.length) {
        if (involved && !keyType.getCallSignatures().length && !(keyType.flags & (ts.TypeFlags.ESSymbolLike | ts.TypeFlags.NumberLike))) {
          uncertain('Check the dynamic observation key before renaming.');
        }
        return;
      }
      const exact = new Map<number, { source: SemanticSourceReference; count: number }>();
      function access(match: DependencyOwner, property: string, start: number, end: number, unsafe?: string) {
        if (match === 'unrelated' || match === 'unknown') return;
        if (property !== oldName && property !== newName) {
          rows.push({ kind: 'observation', source: argumentSource, state: 'receiver' });
          return;
        }
        if (shared || !ts.isStringLiteralLike(key)) return uncertain('Review the shared or indirect observation key at its declaration.');
        if (key.getText().slice(1, -1) !== key.text || key.text.slice(start, end) !== property) {
          return uncertain('Verify the escaped observation key before editing the source string.');
        }
        const offset = key.getStart() + 1;
        const source = sourceReferenceForProjectTypeScriptSpan(project, key.getSourceFile().fileName, offset + start, offset + end);
        if (problem || unsafe) return uncertain(problem ?? unsafe!, source);
        if (match === 'ambiguous') return uncertain('The observed value may have more than one declaration. Check its receiver.', source);
        if (property === newName && oldName !== newName) {
          rows.push({ kind: 'observation', source, state: 'capture', reason: `${label} already reads '${newName}' on this object.` });
        } else {
          if (expression && newName != null) {
            const next = parser.parse(newName, 'IsProperty');
            if (next.kind !== ExpressionParseResultKind.ExpressionSuccess || next.ast.$kind !== 'AccessScope'
              || next.ast.name.name !== newName) return uncertain('The new name would not read a property in this expression.', source);
          }
          const existing = exact.get(start);
          if (existing) existing.count++;
          else exact.set(start, { source, count: 1 });
        }
      }

      for (const [receiver, rootOwner] of receivers) {
        for (const text of alternatives) {
          if (expression) visitDependencyExpression(checker, receiver, call, text, owner, access, uncertain, rootOwner);
          else access(rootOwner, text, 0, text.length);
        }
      }
      for (const { source, count } of exact.values()) {
        if (count === receivers.size) rows.push({ kind: 'observation', source, state: 'exact' });
        else uncertain('This inherited observer can read different members. Verify the key on each receiver.', source);
      }
    }
  }

  function visit(node: ts.Node): void {
    if (ts.isCallExpression(node)) inspect(node);
    ts.forEachChild(node, visit);
  }
  for (const file of typeSystem.readProjectEditableProgramSourceFiles()) {
    const program = typeSystem.forSourceFile(file.fileName);
    const source = program.readProgramSourceFileByHostPath(file.fileName) ?? file;
    ts.forEachChild(source, visit);
  }
  return rows;
}
