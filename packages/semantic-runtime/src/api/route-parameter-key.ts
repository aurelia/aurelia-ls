import ts from 'typescript';
import type { AureliaAppWorldProjectEmission as App } from '../configuration/app-world-project-pass.js';
import { hookReads } from '../router/lifecycle-parameter-target.js';
import { checkerPropertySymbol, checkerSymbolValueType } from '../type-system/checker-node-helpers.js';
import type { TypeSystemRelatedMemberFamily } from '../type-system/related-member-symbols.js';
import { memberDependencyOwner } from './dependency-occurrence.js';
import type { SemanticRouterMigrationSource } from './router-migration.js';
import type { SemanticSourceReference } from './source-reference.js';

/** Resolve the materialized call or hook operand in its own checker. Do
 * not reclassify methods or parameters by name in the edit path. */
function at<T extends ts.Node>(
  file: ts.SourceFile, source: SemanticRouterMigrationSource, match: (node: ts.Node) => node is T,
): T | undefined {
  function seek(node: ts.Node): T | undefined {
    if (node.pos > source.start || node.end < source.end) return;
    if (match(node) && node.end === source.end && node.getStart(file) === source.start) return node;
    return ts.forEachChild(node, seek);
  }
  return seek(file);
}

/** TypeScript can rename a descriptive annotation and all of its uses
 * without changing the route, incoming query or router-produced object.
 * Match the owning declaration family, not a key spelling such as "id". */
export function routeParameterKey(
  app: App, source: SemanticSourceReference, family: TypeSystemRelatedMemberFamily | null, name: string,
): boolean {
  const reads = app.routeContextParameterReads.readRouteContextParameterReads();
  if (!reads.length && !app.routerOptions.readRouterOptions().length) return false;
  const owns = memberDependencyOwner(app, source, family, name);
  function matches(type: ts.Type | null | undefined, checker: ts.TypeChecker): boolean {
    if (!type) return false;
    const owner = owns(type, checker);
    return owner === 'selected' || owner === 'ambiguous';
  }

  for (const { call } of reads) {
    if (!call) continue;
    const types = app.typeSystem.forSourceFile(call.filePath);
    const file = types.readProgramSourceFileByHostPath(call.filePath);
    const node = file && at(file, call, ts.isCallExpression);
    if (!node) continue;
    const keyType = node.typeArguments?.[0];
    if (keyType && matches(types.readProgramTypeFromTypeNode(keyType), types.checker)) return true;
    if (matches(types.readProgramTypeAtLocation(node), types.checker)) return true;
    // The result may be narrowed by a cast or a receiving field's type.
    let expression: ts.Expression = node;
    while (ts.isAsExpression(expression.parent) || ts.isTypeAssertionExpression(expression.parent)
      || ts.isParenthesizedExpression(expression.parent) || ts.isSatisfiesExpression(expression.parent)) {
      const wrapper = expression.parent;
      if (!ts.isParenthesizedExpression(wrapper) && matches(types.readProgramTypeFromTypeNode(wrapper.type), types.checker)) return true;
      expression = wrapper;
    }
    const parent = expression.parent;
    if ((ts.isPropertyDeclaration(parent) || ts.isVariableDeclaration(parent)) && parent.type
      && matches(types.readProgramTypeFromTypeNode(parent.type), types.checker)) return true;
  }

  for (const { channel, method } of hookReads(app)) {
    const types = app.typeSystem.forSourceFile(method.filePath);
    const file = types.readProgramSourceFileByHostPath(method.filePath);
    const token = file && at(file, method, (node): node is ts.BindingName =>
      ts.isIdentifier(node) || ts.isObjectBindingPattern(node) || ts.isArrayBindingPattern(node));
    if (!token || !ts.isParameter(token.parent)) continue;
    const type = types.readProgramTypeAtLocation(token.parent);
    if (!type) continue;
    if (channel === 'params') {
      if (matches(type, types.checker)) return true;
    } else {
      const field = checkerPropertySymbol(types.checker, types.checker.getNonNullableType(type), 'params');
      if (field && matches(checkerSymbolValueType(types.checker, field, token), types.checker)) return true;
    }
  }
  return false;
}
