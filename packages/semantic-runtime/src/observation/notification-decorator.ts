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
): 'watch' | 'observable' | 'open' | 'other' | null {
  const { checker } = project;
  const seen = new Set<ts.Symbol>();
  let node = project.readProgramNode(unwrapExpression(expression));
  let mutable = false;
  while (node && (ts.isIdentifier(node) || ts.isPropertyAccessExpression(node))) {
    const fromHtml = checkerValueImportName(node, checker, watchModules);
    const fromRuntime = checkerValueImportName(node, checker, AURELIA_OBSERVABLE_DECORATOR_MODULES);
    if (fromHtml === 'watch') return mutable ? 'open' : 'watch';
    if (fromRuntime === 'observable') return mutable ? 'open' : 'observable';
    if (fromHtml || fromRuntime) return 'other';

    const binding = checker.getSymbolAtLocation(ts.isPropertyAccessExpression(node) ? node.name : node);
    const target = resolveValueAlias(checker, binding);
    if (!target?.declarations?.length || seen.has(target)) return null;
    seen.add(target);
    if (target !== binding || ts.isPropertyAccessExpression(node)) {
      for (const specifier of watchModules) {
        if (project.readProgramExportedSymbol(specifier, 'watch') === target) return mutable ? 'open' : 'watch';
      }
      for (const specifier of AURELIA_OBSERVABLE_DECORATOR_MODULES) {
        if (project.readProgramExportedSymbol(specifier, 'observable') === target) return mutable ? 'open' : 'observable';
      }
    }

    // A JS barrel may bind a value instead of re-exporting an import alias.
    // Follow only direct identifiers or namespace accesses. No calls, property
    // initializers or user wrappers; a mutable forwarding chain is not proof.
    const value = target.valueDeclaration;
    if (!value || !ts.isVariableDeclaration(value) || !ts.isIdentifier(value.name)
      || !value.initializer || !ts.isVariableDeclarationList(value.parent)) return 'other';
    mutable ||= !(value.parent.flags & ts.NodeFlags.Const);
    node = unwrapExpression(value.initializer);
  }
  return null;
}
