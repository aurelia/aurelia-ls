import type { DiWorldConstructionEmission } from '../di/world-construction.js';
import type { DiResourceSlotExclusion } from '../di/world-construction.js';
import type { Container } from '../di/container.js';
import type {
  IdentityHandle,
  ProductHandle,
} from '../kernel/handles.js';
import type {
  BuiltInResourceEmission,
  ConfiguredBuiltInResourceCatalogEmission,
} from '../resources/built-in-resource-catalog-materializer.js';
import { CustomElementDefinition } from '../resources/custom-element-definition.js';
import type { ResourceDefinitionIndex } from '../resources/resource-definition-index.js';
import {
  readRuntimeResourceKey,
  ResourceDefinitionKind,
} from '../resources/resource-kind.js';
import {
  TemplateResourceScopeExclusion,
  TemplateResourceScopeExclusionReason,
  TemplateResourceScopeLane,
  TemplateResourceScopeBlockedLookup,
  TemplateResourceScopeLookup,
  TemplateResourceScopeResolution,
} from '../template/compiler-world.js';
import {
  TemplateResourceVisibilityKind,
  TemplateVisibleResource,
} from '../template/compiler-world-reference.js';
import {
  visibleResourceForDefinition,
} from '../template/resource-scope-builder.js';
import type { AppRoot } from './app-root.js';

/**
 * Computes the resource surface visible to one compiler world from DI resource slots plus app-local definitions.
 *
 * Configuration and DI decide which registration effects exist. This class only projects those effects into the
 * compiler-world resource scope shape and retains the app root as an owner. AppRoot creates a child container;
 * like any other component its dependencies belong to its own derived world, not the shared DI lookup table.
 */
export class AppWorldResourceVisibilityComposer {
  construct(
    container: Container,
    diWorld: DiWorldConstructionEmission,
    configuredResources: ConfiguredBuiltInResourceCatalogEmission,
    resourceDefinitions: ResourceDefinitionIndex | null,
    appRoot: AppRoot | null,
  ): TemplateResourceScopeResolution {
    const frame = new AppWorldResourceVisibilityFrame(
      container,
      diWorld,
      configuredResources,
      resourceDefinitions,
      appRoot,
    );
    frame.addContainerResources();
    frame.addContainerBlockedLookups();
    frame.addContainerResourceExclusions();
    frame.retainRootOwnerResource();
    return frame.toResolution();
  }
}

class AppWorldResourceVisibilityFrame {
  private readonly resources: TemplateVisibleResource[] = [];
  private readonly exclusions: TemplateResourceScopeExclusion[] = [];
  // Parsed keys can carry a product without a projectable definition. They count for exclusions
  // but must not authorize folding later keys into aliases of the first one.
  private readonly resolvedProducts = new Set<ProductHandle>();
  private readonly winnerByLookupKey = new Map<string, VisibleResourceWinner>();
  private readonly winnerByResourceProduct = new Map<ProductHandle, VisibleResourceWinner>();
  private readonly blockedByLookupKey = new Map<string, TemplateResourceScopeBlockedLookup>();
  private readonly configuredResourceByProduct: ReadonlyMap<ProductHandle, BuiltInResourceEmission>;

  constructor(
    readonly container: Container,
    readonly diWorld: DiWorldConstructionEmission,
    configuredResources: ConfiguredBuiltInResourceCatalogEmission,
    readonly resourceDefinitions: ResourceDefinitionIndex | null,
    readonly appRoot: AppRoot | null,
  ) {
    this.configuredResourceByProduct = configuredResourcesByProduct(configuredResources);
  }

  addContainerResources(): void {
    for (const visibleSlot of visibleResourceSlotsForContainer(this.container)) {
      this.addVisibleSlotResource(visibleSlot);
    }
  }

  addContainerBlockedLookups(): void {
    for (const blocked of visibleBlockedResourceLookupsForContainer(this.container)) {
      if (this.winnerByLookupKey.has(blocked.lookupKey) || this.blockedByLookupKey.has(blocked.lookupKey)) {
        continue;
      }
      this.blockedByLookupKey.set(blocked.lookupKey, blocked);
    }
  }

  addContainerResourceExclusions(): void {
    for (const visibleExclusion of visibleResourceSlotExclusionsForContainer(this.container, this.diWorld)) {
      this.addVisibleSlotExclusion(visibleExclusion);
    }
  }

