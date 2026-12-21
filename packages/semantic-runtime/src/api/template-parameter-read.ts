import path from 'node:path';
import ts from 'typescript';

import type { AureliaAppWorldProjectEmission as App } from '../configuration/app-world-project-pass.js';
import { ConfigurationProductDetails } from '../configuration/product-details.js';
import { BindingContextKind } from '../configuration/scope.js';
import type { ExpressionAstNode } from '../expression/ast.js';
import type { KernelStore } from '../kernel/store.js';
import { navigationSource } from '../router/migration-context.js';
import { readContext } from '../router/navigation-context.js';
import { parameterStorageReads, type ParameterTarget } from '../router/parameter-target.js';
import type { RuntimeBindingExpressionAccessResolution as Resolution } from '../runtime-expression/runtime-binding-expression-access-resolution.js';
import { RuntimeExpressionAccessRole, RuntimeExpressionAccessTargetResolution } from '../runtime-expression/runtime-expression-access-use.js';
import { ResourceLocalBindings } from '../template/runtime-resource-ownership.js';
import { TypeSystemHotDetails } from '../type-system/product-details.js';
import type { SemanticRuntimeSourceCursorInput } from './contracts.js';
import type { SemanticNavigationContext } from './navigation-context.js';
import type { TemplateResourceCursorSelection as Selection } from './template-completion.js';
import { uncertainBindingAtCursor } from './template-binding-uncertainty.js';

function operand(expression: ExpressionAstNode) {
  switch (expression.$kind) {
    case 'AccessScope':
      return { root: expression, key: null, token: expression.name.span };
    case 'AccessMember':
      return { root: expression.object, key: expression.name.name, token: expression.name.span };
    case 'AccessKeyed':
      if (expression.key.$kind === 'PrimitiveLiteral' && typeof expression.key.value === 'string') {
        return { root: expression.object, key: expression.key.value, token: expression.key.span };
      }
  }
  return null;
}

/** Follow the actual scope lookup, not the declaration of a key in a generic type.
 * A repeat local or a same-typed instance under with.bind is not the routed VM. */
function backingField(store: KernelStore, { resource }: Selection, access: Resolution) {
  const expr = access.occurrence.expression;
  if (expr.$kind !== 'AccessScope' || access.lexicalLocal || !access.scopeProductHandle
    || access.targetResolution !== RuntimeExpressionAccessTargetResolution.Exact || access.targetLinks.length !== 1) return null;
  const scope = store.readProductDetail(ConfigurationProductDetails.BindingScope, access.scopeProductHandle);
  const lookup = scope?.locate(expr.name.name, expr.ancestor);
  if (lookup?.context?.contextKind !== BindingContextKind.ViewModel
    || lookup.context !== resource.runtimeAnalysis.scopes.rootScope.bindingContext) return null;
  const handle = lookup.slot?.targetTypeMemberHandle;
  if (!handle || handle !== access.targetLinks[0]!.targetTypeMemberHandle) return null;
  const member = store.readHotDetail(TypeSystemHotDetails.TypeMember, handle);
  const declarations = member?.carrier?.declarations;
  return declarations?.length === 1 && ts.isPropertyDeclaration(declarations[0]!) ? declarations[0]! : null;
}

function readAt(
  store: KernelStore, app: App, selected: Selection, filePath: string, offset: number,
): ParameterTarget | null {
  const { resource } = selected;
  const owner = resource.compilation.definition.target.identityHandle;
  if (owner == null || !app.routeContextParameterReads.readRouteContextParameterReads().some(read =>
    (read.component?.resolvedIdentityHandle ?? read.component?.identityHandle) === owner)) return null;
  const bindings = new ResourceLocalBindings(store, resource);
  const rows = bindings.accessResolutions();
  let answer: ParameterTarget | null = null;
  for (const row of rows) {
    const node = row.occurrence.expression;
    if (node.span.start > offset || offset >= node.span.end) continue;
    const site = operand(node);
    if (!site || offset < site.token.start || offset >= site.token.end) continue;
    const source = navigationSource(store, app, row.sourceAddressHandle);
    if (!source || source.filePath !== filePath || site.token.start < source.start || site.token.end > source.end) continue;
    let receiver: ExpressionAstNode = site.root;
    while (receiver.$kind === 'Paren') receiver = receiver.expression;
    const root = receiver === node ? row : rows.find(candidate =>
      candidate.bindingProductHandle === row.bindingProductHandle && candidate.scopeProductHandle === row.scopeProductHandle
      && candidate.occurrence.expression === receiver && candidate.contextKind === row.contextKind);
    const field = root && backingField(store, selected, root);
    if (!field) return null;
    const uses = bindings.accessUses().filter(use => use.resolutionHandle === row.detailHandle);
    if (!uses.length || uses.some(use => use.role !== RuntimeExpressionAccessRole.Read)) return null;
    const storage = parameterStorageReads(app, field, owner);
    if (!storage || storage.reads.length !== 1) return null;
    const read = storage.reads[0]!;
    if (answer && (answer.read !== read || answer.key !== site.key)) return null;
    const selection: ParameterTarget['selection'] = { filePath, start: site.token.start, end: site.token.end };
    answer = { ...storage, read, source, selection, key: site.key };
  }
  return answer;
}

/** A template field is another entrance to its getRouteParameters call.
 * The selected HTML range stays the origin. Examples belong to the call,
 * not necessarily to a value retained by this component. */
export function templateParameterRead(
  store: KernelStore, app: App, selections: readonly Selection[],
  cursor: SemanticRuntimeSourceCursorInput, incoming: boolean,
): SemanticNavigationContext | null {
  if (selections.length !== 1 || cursor.offset == null) return null;
  const selected = selections[0]!;
  const target = readAt(store, app, selected, path.resolve(app.project.workspaceRootDir, cursor.filePath), cursor.offset);
  if (!target || uncertainBindingAtCursor(store, [selected.resource], cursor)) return null;
  return readContext(store, app, target, incoming);
}
