import path from 'node:path';
import ts from 'typescript';

import type { SemanticFrameworkObservation, SemanticFrameworkSelection } from '../framework/versions.js';
import { SourceFileRole } from '../kernel/address.js';
import { checkerPropertySymbol } from '../type-system/checker-node-helpers.js';
import type { TypeSystemProject } from '../type-system/project.js';
import { canonicalTypeSystemPath } from '../type-system/source-file-path.js';
import { declarationOwners } from './rc-declaration-owner.js';

const interfaces = new Set(['ICustomElementViewModel', 'IHydratedCustomElementViewModel', 'ICompileHooks']);

/**
 * #2444 removed a declaration, not a lifecycle call. Neither a user method
 * named define nor CustomElement.define() establishes use of that contract.
 * Resolve the receiver even when define itself no longer resolves on RC.2.
 */
export function collectElementDefineTypeSites(
  typeSystem: TypeSystemProject,
  selection: SemanticFrameworkSelection,
): SemanticFrameworkObservation[] {
  const rule = 'element-define-types';
  const owners = declarationOwners(selection, '@aurelia/runtime-html', 'templating/controller');
  if (owners.size === 0) return [];
  const rows: SemanticFrameworkObservation[] = [];
  for (const source of typeSystem.project.sourceFiles) {
    if (source.role !== SourceFileRole.AppSource) continue;
    const owner = typeSystem.forSourceFile(path.resolve(typeSystem.project.rootDir, source.path));
    const file = owner.readProgramSourceFileByProjectPath(source.path);
    if (file == null || file.isDeclarationFile || (!file.text.includes('define') && !file.text.includes('\\'))) continue;
    const checker = owner.checker;
    function inspect(key: ts.Node, receiver: ts.Type | null): void {
      if (!receiver) return;
      const type = checker.getNonNullableType(receiver);
      const declarations = type.getSymbol()?.declarations;
      if (declarations?.length !== 1) return;
      const declaration = declarations[0]!;
      if (!ts.isInterfaceDeclaration(declaration) || !interfaces.has(declaration.name.text)) return;
      const readRule = owners.get(canonicalTypeSystemPath(declaration.getSourceFile().fileName));
      if (!readRule) return;
      const selected = readRule(rule);

      // A patched declaration or an augmentation can disagree with the
      // version/build even when the JavaScript bytes have not changed.
      const property = checkerPropertySymbol(checker, type, 'define');
      const methods = property?.declarations;
      const method = methods?.length === 1 ? methods[0] : null;
      const original = method != null && ts.isMethodSignature(method)
        && ts.isInterfaceDeclaration(method.parent) && method.parent.name.text === 'ICompileHooks'
        && method.getSourceFile() === declaration.getSourceFile();
      const removed = selected?.state === 'enabled';
      const known = selected != null && selected.state !== 'unknown'
        && (selected.basis === 'explicit' || (removed ? property == null : original));
      rows.push({
        rule, filePath: key.getSourceFile().fileName, start: key.getStart(), end: key.end,
        state: known ? 'known' : 'unknown',
        value: !known ? 'unknown' : removed ? 'absent' : 'declared',
        message: !known ? 'Cannot verify the define declaration. Check the installed runtime-html types.'
          : removed ? 'The custom element view-model interface no longer declares define. This is a type change, not loss of a lifecycle call.'
            : 'The custom element view-model interface declares an optional define method. It is not invoked as a lifecycle hook.',
      });
    }
    function visit(node: ts.Node): void {
      if (ts.isIndexedAccessTypeNode(node) && ts.isLiteralTypeNode(node.indexType)
        && ts.isStringLiteralLike(node.indexType.literal) && node.indexType.literal.text === 'define') {
        inspect(node.indexType.literal, owner.readProgramTypeFromTypeNode(node.objectType));
      } else if (ts.isPropertyAccessExpression(node) && node.name.text === 'define') {
        inspect(node.name, owner.readProgramTypeAtLocation(node.expression));
      } else if (ts.isElementAccessExpression(node)
        && ts.isStringLiteralLike(node.argumentExpression) && node.argumentExpression.text === 'define') {
        inspect(node.argumentExpression, owner.readProgramTypeAtLocation(node.expression));
      }
      ts.forEachChild(node, visit);
    }
    visit(file);
  }
  return rows;
}
