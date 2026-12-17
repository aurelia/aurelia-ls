import ts from 'typescript';

import { readPropertyName } from '../evaluation/ts-syntax.js';
import { hasRuntimeOwner, serviceImport, serviceProviderContradicted } from '../framework/service-provider.js';
import type { SemanticFrameworkSelection } from '../framework/versions.js';

export { hasRuntimeOwner as hasObservationOwner, serviceImport as observationImport };

export function untrustedObservationImport(
  api: ts.Expression,
  checker: ts.TypeChecker,
  framework: SemanticFrameworkSelection | undefined,
): boolean {
  return framework != null && framework.rules.find(rule => rule.id === 'computed-method')?.basis !== 'explicit'
    && serviceProviderContradicted(api, checker, framework, '@aurelia/runtime');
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
  const declaration = serviceImport(api, checker);
  return declaration != null && (selected.basis === 'explicit' || hasRuntimeOwner(declaration, framework));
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
