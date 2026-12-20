import { createHash } from 'node:crypto';
import type { SemanticRouterMigrationSource } from '../api/router-migration.js';
import { sourceFileAddressHostPath } from '../boot/source-ownership.js';
import type { AureliaAppWorldProjectEmission } from '../configuration/app-world-project-pass.js';
import type { SemanticFrameworkPlacement, SemanticRouterMigrationTarget } from '../framework/versions.js';
import type { AddressHandle, IdentityHandle, ProductHandle } from '../kernel/handles.js';
import { sourceFileAddressForAddress, sourceSpanAddressForAddress } from '../kernel/source-address.js';
import type { KernelStore } from '../kernel/store.js';
import { ResourceRegistryDependencyKind } from '../resources/resource-reference.js';
import {
  HydrateElementInstruction, InterpolationInstruction, PropertyBindingInstruction, SetPropertyInstruction, TemplateBindingMode,
} from '../template/instruction-ir.js';
import { TemplateProductDetails } from '../template/product-details.js';
import { RuntimeControllerCreationKind } from '../template/runtime-controller.js';
import {
  type RouteConfigContextModel,
  type RouteConfigModel,
  type RouteContextModel,
  type RouterOptionsModel,
  type ViewportCustomElementModel,
} from './model.js';
import { registeredLegacySyntax, routerProviderProblem } from './imperative.js';
import { compositionRisks } from './migration-composition.js';
import { RouteEagerPathGenerationIndex } from './route-eager-path-generation.js';
import type { RouteInstructionOccurrence } from './route-instruction-materialization.js';
import { closedRouteTable } from './route-recognition-materialization.js';
import { routeConfigContextIndex, routeConfigIndex } from './route-topology-index.js';

export interface Placement {
  readonly context: RouteContextModel;
  readonly table: RouteConfigContextModel;
  readonly owner: RouteConfigModel;
  readonly options: RouterOptionsModel;
  readonly parent: Placement | null;
  readonly children: readonly RouteConfigModel[];
  readonly viewports: readonly ViewportCustomElementModel[];
  readonly label: string;
  /** Null when the actual alias or parent parameter requires a live navigation. */
  readonly prefix: string | null;
  readonly closed: boolean;
}

export function rootOf(placement: Placement): Placement {
  while (placement.parent != null) placement = placement.parent;
  return placement;
}

export function joinRoutePath(parent: string, child: string): string {
  return parent && child ? parent + '/' + child : parent || child;
}

/** All indexes are scoped to this answer. Handles are consumed, never returned as portable evidence. */
export class MigrationContexts {
  readonly placement = placementReader(this);
  readonly compositionProblem: ReturnType<typeof compositionRisks>;
  readonly generation: RouteEagerPathGenerationIndex;
  readonly configs: ReadonlyMap<IdentityHandle, RouteConfigModel>;
  readonly placements = new Map<IdentityHandle, Placement>();
  readonly owners = new Map<IdentityHandle, Set<Placement>>();
  readonly occurrences = new Map<ProductHandle, RouteInstructionOccurrence[]>();
  readonly guardOwners = new Map<IdentityHandle, Set<ProductHandle>>();
  readonly roots: Placement[] = [];
  private readonly syntax = new Map<RouterOptionsModel, ReturnType<typeof registeredLegacySyntax>>();
  private readonly providers = new Map<RouterOptionsModel, string | null>();
  private readonly localRegistries = new Set<IdentityHandle>();
  private readonly inputWrites = new Map<Placement, Map<IdentityHandle, Set<string | null>>>();