  toResolution(): TemplateResourceScopeResolution {
    const lookups = [...this.winnerByLookupKey].map(([lookupKey, winner]) => new TemplateResourceScopeLookup(
      lookupKey,
      winner.resource,
      winner.lane,
      winner.sourceAddressHandle,
    ));
    return new TemplateResourceScopeResolution(
      this.resources,
      terminalAppScopeExclusions(this.exclusions, this.winnerByLookupKey),
      lookups,
      [...this.blockedByLookupKey.values()],
    );
  }

  private addVisibleSlotResource(visibleSlot: VisibleContainerResourceSlot): void {
    if (this.winnerByLookupKey.has(visibleSlot.resourceKey)) {
      this.recordVisibleSlotConflict(visibleSlot);
      return;
    }
    if (this.addConfiguredResourceForSlot(visibleSlot)
      || this.addDefinitionResourceForSlot(visibleSlot)) {
      return;
    }
    this.addParsedKeyResourceForSlot(visibleSlot);
  }

  private addConfiguredResourceForSlot(visibleSlot: VisibleContainerResourceSlot): boolean {
    const configuredResource = visibleSlot.resourceProductHandle == null
      ? null
      : this.configuredResourceByProduct.get(visibleSlot.resourceProductHandle) ?? null;
    if (configuredResource == null || configuredResource.resource.productHandle == null) {
      return false;
    }
    if (this.resolvedProducts.has(configuredResource.resource.productHandle)) {
      this.rememberNormalizedSlot(visibleSlot, configuredResource.resource.productHandle);
      return true;
    }
    this.resolvedProducts.add(configuredResource.resource.productHandle);
    const resource = new TemplateVisibleResource(
      configuredResource.resource.resourceKind,
      configuredResource.resource.name,
      configuredResource.resource.aliases,
      configuredResource.resource.productHandle,
      configuredResource.resource.identityHandle,
      configuredResource.definition?.productHandle ?? null,
      visibleSlot.visibilityKind,
      visibleSlot.sourceAddressHandle ?? configuredResource.resource.sourceAddressHandle,
    );
    this.rememberWinner(visibleSlot, resource);
    return true;
  }

  private addDefinitionResourceForSlot(visibleSlot: VisibleContainerResourceSlot): boolean {
    const resourceDefinition = this.resourceDefinitions?.lookupByProduct(visibleSlot.resourceProductHandle) ?? null;
    if (resourceDefinition == null) {
      return false;
    }
    if (
      resourceDefinition.productHandle != null
      && this.resolvedProducts.has(resourceDefinition.productHandle)
    ) {
      this.rememberNormalizedSlot(visibleSlot, resourceDefinition.productHandle);
      return true;
    }
    const resource = visibleResourceForDefinition(
      resourceDefinition,
      visibleSlot.visibilityKind,
      visibleSlot.sourceAddressHandle,
    );
    if (resource == null) return false;
    if (resource.resourceProductHandle != null) {
      this.resolvedProducts.add(resource.resourceProductHandle);
    }
    this.rememberWinner(visibleSlot, resource);
    return true;
  }

  private addParsedKeyResourceForSlot(visibleSlot: VisibleContainerResourceSlot): void {
    const parsedKey = readRuntimeResourceKey(visibleSlot.resourceKey);
    if (parsedKey == null || parsedKey.resourceKind === ResourceDefinitionKind.BindingCommand) {
      return;
    }
    const resource = new TemplateVisibleResource(
      parsedKey.resourceKind,
      parsedKey.name,
      [],
      visibleSlot.resourceProductHandle,
      visibleSlot.resourceIdentityHandle,
      null,
      visibleSlot.visibilityKind,
      visibleSlot.sourceAddressHandle,
    );
    this.rememberWinner(visibleSlot, resource);
  }

  retainRootOwnerResource(): void {
    const rootDefinition = rootComponentDefinition(this.appRoot, this.resourceDefinitions);
    if (rootDefinition?.productHandle == null || this.winnerByResourceProduct.has(rootDefinition.productHandle)) return;
    const root = visibleResourceForDefinition(
      rootDefinition,
      TemplateResourceVisibilityKind.AppRoot,
      this.appRoot?.component?.addressHandle ?? rootDefinition.sourceAddressHandle,
    );
    if (root != null) this.resources.unshift(root);
  }

