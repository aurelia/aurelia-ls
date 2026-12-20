import path from 'node:path';
import ts from 'typescript';
import type { SemanticFrameworkRule } from '../framework/versions.js';
import { hasMetadataDecoratorOwner, readDecoratorCalleeName } from './resource-field-readers.js';
import type { ResourceRecognitionContext } from './resource-recognition-context.js';

/** Never join class declarations by a local name. The checker may own a
 * different parse of the same admitted module than the evaluator does. */
export function sameClass(a: ts.ClassLikeDeclarationBase, b: ts.ClassLikeDeclarationBase): boolean {
  return a === b || (a.pos === b.pos && a.end === b.end && a.getSourceFile().fileName === b.getSourceFile().fileName);
}

export function hasResourceDecoratorOwner(context: ResourceRecognitionContext, owner: ts.ClassLikeDeclarationBase): boolean {
  if (!ts.canHaveDecorators(owner)) return true;
  for (const decorator of ts.getDecorators(owner) ?? []) {
    const name = readDecoratorCalleeName(decorator, context);
    if ((name === 'customElement' || name === 'customAttribute' || name === 'templateController')
      && !hasMetadataDecoratorOwner(context, decorator)) return false;
  }
  return true;
}

/** A class site can affect several receivers. A package incompatibility is
 * not a change in ordering and cannot prove the before/after behavior. */
export function observeClassMetadata(
  context: ResourceRecognitionContext,
  rule: 'bindable-inheritance' | 'content-observer-inheritance',
  declaration: ts.Node,
  receiver: ts.ClassLikeDeclarationBase,
  state: SemanticFrameworkRule['state'],
  legacy: string,
  isolated: string,
): void {
  const site = receiver.name ?? receiver;
  const file = (node: ts.Node) => path.resolve(context.projectRootDir ?? '', node.getSourceFile().fileName);
  const filePath = file(site);
  context.frameworkObservations.push({
    rule, filePath: file(declaration), start: declaration.getStart(), end: declaration.end,
    placement: {
      key: JSON.stringify([filePath, site.getStart(), site.end]), label: receiver.name?.text ?? 'receiving class',
      filePath, start: site.getStart(), end: site.end,
    },
    state: state === 'unknown' ? 'unknown' : 'known',
    value: state === 'unknown' ? 'unknown' : state === 'enabled' ? 'isolated' : 'shared',
    message: state === 'unknown' ? 'Cannot establish a common implementation for these declarations. Verify their runtime-html imports.'
      : state === 'enabled' ? isolated : legacy,
  });
}