  constructor(
    readonly store: KernelStore, readonly app: AureliaAppWorldProjectEmission,
    /** Null for one side of a framework comparison: no hypothetical overlay. */
    readonly target: SemanticRouterMigrationTarget | null, readonly signal?: AbortSignal,
    readonly selected?: SemanticRouterMigrationSource,
  ) {
    this.configs = routeConfigIndex(app.routeContexts);
    this.generation = new RouteEagerPathGenerationIndex(app.routeContexts, app.routeRecognizer);
    const tables = routeConfigContextIndex(app.routeContexts);
    const byContext = new Map<IdentityHandle, ViewportCustomElementModel[]>();
    for (const viewport of app.routeRuntimeTopology.readViewports()) {
      const key = viewport.routeContext?.identityHandle;
      if (key != null) append(byContext, key, viewport);
    }
    const conflicts = new Set(app.routeRecognizer.readIssues().map(issue => issue.recognizer.identityHandle));
    const depth = (context: RouteContextModel) => context.routeConfigContext?.identityHandle == null ? 0
      : tables.get(context.routeConfigContext.identityHandle)?.depth ?? 0;
    const contexts = [...app.routeRuntimeTopology.readRouteContexts()].sort((a, b) => depth(a) - depth(b));
    for (const context of contexts) {
      signal?.throwIfAborted();
      const id = context.routeConfigContext?.identityHandle;
      const table = id == null ? null : tables.get(id);
      const owner = table?.config.identityHandle == null ? null : this.configs.get(table.config.identityHandle);
      const options = app.routerOptions.readRouterOptionsForReference(context.options);
      if (table == null || owner == null || options == null) continue;
      const parent = context.parent?.identityHandle == null ? null : this.placements.get(context.parent.identityHandle);
      if (context.parent != null && (parent == null || parent.options !== options)) continue;
      const mountPath = owner.paths[0];
      const prefix = parent == null ? '' : parent.prefix == null || owner.paths.length !== 1 || mountPath == null
        || /[:*]/u.test(mountPath) ? null : joinRoutePath(parent.prefix, mountPath);
      const label = parent == null ? (owner.component?.localName ?? table.friendlyPath) + ' /'
        : parent.label + (parent.parent == null ? '' : '/') + (owner.paths.join('|') || '(empty)');
      const placement: Placement = {
        context, table, owner, options, parent: parent ?? null, prefix, label,
        children: table.childRoutes.flatMap(child => {
          const value = child.identityHandle == null ? null : this.configs.get(child.identityHandle);
          return value == null ? [] : [value];
        }),
        viewports: byContext.get(context.identityHandle) ?? [],
        closed: closedRouteTable(owner, table, this.configs) && !conflicts.has(table.recognizer.identityHandle),
      };
      this.placements.set(context.identityHandle, placement);
      if (parent == null) this.roots.push(placement);
      this.addOwner(owner.component?.resolvedIdentityHandle, placement);
    }
    // A local opaque registry spends its dependencies in a child
    // container. A unique app-root singleton does not prove which router
    // its descendants receive. Include inherited template hosts too.
    const registries = new Set<IdentityHandle>();
    for (const resource of app.templates.resources) {
      const definition = resource.compilation.definition;
      if (definition.target.identityHandle != null && definition.dependencies.some(dep =>
        dep.registryKind === ResourceRegistryDependencyKind.OpaqueRegistry)) {
        registries.add(definition.target.identityHandle);
        this.localRegistries.add(definition.target.identityHandle);
      }
    }
    // Use real component hydrations, not every name in the compiler's
    // scope. A child can itself host another component: collect first so a
    // file's order in the project never decides whether its usage counts.
    interface Host { child: IdentityHandle; inputs: readonly (string | null)[] }
    const children = new Map<ProductHandle, Map<IdentityHandle, Host[]>>();
    for (const resource of app.templates.resources) {
      const definition = resource.compilation.definition.target.identityHandle;
      const root = resource.compilation.compilerWorld.world.appRoot?.productHandle;
      if (definition == null || root == null) continue;
      const appHosts = children.get(root) ?? new Map<IdentityHandle, Host[]>();
      children.set(root, appHosts);
      for (const controller of resource.runtimeAnalysis.runtimeRendering.controllers) {
        if (controller.creationKind !== RuntimeControllerCreationKind.CustomElement) continue;
        const child = controller.viewModel?.identityHandle;
        if (child == null) continue;
        if (registries.size > 0) {
          for (let parent = controller.parent; parent != null; parent = parent.parent) {
            if (parent.viewModel?.identityHandle != null && registries.has(parent.viewModel.identityHandle)) {
              this.localRegistries.add(child);
              break;
            }
          }
        }
        const inputs: (string | null)[] = [];
        const instruction = controller.instructionProductHandle == null ? null
          : store.readProductDetail(TemplateProductDetails.Instruction, controller.instructionProductHandle);
        // Hydration can overwrite an injection after construction. A
        // member can be inherited or exposed under another attribute name;
        // bindable instructions already target the actual property.
        if (instruction instanceof HydrateElementInstruction) {
          for (const key of instruction.bindableInstructionProductHandles) {
            const binding = store.readProductDetail(TemplateProductDetails.Instruction, key);
            if (binding instanceof PropertyBindingInstruction && binding.bindingMode === TemplateBindingMode.FromView) continue;
            inputs.push(binding instanceof SetPropertyInstruction || binding instanceof PropertyBindingInstruction
              ? binding.targetProperty : binding instanceof InterpolationInstruction ? binding.target : null);
          }
        }
        append(appHosts, definition, { child, inputs });
      }
    }
    this.compositionProblem = compositionRisks(store, app, signal, children);
    for (const placement of this.placements.values()) {
      const root = placement.options.appRoot.productHandle;
      const owner = placement.owner.component?.resolvedIdentityHandle;
      if (root == null || owner == null) continue;
      const graph = children.get(root);
      if (!graph?.has(owner)) continue;
      const visited = new Set([owner]);
      const byOwner = new Map<IdentityHandle, Set<string | null>>();
      // Additions to the set are visited once, even in recursive views.
      for (const parent of visited) {
        signal?.throwIfAborted();
        for (const { child, inputs } of graph.get(parent) ?? []) {
          this.addOwner(child, placement);
          visited.add(child);
          if (!inputs.length) continue;
          const writes = byOwner.get(child) ?? new Set<string | null>();
          for (const name of inputs) writes.add(name);
          byOwner.set(child, writes);
        }
      }
      if (byOwner.size) this.inputWrites.set(placement, byOwner);
    }
    for (const occurrence of app.routeInstructions.occurrences) append(this.occurrences, occurrence.attribute, occurrence);
  }