  private addVisibleSlotExclusion(visible: VisibleContainerResourceSlotExclusion): void {
    const loser = this.visibleResourceForSlot({
      resourceKey: visible.exclusion.resourceKey,
      resourceProductHandle: visible.exclusion.excludedResourceProductHandle,
      resourceIdentityHandle: visible.exclusion.excludedResourceIdentityHandle,
      sourceAddressHandle: visible.exclusion.excludedRegistrationSourceAddressHandle,
      keySourceAddressHandle: visible.exclusion.excludedKeySourceAddressHandle,
      visibilityKind: visible.visibilityKind,
    });
    const winnerProductHandle = visible.exclusion.winner.resourceProductHandle;
    const winner = this.winnerByLookupKey.get(visible.exclusion.resourceKey)
      ?? (winnerProductHandle == null
        ? null
        : this.winnerByResourceProduct.get(winnerProductHandle) ?? null);
    if (winner == null || loser == null) {
      return;
    }
    this.exclusions.push(new TemplateResourceScopeExclusion(
      winner.resource.resourceProductHandle != null
        && winner.resource.resourceProductHandle === loser.resourceProductHandle
        ? TemplateResourceScopeExclusionReason.DuplicateProduct
        : TemplateResourceScopeExclusionReason.LookupKeyConflict,
      winner.lane,
      visibilityLane(visible.visibilityKind),
      [visible.exclusion.resourceKey],
      winner.resource,
      loser,
      visible.exclusion.winner.keySourceAddressHandle ?? winner.sourceAddressHandle,
      visible.exclusion.excludedKeySourceAddressHandle ?? loser.sourceAddressHandle,
    ));
  }

  private recordVisibleSlotConflict(visibleSlot: VisibleContainerResourceSlot): void {
    const winner = this.winnerByLookupKey.get(visibleSlot.resourceKey) ?? null;
    const loser = this.visibleResourceForSlot(visibleSlot);
    if (winner == null || loser == null) {
      return;
    }
    const loserLane = visibleSlotLane(visibleSlot);
    const duplicateProduct = winner.resource.resourceProductHandle != null
      && winner.resource.resourceProductHandle === loser.resourceProductHandle;
    // Accepted slots only reveal cross-container fallback. Same-product rows normalize here; true same-container
    // duplicate registrations are retained by the DI exclusion carrier instead.
    if (duplicateProduct) {
      return;
    }
    this.exclusions.push(new TemplateResourceScopeExclusion(
      TemplateResourceScopeExclusionReason.LookupKeyConflict,
      winner.lane,
      loserLane,
      [visibleSlot.resourceKey],
      winner.resource,
      loser,
      winner.sourceAddressHandle,
      loser.sourceAddressHandle,
    ));
  }

  private visibleResourceForSlot(visibleSlot: VisibleContainerResourceSlot): TemplateVisibleResource | null {
    const configuredResource = visibleSlot.resourceProductHandle == null
      ? null
      : this.configuredResourceByProduct.get(visibleSlot.resourceProductHandle) ?? null;
    if (configuredResource?.resource.productHandle != null) {
      return new TemplateVisibleResource(
        configuredResource.resource.resourceKind,
        configuredResource.resource.name,
        configuredResource.resource.aliases,
        configuredResource.resource.productHandle,
        configuredResource.resource.identityHandle,
        configuredResource.definition?.productHandle ?? null,
        visibleSlot.visibilityKind,
        visibleSlot.sourceAddressHandle ?? configuredResource.resource.sourceAddressHandle,
      );
    }
    const definition = this.resourceDefinitions?.lookupByProduct(visibleSlot.resourceProductHandle) ?? null;
    const definitionResource = definition == null
      ? null
      : visibleResourceForDefinition(definition, visibleSlot.visibilityKind, visibleSlot.sourceAddressHandle);
    if (definitionResource != null) {
      return definitionResource;
    }
    const parsedKey = readRuntimeResourceKey(visibleSlot.resourceKey);
    return parsedKey == null || parsedKey.resourceKind === ResourceDefinitionKind.BindingCommand
      ? null
      : new TemplateVisibleResource(
          parsedKey.resourceKind,
          parsedKey.name,
          [],
          visibleSlot.resourceProductHandle,
          visibleSlot.resourceIdentityHandle,
          null,
          visibleSlot.visibilityKind,
          visibleSlot.sourceAddressHandle,
        );
  }

