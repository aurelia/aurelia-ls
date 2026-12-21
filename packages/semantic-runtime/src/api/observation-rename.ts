import ts from 'typescript';
import type { AureliaAppWorldProjectEmission } from '../configuration/app-world-project-pass.js';
import { DiClassDependencyProjectView } from '../di/class-dependency-plan.js';
import { resolveValueAlias } from '../evaluation/import-bindings.js';
import { unwrapExpression } from '../evaluation/ts-syntax.js';
import type { ExpressionAstNode } from '../expression/ast.js';
import { ExpressionParser } from '../expression/expression-parser.js';
import { ExpressionParseResultKind } from '../expression/parse-result-algebra.js';
import { visitExpressionAstNodes } from '../expression/parse-result-inspection.js';
import { serviceProviderContradicted } from '../framework/service-provider.js';
import { expressionCreatesObservationRoot, parameterIsInjectedObservation } from '../observation/runtime-effect-materializer.js';
import { checkerLocalSymbol, checkerPropertySymbol } from '../type-system/checker-node-helpers.js';
import type { TypeSystemRelatedMemberFamily } from '../type-system/related-member-symbols.js';
import { typeSystemSourcePathIndex } from '../type-system/source-path-index.js';
import { memberDependencyOwner, type DependencyOccurrence, type DependencyOwner } from './dependency-occurrence.js';
import { sourceReferenceForProjectTsNode, sourceReferenceForProjectTypeScriptSpan, type SemanticSourceReference } from './source-reference.js';

const locatorKeys = new Set(['getObserver', 'getAccessor', 'getComputedObserver']);

/**
 * Observation.watch delegates strings to the expression observer. In contrast getObserver(obj, 'a.b')
 * observes one property named "a.b". Neither spelling alone nor a checker method shape proves the service.
 */
export function observationRename(
  emission: AureliaAppWorldProjectEmission, target: SemanticSourceReference,
  family: TypeSystemRelatedMemberFamily | null | undefined, oldName: string, newName: string | null,
): readonly DependencyOccurrence[] {
  const { typeSystem: types, project } = emission;
  const { checker } = types;
  const owner = memberDependencyOwner(emission, target, family, oldName);
  const rows: DependencyOccurrence[] = [];
  let paths: ReadonlyMap<string, string> | undefined;
  let dependencies: DiClassDependencyProjectView | undefined;
  const parser = new ExpressionParser();

  // Follow value initialization, not the name of the variable. A mutable service can be reassigned.
  function service(expression: ts.Expression, token: 'IObservation' | 'IObserverLocator'): string | null | undefined {
    const seen = new Set<ts.Node>();
    let node = unwrapExpression(expression);
    let open: string | null = null;
    while (!seen.has(node)) {
      seen.add(node);
      if (ts.isCallExpression(node) && expressionCreatesObservationRoot(node, types,
        paths ??= typeSystemSourcePathIndex(project, types), token)) {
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
          dependencies ??= new DiClassDependencyProjectView(emission.evaluation, types), token)) return open;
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
    const key = unwrapExpression(argument);
    if (ts.isArrowFunction(key) || ts.isFunctionExpression(key)) return;
    const token = name === 'watch' ? 'IObservation' : 'IObserverLocator';
    const problem = service(method.expression, token);
    if (problem === undefined) return;
    const receiver = checker.getTypeAtLocation(model);
    const root = owner(receiver);
    const operand = unwrapExpression(model);
    const hidden = operand !== model && owner(checker.getTypeAtLocation(operand)) === 'selected';
    const rootOwner = hidden && root !== 'selected' ? 'ambiguous' : root;
    const argumentSource = sourceReferenceForProjectTsNode(project, key);
    const label = `${token}.${name}`;
    const uncertain = (message: string, source = argumentSource) =>
      rows.push({ kind: 'observation', source, state: 'uncertain', reason: `${label}: ${message}` });
    const direct = ts.isStringLiteralLike(key);
    const keyType = checker.getTypeAtLocation(key);
    const text = direct ? key.text : keyType.isStringLiteral() ? keyType.value : null;
    const involved = rootOwner === 'selected' || rootOwner === 'ambiguous';
    if (text == null) {
      if (involved && !keyType.getCallSignatures().length) uncertain('Check the dynamic observation key before renaming.');
      return;
    }
    const expression = !locatorKeys.has(name);
    function access(match: DependencyOwner, property: string, start: number, end: number, unsafe?: string) {
      if (match === 'unrelated' || match === 'unknown') return;
      if (property !== oldName && property !== newName) {
        if (newName == null) rows.push({ kind: 'observation', source: argumentSource, state: 'receiver' });
        return;
      }
      if (!ts.isStringLiteralLike(key)) return uncertain('Review the shared or indirect observation key at its declaration.');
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
        rows.push({ kind: 'observation', source, state: 'exact' });
      }
    }

    if (!expression) { access(rootOwner, text, 0, text.length); return; }
    const parsed = parser.parse(text, 'IsProperty');
    if (parsed.kind !== ExpressionParseResultKind.ExpressionSuccess) {
      if (involved) uncertain('Check the incomplete observation expression before renaming.');
      return;
    }
    function memberType(type: ts.Type | undefined, property: string): ts.Type | undefined {
      if (!type) return;
      const symbol = checkerPropertySymbol(checker, checker.getNonNullableType(type), property);
      return symbol ? checker.getTypeOfSymbolAtLocation(symbol, call) : undefined;
    }
    function value(node: ExpressionAstNode): ts.Type | undefined {
      switch (node.$kind) {
        case 'AccessScope': return node.ancestor === 0 ? memberType(receiver, node.name.name) : undefined;
        case 'AccessThis': return node.ancestor === 0 ? receiver : undefined;
        case 'AccessMember': return memberType(value(node.object), node.name.name);
        case 'AccessKeyed': return node.key.$kind === 'PrimitiveLiteral' && typeof node.key.value === 'string'
          ? memberType(value(node.object), node.key.value) : undefined;
        case 'Paren': return value(node.expression);
      }
    }
    visitExpressionAstNodes(parsed.ast, node => {
      if (node.$kind === 'AccessScope' || node.$kind === 'CallScope') {
        if (node.ancestor === 0) access(rootOwner, node.name.name, node.name.span.start, node.name.span.end);
      } else if (node.$kind === 'AccessMember' || node.$kind === 'CallMember' || node.$kind === 'AccessKeyed') {
        const type = value(node.object);
        const match = type ? owner(type) : 'unknown';
        const selected = match === 'unknown' && involved ? 'ambiguous' : match;
        if (node.$kind !== 'AccessKeyed') {
          access(selected, node.name.name, node.name.span.start, node.name.span.end);
        } else if (node.key.$kind === 'PrimitiveLiteral' && typeof node.key.value === 'string') {
          access(selected, node.key.value, node.key.span.start + 1, node.key.span.end - 1);
        } else if (selected === 'selected' || selected === 'ambiguous') {
          uncertain('Check the computed property key in this observation expression.');
        }
      }
    });
  }

  function visit(node: ts.Node): void {
    if (ts.isCallExpression(node)) inspect(node);
    ts.forEachChild(node, visit);
  }
  for (const file of types.readProjectEditableProgramSourceFiles()) ts.forEachChild(file, visit);
  return rows;
}
