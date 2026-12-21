import ts from 'typescript';

import type { AureliaAppWorldProjectEmission as App } from '../configuration/app-world-project-pass.js';
import { ConfigurationProductDetails } from '../configuration/product-details.js';
import { BindingContextKind } from '../configuration/scope.js';
import type { ExpressionAstNode } from '../expression/ast.js';
import type { KernelStore } from '../kernel/store.js';
import type { IdentityHandle, HotDetailHandle } from '../kernel/handles.js';
import { instructionScopeLookup } from '../observation/runtime-binding-expression.js';
import { LetBinding, LetBindingTargetContext } from '../template/runtime-binding.js';
import type { TemplateResourceRuntimeAnalysisEmission as Resource } from '../template/template-compilation-project-pass.js';
import { navigationSource } from './migration-context.js';
import type { RouteContextParameterReadModel as Read } from './model.js';
import { parameterStorageReads, type ParameterTarget } from './parameter-target.js';
import type { RuntimeBindingExpressionAccessResolution as Resolution } from '../runtime-expression/runtime-binding-expression-access-resolution.js';
import { RuntimeExpressionAccessRole, RuntimeExpressionAccessTargetResolution } from '../runtime-expression/runtime-expression-access-use.js';
import { ResourceLocalBindings } from '../template/runtime-resource-ownership.js';
import { TypeSystemHotDetails } from '../type-system/product-details.js';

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
function backingField(store: KernelStore, resource: Resource, access: Resolution) {
  const expr = access.occurrence.expression;
  if (expr.$kind !== 'AccessScope' || access.lexicalLocal || !access.scopeProductHandle
    || access.targetResolution !== RuntimeExpressionAccessTargetResolution.Exact || access.targetLinks.length !== 1) return null;
  const scope = store.readProductDetail(ConfigurationProductDetails.BindingScope, access.scopeProductHandle);
  const lookup = scope?.locate(expr.name.name, expr.ancestor);
  if (lookup?.context?.contextKind !== BindingContextKind.ViewModel
    || lookup.context.identityHandle !== resource.runtimeAnalysis.scopes.rootScope.bindingContext.identityHandle) return null;
  const handle = lookup.slot?.targetTypeMemberHandle;
  if (!handle || handle !== access.targetLinks[0]!.targetTypeMemberHandle) return null;
  const member = store.readHotDetail(TypeSystemHotDetails.TypeMember, handle);
  const declarations = member?.carrier?.declarations;
  const field = declarations?.length === 1 ? declarations[0] : null;
  return field && ts.isPropertyDeclaration(field) ? field : null;
}

/** A computed assignment to the VM may select a different checker member
 * projection from the one on the read. Use the actual receiving context
 * and closed keys. Null means an open key, not a literal field name. */
function recordWrite(store: KernelStore, resource: Resource, row: Resolution, writes: Set<string | null>) {
  const expr = row.occurrence.expression;
  if (expr.$kind === 'AccessScope') {
    if (backingField(store, resource, row)) writes.add(expr.name.name);
    return;
  }
  if (expr.$kind !== 'AccessKeyed' || expr.object.$kind !== 'AccessThis' || !row.scopeProductHandle) return;
  const scope = store.readProductDetail(ConfigurationProductDetails.BindingScope, row.scopeProductHandle);
  const target = scope?.locateThis(expr.object.ancestor);
  if (target?.context?.identityHandle !== resource.runtimeAnalysis.scopes.rootScope.bindingContext.identityHandle) return;
  if (expr.key.$kind === 'PrimitiveLiteral' && typeof expr.key.value === 'string') {
    writes.add(expr.key.value);
    return;
  }
  if (row.targetLinks.length === 0 || (row.targetResolution !== RuntimeExpressionAccessTargetResolution.Finite
    && row.targetResolution !== RuntimeExpressionAccessTargetResolution.Exact)) {
    writes.add(null);
    return;
  }
  for (const link of row.targetLinks) {
    const member = link.targetTypeMemberHandle && store.readHotDetail(TypeSystemHotDetails.TypeMember, link.targetTypeMemberHandle);
    writes.add(member?.name ?? null);
  }
}

interface TemplateSites {
  readonly targets: readonly ParameterTarget[];
  readonly writes: ReadonlySet<string | null>;
}

const byEmission = new WeakMap<App, Map<IdentityHandle, Map<Resource, TemplateSites>>>();

/** One generation, one routed owner. Do not mix template access rows across
 * owners of a shared HTML file, even when they declare identical field names. */
function forOwner(store: KernelStore, app: App, owner: IdentityHandle) {
  let index = byEmission.get(app);
  if (!index) {
    index = new Map<IdentityHandle, Map<Resource, TemplateSites>>();
    byEmission.set(app, index);
  }
  let entries = index.get(owner);
  if (entries) return entries;
  entries = new Map<Resource, TemplateSites>();
  if (app.routeContextParameterReads.readRouteContextParameterReads().some(read =>
    (read.component?.resolvedIdentityHandle ?? read.component?.identityHandle) === owner)) {
    for (const resource of [...app.templates.resources, ...app.templates.authoringResources]) {
      if (resource.compilation.definition.target.identityHandle === owner) {
        entries.set(resource, collect(store, app, owner, resource));
      }
    }
  }
  index.set(owner, entries);
  return entries;
}