  includes(source: SemanticRouterMigrationSource): boolean {
    const { selected } = this;
    return selected == null || (source.filePath === selected.filePath && source.end > selected.start && source.start < selected.end);
  }

  /** Only the provider under this registration is invariant. Local overrides,
   * receiver provenance and the importer still need their own checks. */
  providerProblem(options: RouterOptionsModel): string | null {
    const cached = this.providers.get(options);
    if (cached !== undefined) return cached;
    const problem = routerProviderProblem(this.app, options);
    this.providers.set(options, problem);
    return problem;
  }

  serviceInputProblem(
    placement: Placement | null, owner: IdentityHandle | null | undefined, fields: readonly string[] | undefined,
  ): string | null {
    if (!placement || owner == null || !fields?.length) return null;
    const writes = this.inputWrites.get(placement)?.get(owner);
    if (!writes) return null;
    const field = fields.find(name => writes.has(name) || writes.has(null));
    return field ? `A component input can overwrite “${field}”. Check the bound router or context before changing this navigation.` : null;
  }

  entrySyntax(options: RouterOptionsModel) {
    let found = this.syntax.get(options);
    if (!found) {
      found = registeredLegacySyntax(this.app, options);
      this.syntax.set(options, found);
    }
    return found;
  }

  hasLocalRegistry(placement: Placement | null, owner: IdentityHandle | null | undefined): boolean {
    if (owner != null && this.localRegistries.has(owner)) return true;
    for (let cursor = placement; cursor != null; cursor = cursor.parent) {
      const id = cursor.owner.component?.resolvedIdentityHandle;
      if (id != null && this.localRegistries.has(id)) return true;
    }
    return false;
  }

  private addOwner(identity: IdentityHandle | null | undefined, placement: Placement): void {
    if (identity == null) return;
    const entries = this.owners.get(identity) ?? new Set<Placement>();
    entries.add(placement);
    this.owners.set(identity, entries);
  }

  source(address: AddressHandle | null | undefined): SemanticRouterMigrationSource | null {
    if (address == null) return null;
    const span = sourceSpanAddressForAddress(this.store, address);
    const file = sourceFileAddressForAddress(this.store, address);
    if (span == null || file == null) return null;
    const filePath = sourceFileAddressHostPath(this.app.project.workspaceRootDir, file);
    if (this.app.project.sourceOwnership.admissionForHostPath(filePath) == null) return null;
    return { filePath, start: span.start, end: span.end };
  }
}

function append<K, T>(map: Map<K, T[]>, key: K, value: T): void {
  const values = map.get(key);
  if (values == null) map.set(key, [value]);
  else values.push(value);
}

/** Match placements by their authored registration and complete chain of
 * mount declarations. Labels, table order and kernel handles can all change
 * between independently materialized app worlds. */
function placementReader(index: MigrationContexts) {
  const cache = new Map<Placement, SemanticFrameworkPlacement | null>();
  return (placement: Placement | null) => {
    if (!placement) return null;
    const cached = cache.get(placement);
    if (cached !== undefined) return cached;
    const registration = index.source(placement.options.registrationSourceAddressHandle);
    if (!registration) return null;
    const chain = [registration];
    for (let cursor: Placement | null = placement; cursor; cursor = cursor.parent) {
      const mount = index.source(cursor.owner.sourceAddressHandle);
      if (mount) chain.push(mount);
      else if (cursor.parent) {
        cache.set(placement, null);
        return null;
      }
    }
    const key = createHash('sha256').update(JSON.stringify(chain)).digest('base64url');
    const result = { ...(chain[1] ?? registration), label: placement.label, key };
    cache.set(placement, result);
    return result;
  };
}