  private rememberNormalizedSlot(
    visibleSlot: VisibleContainerResourceSlot,
    resourceProductHandle: ProductHandle,
  ): void {
    const winner = this.winnerByResourceProduct.get(resourceProductHandle);
    if (winner != null) {
      this.winnerByLookupKey.set(visibleSlot.resourceKey, new VisibleResourceWinner(
        winner.resource,
        visibleSlotLane(visibleSlot),
        visibleSlot.keySourceAddressHandle,
      ));
    }
  }

  // Only a first winner appends a row. Known products spend additional aliases through rememberNormalizedSlot;
  // parsed keys retain their distinct kind/name even if their product is absent or shared. The root owner is
  // the only context-only insertion, so the resulting order needs no second lookup or deduplication pass.
  private rememberWinner(visibleSlot: VisibleContainerResourceSlot, resource: TemplateVisibleResource): void {
    const winner = new VisibleResourceWinner(resource, visibleSlotLane(visibleSlot), visibleSlot.keySourceAddressHandle);
    this.resources.push(resource);
    this.winnerByLookupKey.set(visibleSlot.resourceKey, winner);
    if (resource.resourceProductHandle != null) {
      this.winnerByResourceProduct.set(resource.resourceProductHandle, winner);
    }
  }
}

interface VisibleContainerResourceSlot {
  readonly resourceKey: string;
  readonly resourceProductHandle: ProductHandle | null;
  readonly resourceIdentityHandle: IdentityHandle | null;
  readonly sourceAddressHandle: TemplateVisibleResource['sourceAddressHandle'];
  readonly keySourceAddressHandle: TemplateVisibleResource['sourceAddressHandle'];
  readonly visibilityKind: TemplateResourceVisibilityKind;
}

interface VisibleContainerResourceSlotExclusion {
  readonly exclusion: DiResourceSlotExclusion;
  readonly visibilityKind: TemplateResourceVisibilityKind;
}

class VisibleResourceWinner {
  constructor(
    readonly resource: TemplateVisibleResource,
    readonly lane: TemplateResourceScopeLane,
    readonly sourceAddressHandle: TemplateVisibleResource['sourceAddressHandle'],
  ) {}
}

function visibilityLane(
  visibilityKind: TemplateResourceVisibilityKind,
): TemplateResourceScopeLane {
  return visibilityKind === TemplateResourceVisibilityKind.Inherited
    ? TemplateResourceScopeLane.Inherited
    : TemplateResourceScopeLane.Local;
}

function visibleSlotLane(slot: VisibleContainerResourceSlot): TemplateResourceScopeLane {
  return visibilityLane(slot.visibilityKind);
}

function sameResourceProduct(
  left: TemplateVisibleResource,
  right: TemplateVisibleResource,
): boolean {
  return left.resourceProductHandle != null
    && left.resourceProductHandle === right.resourceProductHandle;
}

function terminalAppScopeExclusions(
  exclusions: readonly TemplateResourceScopeExclusion[],
  winners: ReadonlyMap<string, VisibleResourceWinner>,
): readonly TemplateResourceScopeExclusion[] {
  return exclusions.flatMap((exclusion) => {
    if (
      exclusion.reason !== TemplateResourceScopeExclusionReason.LookupKeyConflict
      || exclusion.lookupKeys.length === 0
    ) return [exclusion];
    const keysByWinner = new Map<VisibleResourceWinner, string[]>();
    for (const lookupKey of exclusion.lookupKeys) {
      const winner = winners.get(lookupKey) ?? null;
      if (winner == null) continue;
      const keys = keysByWinner.get(winner) ?? [];
      keys.push(lookupKey);
      keysByWinner.set(winner, keys);
    }
    return [...keysByWinner].flatMap(([winner, lookupKeys]) =>
      sameResourceProduct(winner.resource, exclusion.loser)
        ? []
        : [new TemplateResourceScopeExclusion(
            exclusion.reason,
            winner.lane,
            exclusion.loserLane,
            lookupKeys,
            winner.resource,
            exclusion.loser,
            winner.sourceAddressHandle,
            exclusion.loserKeySourceAddressHandle,
          )]
    );
  });
}