function collect(store: KernelStore, app: App, owner: IdentityHandle, resource: Resource): TemplateSites {
  const bindings = new ResourceLocalBindings(store, resource);
  const rows = bindings.accessResolutions();
  const readable = new Set<HotDetailHandle>();
  const written = new Set<HotDetailHandle>();
  const writes = new Set<string | null>();
  const scopes = new Map<ExpressionAstNode, Resolution[]>();
  for (const use of bindings.accessUses()) {
    if (!use.resolutionHandle) continue;
    if (use.role === RuntimeExpressionAccessRole.Read) readable.add(use.resolutionHandle);
    if (use.role === RuntimeExpressionAccessRole.WriteTarget || use.role === RuntimeExpressionAccessRole.ReadWriteTarget) {
      written.add(use.resolutionHandle);
    }
  }
  for (const row of rows) {
    const node = row.occurrence.expression;
    if (written.has(row.detailHandle)) recordWrite(store, resource, row, writes);
    if (node.$kind !== 'AccessScope') continue;
    const entries = scopes.get(node) ?? [];
    entries.push(row);
    scopes.set(node, entries);
  }

  // A ref or two-way assignment can replace a stored object. A let
  // writing to the VM has a target but no assignment expression.
  const { scopes: bindingScopes, runtimeRendering } = resource.runtimeAnalysis;
  const lets = bindings.bindings().filter((binding): binding is LetBinding =>
    binding instanceof LetBinding && binding.targetContext === LetBindingTargetContext.BindingContext);
  if (lets.length) {
    const lookup = instructionScopeLookup(bindingScopes.instructionScopes);
    for (const binding of lets) {
      const scope = lookup.scopeForBinding(runtimeRendering, binding);
      if (!scope || scope.bindingContext.identityHandle === bindingScopes.rootScope.bindingContext.identityHandle) {
        writes.add(binding.target);
      }
    }
  }

  const targets: ParameterTarget[] = [];
  if (writes.has(null)) return { targets, writes };
  // Two-way bindings publish separate read and assignment resolutions
  // for one authored occurrence. Never present just the read half.
  const assigned = new Set(rows.filter(row => written.has(row.detailHandle)).map(row => row.occurrence.detailHandle));
  for (const row of rows) {
    if (!readable.has(row.detailHandle) || assigned.has(row.occurrence.detailHandle)) continue;
    const node = row.occurrence.expression;
    const site = operand(node);
    if (!site) continue;
    let receiver: ExpressionAstNode = site.root;
    while (receiver.$kind === 'Paren') receiver = receiver.expression;
    const root = receiver === node ? row : scopes.get(receiver)?.find(candidate =>
      candidate.bindingProductHandle === row.bindingProductHandle && candidate.scopeProductHandle === row.scopeProductHandle
      && candidate.contextKind === row.contextKind);
    const field = root && backingField(store, resource, root);
    if (!field) continue;
    const storage = parameterStorageReads(app, field, owner);
    if (!storage || storage.reads.length !== 1 || storage.storageMembers.some(name => writes.has(name))) continue;
    const source = navigationSource(store, app, row.sourceAddressHandle);
    if (!source || site.token.start < source.start || site.token.end > source.end || site.token.start >= site.token.end) continue;
    const selection = { filePath: source.filePath, start: site.token.start, end: site.token.end };
    targets.push({ ...storage, read: storage.reads[0]!, source, selection, key: site.key });
  }
  return { targets, writes };
}

export function templateParameterTargetAt(
  store: KernelStore, app: App, resource: Resource, filePath: string, offset: number,
): ParameterTarget | null {
  const owner = resource.compilation.definition.target.identityHandle;
  if (!owner) return null;
  let answer: ParameterTarget | null = null;
  for (const target of forOwner(store, app, owner).get(resource)?.targets ?? []) {
    const { selection } = target;
    if (selection.filePath !== filePath || offset < selection.start || offset >= selection.end) continue;
    if (answer && (answer.read !== target.read || answer.key !== target.key)) return null;
    answer = target;
  }
  return answer;
}

/** HTML may be the only consumer of an optional or untyped key. A use asks
 * which value, if any, the selected instruction supplies; it cannot create it. */
export function* templateParameterKeys(store: KernelStore, app: App, read: Read) {
  const owner = read.component?.resolvedIdentityHandle ?? read.component?.identityHandle;
  if (!owner) return;
  for (const { targets } of forOwner(store, app, owner).values()) {
    for (const target of targets) if (target.read === read && target.key != null) yield target.key;
  }
}

export function templateParameterWrite(
  store: KernelStore, app: App, owner: IdentityHandle, fields: readonly string[] | undefined,
): string | null {
  if (!fields?.length) return null;
  for (const { writes } of forOwner(store, app, owner).values()) {
    const name = fields.find(field => writes.has(null) || writes.has(field));
    if (name) return `A template binding can replace “${name}”. Check the value at the time of this read.`;
  }
  return null;
}
