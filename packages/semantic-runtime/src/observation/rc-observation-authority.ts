import ts from 'typescript';

import { readPropertyName, unwrapExpression } from '../evaluation/ts-syntax.js';
import type { SemanticFrameworkSelection } from '../framework/versions.js';
import { canonicalTypeSystemPath } from '../type-system/source-file-path.js';

/** Check a previously recognized value import against this file's package row.
 * Release selection (including mixed versions and build evidence) stays with
 * framework rules. A checker symbol alone could have come from a different copy.
 */
export function observationImport(
  expression: ts.Expression,
  checker: ts.TypeChecker,
): ts.ImportDeclaration | null {
  const value = unwrapExpression(expression);
  const local = ts.isPropertyAccessExpression(value) ? unwrapExpression(value.expression) : value;
  if (!ts.isIdentifier(local)) return null;
  const declarations = checker.getSymbolAtLocation(local)?.declarations;
  if (declarations?.length !== 1) return null;
  const binding = declarations[0]!;
  const parent = ts.isNamespaceImport(binding) ? binding.parent.parent
    : ts.isImportSpecifier(binding) ? binding.parent.parent.parent : null;
  return parent != null && ts.isImportDeclaration(parent) ? parent : null;
}

export function hasObservationOwner(
  declaration: ts.ImportDeclaration,
  framework: SemanticFrameworkSelection,
): boolean {
  const specifier = declaration.moduleSpecifier;
  if (!ts.isStringLiteralLike(specifier)) return false;
  const file = canonicalTypeSystemPath(declaration.getSourceFile().fileName);
  const candidates = framework.packages.filter(edge => edge.specifier === specifier.text
    && edge.kind === 'value' && canonicalTypeSystemPath(edge.importer) === file);
  const provider = candidates[0];
  if (provider == null || candidates.length !== 1 || provider.name !== specifier.text
    || provider.build?.state === 'conflict' || provider.build?.state === 'unrecognized'
    || provider.status !== 'resolved' || provider.previewRequest || provider.runtimeFile == null) return false;
  if (provider.name === '@aurelia/runtime') return true;
  if (provider.name !== 'aurelia') return false;
  // The facade re-exports these values from its own runtime, not the
  // runtime-html install selected by another import in the same project.
  const owner = canonicalTypeSystemPath(provider.runtimeFile);
  return framework.packages.some(edge => edge.kind === 'dependency'
    && edge.name === '@aurelia/runtime' && edge.specifier === edge.name
    && canonicalTypeSystemPath(edge.importer) === owner
    && edge.build?.state !== 'conflict' && edge.build?.state !== 'unrecognized'
    && edge.status === 'resolved' && !edge.previewRequest && edge.version === provider.version);
}

export function legacyObservationApi(
  api: ts.Expression,
  checker: ts.TypeChecker,
  framework: SemanticFrameworkSelection | undefined,
  rule: 'computed-method' | 'computed-empty-deps',
): boolean {
  if (framework == null) return false;
  const selected = framework.rules.find(row => row.id === rule);
  if (selected?.state !== 'disabled') return false;
  const declaration = observationImport(api, checker);
  return declaration != null && (selected.basis === 'explicit' || hasObservationOwner(declaration, framework));
}

// A spread, computed property, getter or duplicate can undo a literal option.
// Never evaluate app code to decide whether the override takes effect.
export function closedObservationOptions(options: ts.Expression): boolean {
  if (!ts.isObjectLiteralExpression(options)) return false;
  const keys = new Set<string>();
  for (const entry of options.properties) {
    if (!ts.isPropertyAssignment(entry) || ts.isComputedPropertyName(entry.name)) return false;
    const name = readPropertyName(entry.name);
    if (name == null || keys.has(name) || name === '__proto__') return false;
    keys.add(name);
  }
  return true;
}
