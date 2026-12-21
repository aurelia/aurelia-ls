import ts from 'typescript';

import { unwrapExpression } from '../evaluation/ts-syntax.js';
import { implementationContradicted } from '../framework/service-provider.js';
import type { SemanticFrameworkSelection } from '../framework/versions.js';
import { checkerLocalSymbol, checkerValueImportName } from '../type-system/checker-node-helpers.js';
import { canonicalTypeSystemPath } from '../type-system/source-file-path.js';

const html = '@aurelia/runtime-html';
export const aureliaInstanceModules: ReadonlySet<string> = new Set([html, 'aurelia']);

/** Require a value import behind the receiver. The facade's static app()
 * and register() construct instances; there is no static hydrate(). */
export function aureliaInstanceImport(
  receiver: ts.Expression, checker: ts.TypeChecker, staticApp = false,
): ts.StringLiteralLike | null {
  let value = unwrapExpression(receiver);
  if (ts.isIdentifier(value)) {
    const declaration = checkerLocalSymbol(checker, value)?.valueDeclaration;
    if (declaration && ts.isVariableDeclaration(declaration)) {
      if (!declaration.initializer || !(declaration.parent.flags & ts.NodeFlags.Const)) return null;
      value = unwrapExpression(declaration.initializer);
    }
  }
  const registered = ts.isCallExpression(value);
  while (ts.isCallExpression(value) && ts.isPropertyAccessExpression(value.expression)
    && value.expression.name.text === 'register') {
    value = unwrapExpression(value.expression.expression);
  }
  const api = ts.isNewExpression(value) ? unwrapExpression(value.expression) : value;
  const local = ts.isPropertyAccessExpression(api) ? unwrapExpression(api.expression) : api;
  if (!ts.isIdentifier(local)) return null;
  const declarations = checkerLocalSymbol(checker, local)?.declarations;
  if (declarations?.length !== 1) return null;
  const binding = declarations[0]!;
  const statement = ts.findAncestor(binding, ts.isImportDeclaration);
  if (!statement || !ts.isStringLiteralLike(statement.moduleSpecifier)) return null;
  const source = statement.moduleSpecifier;
  const exported = ts.isImportClause(binding) && !binding.isTypeOnly && local === api
    ? 'default' : checkerValueImportName(api, checker, aureliaInstanceModules);
  if (exported !== 'Aurelia' && !(exported === 'default' && source.text === 'aurelia')) return null;
  return ts.isNewExpression(value) || ((registered || staticApp) && source.text === 'aurelia') ? source : null;
}

// Do not borrow the package of a different application's .app() call.
export function hasRuntimeHtmlOwner(source: ts.StringLiteralLike, framework: SemanticFrameworkSelection): boolean {
  const file = canonicalTypeSystemPath(source.getSourceFile().fileName);
  const edges = framework.packages.filter(edge => edge.kind === 'value' && edge.specifier === source.text
    && canonicalTypeSystemPath(edge.importer) === file);
  const entry = edges[0];
  if (!entry || edges.length !== 1 || entry.status !== 'resolved' || !entry.runtimeFile
    || implementationContradicted(entry) || entry.viteAliasRisk) return false;
  const owners = entry.name === html ? edges : framework.packages.filter(edge => edge.kind === 'dependency'
    && edge.specifier === html && edge.importer === entry.runtimeFile);
  return owners.length > 0 && owners.every(owner => owner.status === 'resolved' && owner.runtimeFile
    && !implementationContradicted(owner) && !owner.viteAliasRisk && framework.packages.some(edge =>
      edge.role === 'compiler' && edge.name === html && edge.runtimeFile === owner.runtimeFile));
}
