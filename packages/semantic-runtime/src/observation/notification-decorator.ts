import ts from 'typescript';
import { resolveValueAlias } from '../evaluation/import-bindings.js';
import { unwrapExpression } from '../evaluation/ts-syntax.js';
import { checkerValueImportName } from '../type-system/checker-node-helpers.js';
import type { TypeSystemProject } from '../type-system/project.js';
import { AURELIA_OBSERVABLE_DECORATOR_MODULES } from './observable-decorator-recognition.js';

const watchModules = new Set(['aurelia', '@aurelia/runtime-html']);

/** Keep the value import's identity through a barrel. A local decorator
 * spelled watch or observable does not create an Aurelia rename edge. */
export function notificationDecorator(
  project: TypeSystemProject,
  expression: ts.Expression,
): 'watch' | 'observable' | 'other' | null {
  const node = project.readProgramNode(unwrapExpression(expression));
  if (!node) return null;
  const { checker } = project;
  if (checkerValueImportName(node, checker, watchModules) === 'watch') return 'watch';
  if (checkerValueImportName(node, checker, AURELIA_OBSERVABLE_DECORATOR_MODULES) === 'observable') return 'observable';
  const binding = checker.getSymbolAtLocation(ts.isPropertyAccessExpression(node) ? node.name : node);
  const target = resolveValueAlias(checker, binding);
  if (!target?.declarations?.length) return null;
  if (target !== binding || ts.isPropertyAccessExpression(node)) {
    for (const specifier of watchModules) {
      if (project.readProgramExportedSymbol(specifier, 'watch') === target) return 'watch';
    }
    for (const specifier of AURELIA_OBSERVABLE_DECORATOR_MODULES) {
      if (project.readProgramExportedSymbol(specifier, 'observable') === target) return 'observable';
    }
  }
  return 'other';
}