function configuredResourcesByProduct(
  configuredResources: ConfiguredBuiltInResourceCatalogEmission,
): ReadonlyMap<ProductHandle, BuiltInResourceEmission> {
  const result = new Map<ProductHandle, BuiltInResourceEmission>();
  for (const emission of configuredResources.catalogEmission.resources) {
    if (emission.resource.productHandle != null) {
      result.set(emission.resource.productHandle, emission);
    }
  }
  return result;
}

function rootComponentDefinition(
  appRoot: AppRoot | null,
  resourceDefinitions: ResourceDefinitionIndex | null,
): CustomElementDefinition | null {
  const definition = resourceDefinitions?.lookupByTargetReference(appRoot?.component ?? null) ?? null;
  if (
    !(definition instanceof CustomElementDefinition)
    || definition.productHandle == null
  ) {
    return null;
  }

  return definition;
}

function visibleResourceSlotsForContainer(
  container: Container,
): readonly VisibleContainerResourceSlot[] {
  const slots: VisibleContainerResourceSlot[] = [];

  // Read the actual container surface: runtime-created children are newer than the app-world DI emission.
  for (const slot of container.readResourceSlots()) {
    slots.push({
      resourceKey: slot.resourceKey,
      resourceProductHandle: slot.resourceProductHandle,
      resourceIdentityHandle: slot.resourceIdentityHandle,
      sourceAddressHandle: slot.sourceAddressHandle,
      keySourceAddressHandle: slot.keySourceAddressHandle,
      visibilityKind: TemplateResourceVisibilityKind.Local,
    });
  }

  if (container.root === container) return slots;

  for (const slot of container.root.readResourceSlots()) {
    if (container.hasBlockedResource(slot.resourceKey)) continue;
    slots.push({
      resourceKey: slot.resourceKey,
      resourceProductHandle: slot.resourceProductHandle,
      resourceIdentityHandle: slot.resourceIdentityHandle,
      sourceAddressHandle: slot.sourceAddressHandle,
      keySourceAddressHandle: slot.keySourceAddressHandle,
      visibilityKind: TemplateResourceVisibilityKind.Inherited,
    });
  }

  return slots;
}

function visibleBlockedResourceLookupsForContainer(
  container: Container,
): readonly TemplateResourceScopeBlockedLookup[] {
  const blocked: TemplateResourceScopeBlockedLookup[] = container.readBlockedResourceKeys().map((lookupKey) =>
    new TemplateResourceScopeBlockedLookup(
      lookupKey,
      TemplateResourceScopeLane.Local,
      null,
    )
  );
  const root = container.root;
  if (root === container) return blocked;
  const localKeys = new Set([
    ...container.readResourceSlots().map((slot) => slot.resourceKey),
    ...container.readBlockedResourceKeys(),
  ]);
  for (const lookupKey of root.readBlockedResourceKeys()) {
    if (!localKeys.has(lookupKey)) {
      blocked.push(new TemplateResourceScopeBlockedLookup(
        lookupKey,
        TemplateResourceScopeLane.Inherited,
        null,
      ));
    }
  }
  return blocked;
}

function visibleResourceSlotExclusionsForContainer(
  container: Container,
  diWorld: DiWorldConstructionEmission,
): readonly VisibleContainerResourceSlotExclusion[] {
  const containerProductHandle = container.productHandle;
  const rootProductHandle = container.readRootReference().productHandle;
  const exclusions: VisibleContainerResourceSlotExclusion[] = [];

  for (const exclusion of diWorld.resourceSlotExclusions) {
    if (exclusion.winner.container.productHandle === containerProductHandle) {
      exclusions.push({
        exclusion,
        visibilityKind: TemplateResourceVisibilityKind.Local,
      });
    }
  }

  if (rootProductHandle == null || rootProductHandle === containerProductHandle) {
    return exclusions;
  }

  for (const exclusion of diWorld.resourceSlotExclusions) {
    if (exclusion.winner.container.productHandle === rootProductHandle) {
      exclusions.push({
        exclusion,
        visibilityKind: TemplateResourceVisibilityKind.Inherited,
      });
    }
  }
  return exclusions;
}
