import ts from 'typescript';

import { unwrapExpression } from '../evaluation/ts-syntax.js';
import { checkerLocalSymbol } from '../type-system/checker-node-helpers.js';
import { canonicalTypeSystemPath } from '../type-system/source-file-path.js';
import type { SemanticFrameworkPackage, SemanticFrameworkSelection } from './versions.js';

type Service = '@aurelia/kernel' | '@aurelia/runtime';

export function implementationContradicted(edge: SemanticFrameworkPackage): boolean {
  return edge.viteRemap != null || edge.previewRequest === true || edge.status === 'mismatch'
    || edge.build?.state === 'conflict' || edge.build?.state === 'unrecognized';
}

/** The declaration that introduced this local name, not a possibly merged
 * declaration selected by the checker in the target package. */
export function serviceImport(expression: ts.Expression, checker: ts.TypeChecker): ts.ImportDeclaration | null {
  const value = unwrapExpression(expression);
  const local = ts.isPropertyAccessExpression(value) ? unwrapExpression(value.expression) : value;
  if (!ts.isIdentifier(local)) return null;
  const declarations = checkerLocalSymbol(checker, local)?.declarations;
  if (declarations?.length !== 1) return null;
  const binding = declarations[0]!;
  const parent = ts.isNamespaceImport(binding) || ts.isImportSpecifier(binding) ? ts.findAncestor(binding, ts.isImportDeclaration) : null;
  return parent != null && ts.isImportDeclaration(parent) ? parent : null;
}

function providerEdges(
  declaration: ts.ImportDeclaration | ts.ExportDeclaration,
  framework: SemanticFrameworkSelection,
) {
  const specifier = declaration.moduleSpecifier;
  if (!specifier || !ts.isStringLiteralLike(specifier)) return [];
  const file = canonicalTypeSystemPath(declaration.getSourceFile().fileName);
  return framework.packages.filter(edge => edge.specifier === specifier.text
    && edge.kind === 'value' && canonicalTypeSystemPath(edge.importer) === file);
}

function facadeDependencies(edge: SemanticFrameworkPackage, service: Service, framework: SemanticFrameworkSelection) {
  const file = edge.runtimeFile ?? edge.resolvedFile;
  if (edge.name !== 'aurelia' || !file) return [];
  const owner = canonicalTypeSystemPath(file);
  return framework.packages.filter(row => row.kind === 'dependency' && row.specifier === service
    && canonicalTypeSystemPath(row.importer) === owner);
}

export function hasRuntimeOwner(declaration: ts.ImportDeclaration, framework: SemanticFrameworkSelection): boolean {
  const candidates = providerEdges(declaration, framework);
  const provider = candidates[0];
  if (!provider || candidates.length !== 1 || provider.name !== provider.specifier || provider.status !== 'resolved'
    || provider.runtimeFile == null || implementationContradicted(provider)) return false;
  if (provider.name === '@aurelia/runtime') return true;
  const dependencies = facadeDependencies(provider, '@aurelia/runtime', framework);
  return dependencies.length > 0 && dependencies.every(edge => edge.name === edge.specifier
    && !implementationContradicted(edge) && edge.status === 'resolved' && edge.version === provider.version);
}

/** Veto a *previously admitted* service use on contradictory import evidence.
 * This does not discover a service, infer an implementation, or execute a wrapper.
 * Inspect the receiver and key/factory chain, not every import in the module. */
export function serviceProviderContradicted(
  expression: ts.Expression,
  checker: ts.TypeChecker,
  framework: SemanticFrameworkSelection,
  service: Service,
): boolean {
  if (!framework.packages.some(implementationContradicted)) return false;
  const seen = new Set<ts.Node>();
  function contradicted(node: ts.Expression): boolean {
    const value = unwrapExpression(node);
    if (seen.has(value)) return false;
    seen.add(value);
    if (ts.isCallExpression(value) || ts.isNewExpression(value)) {
      return contradicted(value.expression) || (value.arguments?.some(contradicted) ?? false);
    }
    if (ts.isConditionalExpression(value)) return contradicted(value.whenTrue) || contradicted(value.whenFalse);
    if (ts.isPropertyAccessExpression(value) && contradicted(value.expression)) return true;
    const symbol = checkerLocalSymbol(checker, ts.isPropertyAccessExpression(value) ? value.name : value);
    return symbol?.declarations?.some(decl => {
      if (ts.isVariableDeclaration(decl) || ts.isPropertyDeclaration(decl) || ts.isBindingElement(decl)) {
        return decl.initializer != null && contradicted(decl.initializer);
      }
      if (!ts.isImportSpecifier(decl) && !ts.isNamespaceImport(decl) && !ts.isImportClause(decl)) return false;
      const statement = ts.findAncestor(decl, ts.isImportDeclaration);
      return statement != null && ts.isImportDeclaration(statement) && providerEdges(statement, framework)
        .some(edge => implementationContradicted(edge)
          || facadeDependencies(edge, service, framework).some(implementationContradicted));
    }) ?? false;
  }
  return contradicted(expression);
}
