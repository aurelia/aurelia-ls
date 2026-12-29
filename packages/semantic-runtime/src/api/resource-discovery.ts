import { createHash } from 'node:crypto';
import type { AureliaAppWorldProjectEmission, AureliaTemplateOwnershipEmission } from '../configuration/app-world-project-pass.js';
import {
  semanticSourceReferenceHostPath,
} from '../boot/source-ownership.js';
import { ResolvedEvaluationModuleSourceScope } from '../evaluation/package-origin.js';
import {
  registrationHidingOpenSeamsForContainers,
  registrationOpenSeamCanHideResource,
} from '../di/registration-open-pressure.js';
import type { AddressHandle, IdentityHandle, ProductHandle } from '../kernel/handles.js';
import {
  AureliaResourceIdentity,
  TypeScriptDeclarationIdentity,
} from '../kernel/identity.js';
import type { KernelStore } from '../kernel/store.js';
import type { BuiltInResource, BuiltInResourceCatalog } from '../resources/built-in-resources.js';
import {
  BuiltInResourcePackage,
  builtInResourcePackageModuleSpecifier,
} from '../resources/built-in-resources.js';
import type { FullResourceDefinition } from '../resources/resource-definition.js';
import {
  taxonomyResourceKindForDefinition,
} from '../resources/resource-definition.js';
import { ResourceDefinitionHeaderEmission } from '../resources/resource-definition-header-emission.js';
import {
  registrationResourceKindFor,
  runtimeResourceKeyForKind,
} from '../resources/resource-kind.js';
import type { ResourceDefinitionKind } from '../resources/resource-kind.js';
import {
  TemplateResourceVisibilityKind,
  TemplateVisibleResourceSet,
  type TemplateVisibleResource,
} from '../template/compiler-world-reference.js';
import {
  readVisibleTemplateResourceDefinition,
  readVisibleTemplateResourceHeader,
} from '../template/compiler-resource-lookup.js';
import {
  templateResourceCursorSelections,
  type TemplateResourceCursorSelection,
} from './template-completion.js';
import {
  SEMANTIC_RESOURCE_INVENTORY_KINDS,
  SemanticResourceInventoryCatalogOwnerKind,
  SemanticResourceInventoryLocalityKind,
  SemanticResourceInventoryMetadataState,
  SemanticResourceInventoryNavigationRole,
  SemanticResourceInventoryOriginKind,
  SemanticResourceNavigationUnavailableReason,
  SemanticRuntimeAnswerCoverage,
  SemanticRuntimeAnswerResult,
  SemanticRuntimeAnswerSelection,
  SemanticTemplateResourceAvailabilityState,
  type SemanticResourceInventoryCompleteness,
  type SemanticResourceInventoryKind,
  type SemanticResourceInventoryOrigin,
  type SemanticResourceInventoryResult,
  type SemanticResourceInventoryRow,
  type SemanticResourceInventorySources,
  type SemanticRuntimeAnswer,
  type SemanticRuntimePageInput,
  type SemanticRuntimePageResult,
  type SemanticRuntimeSourceCursorInput,
  type SemanticTemplateResourceAvailabilityResult,
  type SemanticTemplateResourceScopeCandidate,
} from './contracts.js';
import {
  answer,
  pageProjectedRows,
} from './answer-helpers.js';
import { ManagedSemanticWorkspaceOperationScope } from './managed-operation-scope.js';
import {
  readResourceDefinitionCoreProjection,
  readResourceDefinitionSourceProjection,
  type ResourceDefinitionCoreProjection,
  type ResourceDefinitionSourceProjection,
} from './resource-projections.js';
import {
  describeAddress,
  semanticExactSourceReference,
  semanticSourceReferenceKey,
  type SemanticSourceReference,
} from './source-reference.js';
import { resolveSemanticSourceCursor } from './source-cursor.js';

interface BuiltInResourceFacts {
  readonly resource: BuiltInResource;
  readonly catalog: BuiltInResourceCatalog;
}

type ResourceInventoryLocalityEvidence =
  | { readonly kind: 'unknown' }
  | { readonly kind: 'non-local' }
  | {
    readonly kind: 'local';
    readonly ownerHandle: IdentityHandle | ProductHandle;
  };

const unknownLocalityEvidence: ResourceInventoryLocalityEvidence = { kind: 'unknown' };
const nonLocalityEvidence: ResourceInventoryLocalityEvidence = { kind: 'non-local' };

function localTemplateLocalityEvidence(
  ownerHandle: IdentityHandle | ProductHandle,
): ResourceInventoryLocalityEvidence {
  return { kind: 'local', ownerHandle };
}

/** @internal Exact convergence rule for the independent resource-inventory evidence lanes. */
export function mergeResourceInventoryLocalityEvidence(
  current: ResourceInventoryLocalityEvidence,
  incoming: ResourceInventoryLocalityEvidence,
  candidateLabel = 'resource inventory candidate',
): ResourceInventoryLocalityEvidence {
  if (current.kind === 'unknown') return incoming;
  if (incoming.kind === 'unknown') return current;
  if (current.kind === 'non-local' && incoming.kind === 'non-local') return current;
  if (
    current.kind === 'local'
    && incoming.kind === 'local'
    && current.ownerHandle === incoming.ownerHandle
  ) {
    return current;
  }
  throw new Error(
    `${candidateLabel} merged conflicting locality evidence '${localityEvidenceText(current)}' and '${localityEvidenceText(incoming)}'.`,
  );
}

function localityEvidenceText(evidence: ResourceInventoryLocalityEvidence): string {
  return evidence.kind === 'local' ? `local:${evidence.ownerHandle}` : evidence.kind;
}

class ResourceInventoryCandidate {
  firstAliases: readonly string[] | null = null;
  firstVisibilityAddress: AddressHandle | null = null;
  hasOpenVisibility = false;
  localOrdinal = 0;
  localOwner: ResourceInventoryCandidate | null = null;
  builtIn: BuiltInResourceFacts | null = null;
  definition: FullResourceDefinition | null = null;
  header: ResourceDefinitionHeaderEmission | BuiltInResource | null = null;
  private localityEvidence: ResourceInventoryLocalityEvidence = unknownLocalityEvidence;
  identityKey: string | null = null;

  constructor(
    readonly internalKey: string,
    readonly resourceKind: SemanticResourceInventoryKind,
    readonly name: string,
    readonly resourceIdentityHandle: IdentityHandle | null,
    readonly resourceProductHandle: ProductHandle | null,
    readonly definitionProductHandle: ProductHandle | null,
  ) {}

  get localOwnerHandle(): IdentityHandle | ProductHandle | null {
    return this.localityEvidence.kind === 'local' ? this.localityEvidence.ownerHandle : null;
  }

  mergeLocalityEvidence(incoming: ResourceInventoryLocalityEvidence): void {
    this.localityEvidence = mergeResourceInventoryLocalityEvidence(
      this.localityEvidence,
      incoming,
      `Resource inventory candidate '${this.resourceKind}:${this.name}'`,
    );
  }
}

interface ResourceInventoryProjection {
  readonly rows: readonly SemanticResourceInventoryRow[];
  readonly completeness: SemanticResourceInventoryCompleteness;
  readonly page: SemanticRuntimePageResult;
}

/** @internal Finalized emission facts only. Never retain the builder's projected rows, sources or type surfaces. */
export type ResourceInventoryIssuer = AureliaAppWorldProjectEmission | AureliaTemplateOwnershipEmission;

export interface PreparedResourceInventory {
  readonly orderedCandidates: readonly ResourceInventoryCandidate[];
  readonly completeness: SemanticResourceInventoryCompleteness;
  readonly mountedCatalog: boolean;
}

interface ResourceInventoryCandidateProjectionBasis {
  readonly sources: SemanticResourceInventorySources;
  readonly targetIdentityHandle: IdentityHandle | null;
  readonly identityKey: string;
  readonly origin: SemanticResourceInventoryOrigin;
  readonly orderingKey: string;
}

interface TypeScriptResourceIdentityBasis {
  readonly values: readonly unknown[];
  readonly groupingKey: string;
}

/** Project the selected app's resource definitions and effective compiler catalogs without leaking kernel handles. */
export function readSemanticResourceInventory(
  emission: ResourceInventoryIssuer,
  store: KernelStore,
  page?: SemanticRuntimePageInput,
  includeTypeSurfaces = false,
  useMountedCatalog = false,
): SemanticRuntimeAnswer<SemanticResourceInventoryResult> {
  const mounted = useMountedCatalog && !includeTypeSurfaces
    ? 'templates' in emission ? emission.templates.mountedCatalog : emission.mountedCatalog
    : null;
  if (!mounted && !('templates' in emission)) throw new Error('Resource inventory requires a complete compiler catalog.');
  const projection = new ResourceInventoryBuilder(emission, store, includeTypeSurfaces, mounted).read(page);
  const coverage = resourceInventoryCoverage(
    projection.completeness,
    emission.project.sourceDiscovery?.truncated === true,
  );
  return answer(
    SemanticRuntimeAnswerResult.Answered,
    `Returned ${projection.rows.length} of ${projection.page.totalRows} runtime resource row(s) for ${emission.project.projectKey}.`
      + (coverage !== SemanticRuntimeAnswerCoverage.Truncated ? ''
        : emission.project.sourceDiscovery?.skippedDirectoryCycle
          ? ' Source discovery skipped a directory cycle, so resource coverage is truncated.'
          : ' Source discovery stopped at its configured file guardrail, so resource coverage is truncated.'),
    {
      displayText: resourceInventoryDisplayText(
        projection.rows,
        projection.page.totalRows,
        projection.completeness,
        coverage,
      ),
      projectKey: emission.project.projectKey,
      projectRoot: emission.project.rootDir,
      typeSurfacesIncluded: includeTypeSurfaces,
      rows: projection.rows,
      completeness: projection.completeness,
    },
    {
      selection: SemanticRuntimeAnswerSelection.NotApplicable,
      coverage,
      page: projection.page,
    },
  );
}

/** Project the effective resource scope for every equally specific compiled-template candidate at one cursor. */
export function readSemanticTemplateResourceAvailability(
  workspaceRootDir: string,
  emission: AureliaAppWorldProjectEmission,
  store: KernelStore,
  cursor: SemanticRuntimeSourceCursorInput | null | undefined,
  requestedScopeIdentityKey: string | null | undefined,
  includeTypeSurfaces = false,
): SemanticRuntimeAnswer<SemanticTemplateResourceAvailabilityResult> {
  // A scoped app can answer only after proving both the cursor and the complete
  // mounted compiler catalog. Its runtime resources are not a project inventory.
  const inventory = new ResourceInventoryBuilder(emission, store, includeTypeSurfaces, emission.templates.mountedCatalog);
  inventory.collect();
  const completeness = inventory.completeness();
  const sourceDiscoveryTruncated = emission.project.sourceDiscovery?.truncated === true;
  const sourceDiscoveryCoverage = sourceDiscoveryTruncated
    ? SemanticRuntimeAnswerCoverage.Truncated
    : SemanticRuntimeAnswerCoverage.Complete;
  const emptyValue = (
    displayText: string,
    candidates: readonly SemanticTemplateResourceScopeCandidate[] = [],
  ): SemanticTemplateResourceAvailabilityResult => ({
    displayText,
    projectKey: emission.project.projectKey,
    projectRoot: emission.project.rootDir,
    typeSurfacesIncluded: includeTypeSurfaces,
    selectedTemplate: null,
    candidates,
    rows: [],
    completeness,
  });
  if (cursor == null) {
    return answer(
      SemanticRuntimeAnswerResult.Answered,
      'Template resource availability requires a source cursor.',
      emptyValue('No template cursor was supplied.'),
      {
        selection: SemanticRuntimeAnswerSelection.Absent,
        coverage: sourceDiscoveryCoverage,
      },
    );
  }
  const resolution = resolveSemanticSourceCursor(
    emission.project,
    cursor,
    emission.project.inputGeneration.host,
  );
  if (resolution.cursor?.offset == null) {
    const summary = resolution.summary ?? 'The supplied template cursor could not be resolved.';
    return answer(
      SemanticRuntimeAnswerResult.Answered,
      summary,
      emptyValue(summary),
      {
        selection: SemanticRuntimeAnswerSelection.Absent,
        coverage: sourceDiscoveryCoverage,
      },
    );
  }

  const selections = templateResourceCursorSelections(
    store,
    emission,
    resolution.cursor.filePath,
    resolution.cursor.offset,
  );
  const selectedScopes = distinctTemplateScopeSelections(
    selections.map((selection) => templateScopeSelection(emission, store, inventory, selection)),
  );
  if (selectedScopes.length === 0) {
    return answer(
      SemanticRuntimeAnswerResult.Answered,
      'No compiled template resource was available for the supplied source cursor.',
      emptyValue('No compiled template owns this cursor.'),
      {
        selection: SemanticRuntimeAnswerSelection.Absent,
        coverage: sourceDiscoveryCoverage,
      },
    );
  }
  const requestedScope = requestedScopeIdentityKey == null
    ? null
    : selectedScopes.find((selection) => selection.candidate.scopeIdentityKey === requestedScopeIdentityKey) ?? null;
  if (requestedScopeIdentityKey != null && requestedScope == null) {
    const candidates = selectedScopes.map((selection) => selection.candidate);
    return answer(
      SemanticRuntimeAnswerResult.Answered,
      'The requested template compiler scope is not available at the current source cursor.',
      emptyValue('Choose a current template compiler scope before inspecting available resources.', candidates),
      {
        selection: SemanticRuntimeAnswerSelection.Absent,
        coverage: sourceDiscoveryCoverage,
      },
    );
  }
  if (requestedScope == null && selectedScopes.length > 1) {
    const candidates = selectedScopes.map((selection) => selection.candidate);
    return answer(
      SemanticRuntimeAnswerResult.Answered,
      `The source cursor belongs to ${candidates.length} equally specific template compiler scopes.`,
      emptyValue('Choose a template compiler scope before inspecting available resources.', candidates),
      {
        selection: SemanticRuntimeAnswerSelection.Ambiguous,
        coverage: sourceDiscoveryCoverage,
      },
    );
  }

  const selected = requestedScope ?? selectedScopes[0]!;
  const selectedScope = selected.selection.resource.compilation.compilerWorld.resourceScope;
  const exactLookupWinners = TemplateVisibleResourceSet.lookupWinners(selectedScope.lookups);
  // Preserve the established broad-scope presentation order while excluding owner-only and other non-winning rows.
  const rows = selectedScope.resources
    .filter((resource) => exactLookupWinners.has(resource))
    .map((visibleResource) => {
      const resource = inventory.rowForVisibleResource(visibleResource);
      return resource == null
        ? null
        : {
            resource,
            state: visibleResource.visibilityKind === TemplateResourceVisibilityKind.Open
              ? SemanticTemplateResourceAvailabilityState.Open
              : SemanticTemplateResourceAvailabilityState.Available,
            visibilityKind: visibleResource.visibilityKind,
            availabilitySource: describeAddress(store, visibleResource.sourceAddressHandle),
          };
    })
    .filter((row): row is NonNullable<typeof row> => row != null);
  // `completeness` remains project-wide inventory metadata; exact availability must not inherit registration pressure
  // from an unrelated app-root/compiler container.
  const selectedContainerIdentityHandle = selectedScope.container.identityHandle;
  const coverage = sourceDiscoveryTruncated
    ? SemanticRuntimeAnswerCoverage.Truncated
    : rows.some((row) => row.state === SemanticTemplateResourceAvailabilityState.Open)
      || selectedContainerIdentityHandle == null
      || resourceHidingRegistrationOpenSeamsForContainers(emission, [selectedContainerIdentityHandle]).length > 0
      || completeness.unnamedDefinitions > 0
      || completeness.unresolvedModules > 0
      ? SemanticRuntimeAnswerCoverage.Open
      : SemanticRuntimeAnswerCoverage.Complete;
  return answer(
    SemanticRuntimeAnswerResult.Answered,
    `Returned ${rows.length} resource(s) available to ${selected.candidate.definitionName}.`,
    {
      displayText: `${selected.candidate.definitionName}: ${rows.length} available runtime resource(s).`,
      projectKey: emission.project.projectKey,
      projectRoot: emission.project.rootDir,
      typeSurfacesIncluded: includeTypeSurfaces,
      selectedTemplate: selected.candidate,
      candidates: [selected.candidate],
      rows,
      completeness,
    },
    {
      selection: SemanticRuntimeAnswerSelection.Exact,
      coverage,
    },
  );
}

/** @internal Shared exact-identity projection used by bounded resource inquiry families. */
export class ResourceInventoryBuilder {
  private readonly candidates: ResourceInventoryCandidate[] = [];
  private readonly candidatesByHandle = new Map<string, ResourceInventoryCandidate>();
  private readonly candidatesByFallback = new Map<string, ResourceInventoryCandidate>();
  private readonly candidatesByIdentity = new Map<string, ResourceInventoryCandidate>();
  private readonly candidateByVisibleResource = new Map<TemplateVisibleResource, ResourceInventoryCandidate>();
  private readonly projectionBases = new Map<ResourceInventoryCandidate, ResourceInventoryCandidateProjectionBasis>();
  private readonly typescriptIdentityBases = new Map<
    ResourceInventoryCandidate,
    TypeScriptResourceIdentityBasis | null
  >();
  private typescriptOrdinals: ReadonlyMap<ResourceInventoryCandidate, number> | null = null;
  private readonly definitionProjections = new Map<ResourceInventoryCandidate, ResourceDefinitionCoreProjection>();
  private readonly definitionSourceProjections = new Map<ResourceInventoryCandidate, ResourceDefinitionSourceProjection>();
  private readonly rowsByCandidate = new Map<ResourceInventoryCandidate, SemanticResourceInventoryRow>();
  private readonly excludedCompilerSyntax = new Set<string>();
  private unnamedDefinitions = 0;
  private collected = false;

  constructor(
    private readonly emission: ResourceInventoryIssuer,
    private readonly store: KernelStore,
    private readonly includeTypeSurfaces: boolean,
    private readonly mounted?: AureliaAppWorldProjectEmission['templates']['mountedCatalog'],
  ) {}

  private get runtimeTemplates() {
    if (!('templates' in this.emission)) throw new Error('A compiler-only inventory cannot authorize runtime reads.');
    return this.emission.templates;
  }

  read(page?: SemanticRuntimePageInput): ResourceInventoryProjection {
    // Consume a single prepared order, never a previous answer. The ordinary page scope still validates
    // every cursor, and this page's fresh builder projects only its window under its own answer transaction.
    const operation = ManagedSemanticWorkspaceOperationScope.forStore(this.store);
    const previous = operation?.resourceInventory;
    if (operation != null) operation.resourceInventory = undefined;
    const last = page?.cursor == null ? undefined : previous?.get(this.emission);
    const mountedCatalog = this.mounted != null;
    const prepared = last?.mountedCatalog === mountedCatalog ? last : undefined;
    const orderedCandidates = prepared?.orderedCandidates ?? this.collectInOrder();
    const paged = pageProjectedRows(
      orderedCandidates,
      page,
      (candidate) => this.rowForCandidate(candidate),
      {
        unboundCursorBasis: () => [
          'resource-inventory',
          this.emission.project.projectKey,
          this.emission.project.inputGeneration.revision,
          this.emission.preTemplate.analysisDepth,
          this.includeTypeSurfaces,
          orderedCandidates.map((candidate) => this.projectionBasisFor(candidate).orderingKey),
        ],
      },
    );
    const completeness = prepared?.completeness ?? this.completeness();
    if (operation != null && paged.page.nextCursor != null && paged.page.returnedRows > 0) {
      // Weak ownership lets explicit app disposal release its emission even during a long operation.
      operation.resourceInventory = prepared == null
        ? new WeakMap([[this.emission, { orderedCandidates, completeness, mountedCatalog }]])
        : previous;
    }
    return {
      rows: paged.rows,
      completeness: { ...completeness },
      page: paged.page,
    };
  }

  private collectInOrder(): readonly ResourceInventoryCandidate[] {
    this.collect();
    return this.candidates
      .map((candidate, ordinal) => ({
        candidate,
        ordinal,
        orderingKey: this.projectionBasisFor(candidate).orderingKey,
      }))
      .sort((left, right) => left.orderingKey.localeCompare(right.orderingKey) || left.ordinal - right.ordinal)
      .map((entry) => entry.candidate);
  }

  collect(): void {
    if (this.collected) {
      return;
    }
    this.collected = true;
    this.readProjectDefinitions();
    this.readConfiguredBuiltIns();
    this.readCompiledDefinitions();
    this.readProjectHeaders();
    this.readCompilerVisibility();
    this.indexFinalRowIdentities();
  }

  private readProjectDefinitions(): void {
    for (const definition of this.emission.preTemplate.resources.readDefinitions()) {
      if (!isInventoryKind(taxonomyResourceKindForDefinition(definition))) {
        this.rememberExcludedDefinition(definition);
        continue;
      }
      this.applyDefinition(definition, nonLocalityEvidence);
    }
  }

  private readConfiguredBuiltIns(): void {
    const configured = this.emission.preTemplate.appWorld.configuredResources.catalogEmission;
    const catalogsByProduct = new Map(configured.catalogs.map((catalog) => [catalog.productHandle, catalog]));
    for (const builtIn of configured.resources) {
      const catalog = catalogsByProduct.get(builtIn.catalogProductHandle);
      if (catalog == null || !isInventoryKind(builtIn.resource.resourceKind)) {
        continue;
      }
      const candidate = builtIn.definition == null
        ? this.applyHeader(builtIn.resource, nonLocalityEvidence)
        : this.applyDefinition(builtIn.definition, nonLocalityEvidence);
      candidate.builtIn = { resource: builtIn.resource, catalog };
      this.registerCandidateHandles(candidate, {
        resourceIdentityHandle: builtIn.resource.identityHandle,
        resourceProductHandle: builtIn.resource.productHandle,
        definitionProductHandle: builtIn.definition?.productHandle ?? null,
      });
    }
  }

  private readCompiledDefinitions(): void {
    const compilations = this.mounted?.compilations
      ?? [...this.runtimeTemplates.resources, ...this.runtimeTemplates.authoringResources].map(resource => resource.compilation);
    for (const compilation of compilations) {
      const { definition } = compilation;
      if (!isInventoryKind(taxonomyResourceKindForDefinition(definition))) {
        continue;
      }
      const definitionOwner = definition.identityHandle ?? definition.productHandle;
      const localityEvidence = definitionOwner !== compilation.familyOwnerHandle
        ? localTemplateLocalityEvidence(compilation.familyOwnerHandle)
        : nonLocalityEvidence;
      this.applyDefinition(definition, localityEvidence);
    }
  }

  private readProjectHeaders(): void {
    for (const header of this.emission.preTemplate.resources.readDefinitionHeaders()) {
      if (!isInventoryKind(header.resourceKind)) {
        this.rememberExcludedHeader(header);
        continue;
      }
      if (header.primaryName == null) {
        this.unnamedDefinitions += 1;
        continue;
      }
      this.applyHeader(header, nonLocalityEvidence);
    }
  }

  private readCompilerVisibility(): void {
    for (const compilerWorld of this.mounted?.worlds ?? this.runtimeTemplates.compilerWorlds) {
      for (const syntaxResource of compilerWorld.resourceScope.syntaxResources) {
        this.excludedCompilerSyntax.add(internalResourceKey(syntaxResource));
      }
      for (const visibleResource of compilerWorld.resourceScope.resources) {
        this.registerCompilerVisibleResource(visibleResource);
      }
      for (const exclusion of compilerWorld.resourceScope.exclusions) {
        this.registerCompilerVisibleResource(exclusion.winner);
        this.registerCompilerVisibleResource(exclusion.loser);
      }
    }
  }

  private registerCompilerVisibleResource(visibleResource: TemplateVisibleResource): void {
    if (!isInventoryKind(visibleResource.resourceKind)) {
      this.excludedCompilerSyntax.add(internalResourceKey(visibleResource));
      return;
    }
    const candidate = this.candidateForVisibleResource(visibleResource);
    // The same witness can recur in many scopes and exclusions. These
    // reductions are idempotent; keep exact lookups separately by witness.
    candidate.firstAliases ??= visibleResource.aliases;
    candidate.firstVisibilityAddress ??= visibleResource.sourceAddressHandle;
    candidate.hasOpenVisibility ||= visibleResource.visibilityKind === TemplateResourceVisibilityKind.Open;
    this.candidateByVisibleResource.set(visibleResource, candidate);
  }

  private applyDefinition(
    definition: FullResourceDefinition,
    localityEvidence: ResourceInventoryLocalityEvidence,
  ): ResourceInventoryCandidate {
    const resourceKind = taxonomyResourceKindForDefinition(definition);
    if (!isInventoryKind(resourceKind)) {
      throw new Error(`Resource inventory cannot project compiler-syntax definition '${resourceKind}'.`);
    }
    const name = namedDefinitionName(definition);
    const candidate = this.candidateFor({
      resourceKind,
      name,
      resourceIdentityHandle: definition.identityHandle,
      resourceProductHandle: definition.productHandle,
      definitionProductHandle: definition.productHandle,
      sourceAddressHandle: definition.sourceAddressHandle,
    });
    if (candidate.definition == null) {
      candidate.definition = definition;
    } else if (!sameDefinitionProduct(candidate.definition, definition)) {
      throw new Error(
        `Resource inventory candidate '${candidate.resourceKind}:${candidate.name}' merged conflicting definition products '${String(candidate.definition.productHandle)}' and '${String(definition.productHandle)}'.`,
      );
    }
    candidate.mergeLocalityEvidence(localityEvidence);
    return candidate;
  }

  private applyHeader(
    header: ResourceDefinitionHeaderEmission | BuiltInResource,
    localityEvidence: ResourceInventoryLocalityEvidence,
  ): ResourceInventoryCandidate {
    const resourceKind = header.resourceKind;
    if (!isInventoryKind(resourceKind)) {
      throw new Error(`Resource inventory cannot project compiler-syntax header '${resourceKind}'.`);
    }
    const name = header instanceof ResourceDefinitionHeaderEmission
      ? header.primaryName
      : header.name;
    if (name == null) {
      this.unnamedDefinitions += 1;
      throw new Error(`Named resource header '${resourceKind}' has no lookup name.`);
    }
    const candidate = this.candidateFor({
      resourceKind,
      name,
      resourceIdentityHandle: header instanceof ResourceDefinitionHeaderEmission
        ? header.primaryIdentityHandle
        : header.identityHandle,
      resourceProductHandle: header.productHandle,
      definitionProductHandle: null,
      sourceAddressHandle: header.sourceAddressHandle,
    });
    candidate.header ??= header;
    candidate.mergeLocalityEvidence(localityEvidence);
    return candidate;
  }

  private candidateForVisibleResource(visibleResource: TemplateVisibleResource): ResourceInventoryCandidate {
    const fullDefinition = readVisibleTemplateResourceDefinition(this.store, visibleResource);
    if (fullDefinition != null) {
      const candidate = this.applyDefinition(fullDefinition, unknownLocalityEvidence);
      this.registerCandidateHandles(candidate, visibleResource);
      return candidate;
    }
    const detail = readVisibleTemplateResourceHeader(this.store, visibleResource);
    if (
      detail != null
      && (!(detail instanceof ResourceDefinitionHeaderEmission) || detail.primaryName != null)
    ) {
      const candidate = this.applyHeader(detail, unknownLocalityEvidence);
      this.registerCandidateHandles(candidate, visibleResource);
      return candidate;
    }
    // Alias-specific scope/exclusion carriers can retain the underlying resource handles while projecting the
    // surviving or losing alias as `name`. Reuse the already canonicalized inventory candidate by exact handle;
    // alias lookup metadata must never manufacture a second top-level resource identity.
    const handleCandidate = candidateHandleKeys(visibleResource)
      .map((key) => this.candidatesByHandle.get(key) ?? null)
      .find((candidate): candidate is ResourceInventoryCandidate => candidate != null);
    if (handleCandidate != null) {
      if (handleCandidate.resourceKind !== visibleResource.resourceKind) {
        throw new Error(
          `Resource inventory handle for '${handleCandidate.resourceKind}:${handleCandidate.name}' was reused by '${visibleResource.resourceKind}:${visibleResource.name}'.`,
        );
      }
      this.registerCandidateHandles(handleCandidate, visibleResource);
      return handleCandidate;
    }
    const candidate = this.candidateFor({
      resourceKind: visibleResource.resourceKind as SemanticResourceInventoryKind,
      name: visibleResource.name,
      resourceIdentityHandle: visibleResource.resourceIdentityHandle,
      resourceProductHandle: visibleResource.resourceProductHandle,
      definitionProductHandle: visibleResource.definitionProductHandle,
      sourceAddressHandle: visibleResource.sourceAddressHandle,
    });
    candidate.header ??= detail;
    return candidate;
  }

  private candidateFor(input: {
    readonly resourceKind: SemanticResourceInventoryKind;
    readonly name: string;
    readonly resourceIdentityHandle: IdentityHandle | null;
    readonly resourceProductHandle: ProductHandle | null;
    readonly definitionProductHandle: ProductHandle | null;
    readonly sourceAddressHandle: AddressHandle | null;
  }): ResourceInventoryCandidate {
    const handleKeys = candidateHandleKeys(input);
    const fallbackKey = JSON.stringify([
      input.resourceKind,
      input.name,
      semanticSourceReferenceKey(describeAddress(this.store, input.sourceAddressHandle)),
    ]);
    let candidate = handleKeys
      .map((key) => this.candidatesByHandle.get(key) ?? null)
      .find((value): value is ResourceInventoryCandidate => value != null)
      ?? this.candidatesByFallback.get(fallbackKey);
    if (candidate == null) {
      candidate = new ResourceInventoryCandidate(
        `candidate:${this.candidates.length}`,
        input.resourceKind,
        input.name,
        input.resourceIdentityHandle,
        input.resourceProductHandle,
        input.definitionProductHandle,
      );
      this.candidates.push(candidate);
    }
    assertCandidateIdentity(candidate, input.resourceKind, input.name);
    this.candidatesByFallback.set(fallbackKey, candidate);
    this.registerCandidateHandles(candidate, input);
    return candidate;
  }

  private registerCandidateHandles(
    candidate: ResourceInventoryCandidate,
    input: {
      readonly resourceIdentityHandle: IdentityHandle | null;
      readonly resourceProductHandle: ProductHandle | null;
      readonly definitionProductHandle: ProductHandle | null;
    },
  ): void {
    for (const key of candidateHandleKeys(input)) {
      const existing = this.candidatesByHandle.get(key);
      if (existing != null && existing !== candidate) {
        throw new Error(`Resource inventory handle '${key}' resolves to conflicting semantic resources.`);
      }
      this.candidatesByHandle.set(key, candidate);
    }
  }

  rowForVisibleResource(visibleResource: TemplateVisibleResource): SemanticResourceInventoryRow | null {
    this.collect();
    const candidate = this.candidateByVisibleResource.get(visibleResource) ?? null;
    return candidate == null ? null : this.rowForCandidate(candidate);
  }

  /** Public-safe identity for scope discrimination without materializing optional TypeChecker-backed surfaces. */
  identityKeyForVisibleResource(visibleResource: TemplateVisibleResource): string | null {
    this.collect();
    const candidate = this.candidateByVisibleResource.get(visibleResource) ?? null;
    return candidate == null ? null : this.identityKeyForCandidate(candidate);
  }

  rowForIdentityKey(identityKey: string): SemanticResourceInventoryRow | null {
    this.collect();
    const candidate = this.candidatesByIdentity.get(identityKey);
    return candidate == null ? null : this.rowForCandidate(candidate);
  }

  candidateForDefinition(definition: FullResourceDefinition): ResourceInventoryCandidate | null {
    this.collect();
    const resourceKind = taxonomyResourceKindForDefinition(definition);
    const name = namedDefinitionName(definition);
    const candidate = definition.productHandle == null
      ? this.candidates.find((current) => current.definition === definition)
      : this.candidatesByHandle.get(handleKey(definition.productHandle));
    return candidate?.resourceKind === resourceKind
      && candidate.name === name
      && candidate.definition != null
      && sameDefinitionProduct(candidate.definition, definition)
      ? candidate : null;
  }

  identityKeyForCandidate(candidate: ResourceInventoryCandidate): string {
    this.collect();
    return this.projectionBasisFor(candidate).identityKey;
  }

  completeness(): SemanticResourceInventoryCompleteness {
    this.collect();
    return {
      fullDefinitions: this.candidates.filter((candidate) => candidate.definition != null).length,
      headerOnly: this.candidates.filter((candidate) => candidate.definition == null && candidate.header != null).length,
      visibilityOnly: this.candidates.filter((candidate) => candidate.definition == null && candidate.header == null).length,
      localTemplates: this.candidates.filter((candidate) => candidate.localOwnerHandle != null).length,
      excludedCompilerSyntax: this.excludedCompilerSyntax.size,
      unnamedDefinitions: this.unnamedDefinitions,
      unresolvedModules: this.emission.preTemplate.resources.readUnresolvedModules().length,
      openVisibility: this.openVisibilityCount(),
    };
  }

  private openVisibilityCount(): number {
    const openResourceCandidates = this.candidates.filter((candidate) => candidate.hasOpenVisibility).length;
    const containerIdentityHandles = new Set<IdentityHandle>();
    for (const appRoot of this.emission.preTemplate.appWorld.configuration.appRoots) {
      if (appRoot.container.identityHandle != null) {
        containerIdentityHandles.add(appRoot.container.identityHandle);
      }
    }
    for (const compilerWorld of this.mounted?.worlds ?? this.runtimeTemplates.compilerWorlds) {
      containerIdentityHandles.add(compilerWorld.container.identityHandle);
    }
    const blockers = resourceHidingRegistrationOpenSeamsForContainers(this.emission, containerIdentityHandles);
    return openResourceCandidates + blockers.length;
  }

  private rowForCandidate(candidate: ResourceInventoryCandidate): SemanticResourceInventoryRow {
    const existing = this.rowsByCandidate.get(candidate);
    if (existing != null) {
      return existing;
    }
    const basis = this.projectionBasisFor(candidate);
    const definitionProjection = this.definitionProjectionFor(candidate);
    const metadata = definitionProjection == null
      ? this.headerMetadata(candidate)
      : {
          aliases: definitionProjection.aliases,
          bindables: definitionProjection.bindables,
          declarationModes: definitionProjection.declarationModes,
        };
    const identityKey = basis.identityKey;
    const owner = candidate.localOwner;
    const ownerBasis = owner == null ? null : this.projectionBasisFor(owner);
    const ownerRowSource = ownerBasis == null
      ? null
      : ownerBasis.sources.publicName ?? ownerBasis.sources.implementation ?? ownerBasis.sources.declaration;
    const row: SemanticResourceInventoryRow = {
      identityKey,
      projectKey: this.emission.project.projectKey,
      resourceKind: candidate.resourceKind,
      name: candidate.name,
      registrationKey: runtimeResourceKeyForKind(candidate.resourceKind, candidate.name),
      aliases: mapWithOrdinals(metadata.aliases, (alias) => alias.name, (alias, ordinal) => ({
        ...alias,
        identityKey: semanticKey('resource-alias', [
          identityKey,
          alias.name,
          ordinal,
        ]),
        registrationKey: runtimeResourceKeyForKind(candidate.resourceKind, alias.name),
      })),
      bindables: mapWithOrdinals(metadata.bindables, (row) => `${row.name}\u0000${row.attribute}`, (bindable, ordinal) => {
        const navigation = inventoryNavigationSource([
          [bindable.nameSource, SemanticResourceInventoryNavigationRole.BindableName],
          [bindable.attributeSource, SemanticResourceInventoryNavigationRole.BindableAttribute],
          [bindable.propertySource, SemanticResourceInventoryNavigationRole.BindableProperty],
          [bindable.source, SemanticResourceInventoryNavigationRole.BindableDeclaration],
        ]);
        return {
          ...bindable,
          identityKey: semanticKey('resource-bindable', [
            identityKey,
            bindable.name,
            bindable.attribute,
            ordinal,
          ]),
          primary: definitionProjection?.defaultProperty === bindable.name,
          navigationSource: navigation?.source ?? null,
          navigationRole: navigation?.role ?? null,
        };
      }),
      declarationModes: metadata.declarationModes,
      metadataState: definitionProjection != null
        ? SemanticResourceInventoryMetadataState.FullDefinition
        : candidate.header != null
          ? SemanticResourceInventoryMetadataState.HeaderOnly
          : SemanticResourceInventoryMetadataState.VisibilityOnly,
      origin: basis.origin,
      locality: {
        kind: candidate.localOwnerHandle == null
          ? SemanticResourceInventoryLocalityKind.Project
          : SemanticResourceInventoryLocalityKind.LocalTemplate,
        ownerIdentityKey: ownerBasis?.identityKey ?? null,
        ownerName: owner?.name ?? null,
        ownerSource: ownerRowSource,
      },
      sources: basis.sources,
    };
    this.rowsByCandidate.set(candidate, row);
    return row;
  }

  private headerMetadata(candidate: ResourceInventoryCandidate): {
    readonly aliases: ResourceDefinitionCoreProjection['aliases'];
    readonly bindables: ResourceDefinitionCoreProjection['bindables'];
    readonly declarationModes: ResourceDefinitionCoreProjection['declarationModes'];
  } {
    if (candidate.header instanceof ResourceDefinitionHeaderEmission) {
      const header = candidate.header;
      return {
        aliases: header.aliasNames.map((name, index) => ({
          name,
          source: describeAddress(this.store, header.lookupNameSourceAddressHandles[index + 1] ?? null),
        })),
        bindables: [],
        declarationModes: ['header'],
      };
    }
    if (candidate.header != null) {
      return {
        aliases: candidate.header.aliases.map((name) => ({ name, source: null })),
        bindables: [],
        declarationModes: ['header'],
      };
    }
    return {
      aliases: candidate.firstAliases?.map((name) => ({ name, source: null })) ?? [],
      bindables: [],
      declarationModes: [],
    };
  }

  private identityKeyFor(
    candidate: ResourceInventoryCandidate,
    sources: SemanticResourceInventorySources,
  ): string {
    if (candidate.identityKey != null) {
      return candidate.identityKey;
    }
    if (candidate.builtIn != null) {
      candidate.identityKey = semanticKey('framework-resource', [
        candidate.builtIn.catalog.packageId,
        registrationResourceKindFor(candidate.resourceKind),
        candidate.name,
      ]);
      return candidate.identityKey;
    }
    if (candidate.localOwnerHandle != null) {
      const owner = candidate.localOwner;
      const ownerKey = owner == null
        ? semanticKey('unresolved-template-family', [this.emission.project.projectKey, candidate.localOwnerHandle])
        : this.identityKeyFor(owner, this.primaryCandidateSources(owner));
      candidate.identityKey = semanticKey('local-template-resource', [
        ownerKey,
        candidate.resourceKind,
        candidate.name,
        candidate.localOrdinal,
      ]);
      return candidate.identityKey;
    }
    const typescriptBasis = this.typescriptResourceIdentityBasisFor(candidate);
    if (typescriptBasis != null) {
      this.typescriptOrdinals ??= this.typescriptResourceIdentityOrdinals();
      const contenderIndex = this.typescriptOrdinals.get(candidate);
      if (contenderIndex == null) {
        throw new Error(
          `TypeScript resource candidate '${candidate.internalKey}' is absent from its declaration-owner identity group.`,
        );
      }
      candidate.identityKey = contenderIndex === 0
        ? semanticKey('typescript-resource', typescriptBasis.values)
        : semanticKey('typescript-resource', [
            ...typescriptBasis.values,
            'variant',
            contenderIndex - 1,
          ]);
      return candidate.identityKey;
    }
    candidate.identityKey = semanticKey('source-resource', [
      this.emission.project.projectKey,
      candidate.resourceKind,
      candidate.name,
      semanticSourceReferenceKey(sources.publicName ?? sources.implementation ?? sources.declaration),
    ]);
    return candidate.identityKey;
  }

  private typescriptResourceIdentityBasisFor(
    candidate: ResourceInventoryCandidate,
  ): TypeScriptResourceIdentityBasis | null {
    if (this.typescriptIdentityBases.has(candidate)) {
      return this.typescriptIdentityBases.get(candidate) ?? null;
    }
    const declarationIdentity = this.declarationIdentityFor(candidate, this.targetIdentityHandle(candidate));
    if (
      declarationIdentity?.moduleKey == null
      || (declarationIdentity.exportedName == null && declarationIdentity.localName == null)
    ) {
      this.typescriptIdentityBases.set(candidate, null);
      return null;
    }
    const values = [
      declarationIdentity.moduleKey,
      declarationIdentity.exportedName,
      declarationIdentity.localName,
      registrationResourceKindFor(candidate.resourceKind),
    ] as const;
    const basis = {
      values,
      groupingKey: JSON.stringify(values),
    };
    this.typescriptIdentityBases.set(candidate, basis);
    return basis;
  }

  private typescriptResourceIdentityOrdinals(): ReadonlyMap<ResourceInventoryCandidate, number> {
    const groups = new Map<string, ResourceInventoryCandidate[]>();
    for (const candidate of this.candidates) {
      const basis = this.typescriptResourceIdentityBasisFor(candidate);
      if (basis == null) continue;
      const group = groups.get(basis.groupingKey) ?? [];
      group.push(candidate);
      groups.set(basis.groupingKey, group);
    }
    const ordinals = new Map<ResourceInventoryCandidate, number>();
    for (const [key, group] of groups) {
      const fullDefinitions = group.filter((candidate) => candidate.definition != null);
      if (fullDefinitions.length > 1) {
        throw new Error(
          `TypeScript resource declaration-owner group '${key}' retained ${fullDefinitions.length} full definitions; `
            + 'effective resource convergence must select one authoritative definition.',
        );
      }
      // Stable sort preserves encounter order among equal-authority variants.
      group.sort((a, b) => resourceInventoryCandidateAuthority(a) - resourceInventoryCandidateAuthority(b));
      group.forEach((candidate, ordinal) => ordinals.set(candidate, ordinal));
    }
    return ordinals;
  }

  private indexFinalRowIdentities(): void {
    // Local identities may recursively read a later owner. Resolve encounter
    // ordinals after locality convergence but before expanding any identity.
    const locals = new Map<string, number>();
    for (const candidate of this.candidates) {
      const owner = candidate.localOwnerHandle;
      if (owner != null) {
        candidate.localOwner = this.candidatesByHandle.get(handleKey(owner)) ?? null;
        candidate.localOrdinal = nextOrdinal(locals, JSON.stringify([owner, candidate.resourceKind, candidate.name]));
      }
    }
    for (const candidate of this.candidates) {
      const identityKey = this.projectionBasisFor(candidate).identityKey;
      const existing = this.candidatesByIdentity.get(identityKey);
      if (existing != null) {
        throw new Error(
          `Resource inventory projected duplicate final row identity '${identityKey}' for `
            + `'${existing.resourceKind}:${existing.name}' and '${candidate.resourceKind}:${candidate.name}'.`,
        );
      }
      this.candidatesByIdentity.set(identityKey, candidate);
    }
  }

  private originFor(
    candidate: ResourceInventoryCandidate,
    sources: SemanticResourceInventorySources,
    targetIdentityHandle: IdentityHandle | null,
  ): SemanticResourceInventoryOrigin {
    if (candidate.builtIn != null) {
      return {
        kind: SemanticResourceInventoryOriginKind.Framework,
        projectKey: null,
        packageName: builtInResourcePackageModuleSpecifier(candidate.builtIn.catalog.packageId),
        moduleKey: null,
        catalogGroup: candidate.builtIn.catalog.group,
        catalogOwnerKind: builtInResourceCatalogOwnerKind(candidate.builtIn.catalog.packageId),
      };
    }
    const declarationIdentity = this.declarationIdentityFor(candidate, targetIdentityHandle);
    const source = sources.implementation ?? sources.declaration ?? sources.publicName;
    const packageOrigin = declarationIdentity?.moduleKey == null
      ? null
      : this.emission.preTemplate.evaluation.packageOriginForModuleKey(declarationIdentity.moduleKey)
        ?? this.emission.preTemplate.resources.templatePackageOrigin(declarationIdentity.moduleKey);
    const sourceHostPath = semanticSourceReferenceHostPath(this.emission.project.workspaceRootDir, source);
    const authoritativePackageOrigin = packageOrigin
      ?? (sourceHostPath == null
        ? null
        : this.emission.preTemplate.evaluation.packageOriginForModuleKey(sourceHostPath)
          ?? this.emission.preTemplate.resources.templatePackageOrigin(sourceHostPath));
    const belongsToAuthoredProject = authoritativePackageOrigin == null
      ? sourceHostPath != null && this.emission.project.authoredSources.contains(sourceHostPath)
      : authoritativePackageOrigin.sourceScope === ResolvedEvaluationModuleSourceScope.AuthoredProject;
    if (belongsToAuthoredProject) {
      return {
        kind: SemanticResourceInventoryOriginKind.Project,
        projectKey: this.emission.project.projectKey,
        packageName: null,
        moduleKey: declarationIdentity?.moduleKey ?? null,
        catalogGroup: null,
        catalogOwnerKind: null,
      };
    }
    if (authoritativePackageOrigin != null) {
      return {
        kind: SemanticResourceInventoryOriginKind.Package,
        projectKey: null,
        packageName: authoritativePackageOrigin.packageInstance.name,
        moduleKey: declarationIdentity?.moduleKey ?? null,
        catalogGroup: null,
        catalogOwnerKind: null,
      };
    }
    if (source != null) {
      return {
        kind: SemanticResourceInventoryOriginKind.External,
        projectKey: null,
        packageName: null,
        moduleKey: declarationIdentity?.moduleKey ?? null,
        catalogGroup: null,
        catalogOwnerKind: null,
      };
    }
    return {
      kind: SemanticResourceInventoryOriginKind.Unknown,
      projectKey: null,
      packageName: null,
      moduleKey: declarationIdentity?.moduleKey ?? null,
      catalogGroup: null,
      catalogOwnerKind: null,
    };
  }

  private declarationIdentityFor(
    candidate: ResourceInventoryCandidate,
    targetIdentityHandle: IdentityHandle | null,
  ): TypeScriptDeclarationIdentity | null {
    const resourceIdentity = candidate.resourceIdentityHandle == null
      ? null
      : this.store.readIdentity(candidate.resourceIdentityHandle);
    const declarationHandle = resourceIdentity instanceof AureliaResourceIdentity
      ? resourceIdentity.declarationHandle ?? targetIdentityHandle
      : targetIdentityHandle;
    const declarationIdentity = declarationHandle == null ? null : this.store.readIdentity(declarationHandle);
    return declarationIdentity instanceof TypeScriptDeclarationIdentity ? declarationIdentity : null;
  }

  private primaryCandidateSources(candidate: ResourceInventoryCandidate): SemanticResourceInventorySources {
    const sourceProjection = this.definitionSourceProjectionFor(candidate);
    if (sourceProjection != null) {
      return inventorySources(
        sourceProjection.nameSource,
        sourceProjection.targetDeclarationSource ?? sourceProjection.source,
        sourceProjection.targetSource,
        candidate.builtIn != null,
      );
    }
    if (candidate.header instanceof ResourceDefinitionHeaderEmission) {
      const header = candidate.header;
      const target = header.targetReference;
      return inventorySources(
        describeAddress(this.store, header.lookupNameSourceAddressHandles[0] ?? null),
        describeAddress(this.store, target?.declarationSourceAddressHandle ?? header.sourceAddressHandle),
        describeAddress(this.store, target?.addressHandle ?? null),
        candidate.builtIn != null,
      );
    }
    if (candidate.header != null) {
      return inventorySources(
        null,
        describeAddress(this.store, candidate.header.sourceAddressHandle),
        null,
        candidate.builtIn != null,
      );
    }
    const availabilitySource = describeAddress(this.store, candidate.firstVisibilityAddress);
    return inventorySources(null, availabilitySource, null, candidate.builtIn != null);
  }

  private targetIdentityHandle(candidate: ResourceInventoryCandidate): IdentityHandle | null {
    return candidate.definition?.target.identityHandle
      ?? (candidate.header instanceof ResourceDefinitionHeaderEmission
        ? candidate.header.targetReference?.identityHandle ?? null
        : null);
  }

  private projectionBasisFor(
    candidate: ResourceInventoryCandidate,
  ): ResourceInventoryCandidateProjectionBasis {
    const existing = this.projectionBases.get(candidate);
    if (existing != null) {
      return existing;
    }
    const sources = this.primaryCandidateSources(candidate);
    const targetIdentityHandle = this.targetIdentityHandle(candidate);
    const identityKey = this.identityKeyFor(candidate, sources);
    const origin = this.originFor(candidate, sources, targetIdentityHandle);
    const basis: ResourceInventoryCandidateProjectionBasis = {
      sources,
      targetIdentityHandle,
      identityKey,
      origin,
      orderingKey: `${candidate.resourceKind}:${candidate.name}:${origin.kind}:${identityKey}`,
    };
    this.projectionBases.set(candidate, basis);
    return basis;
  }

  private definitionProjectionFor(
    candidate: ResourceInventoryCandidate,
  ): ResourceDefinitionCoreProjection | null {
    const definition = candidate.definition;
    if (definition == null) {
      return null;
    }
    const existing = this.definitionProjections.get(candidate);
    if (existing != null) {
      return existing;
    }
    const sources = this.definitionSourceProjectionFor(candidate);
    if (sources == null) {
      throw new Error(`Resource inventory definition candidate '${candidate.internalKey}' has no source projection.`);
    }
    const projection = readResourceDefinitionCoreProjection(
      this.includeTypeSurfaces ? this.runtimeTemplates.expressionWorld.projector : null,
      this.store,
      definition,
      sources,
    );
    this.definitionProjections.set(candidate, projection);
    return projection;
  }

  private definitionSourceProjectionFor(
    candidate: ResourceInventoryCandidate,
  ): ResourceDefinitionSourceProjection | null {
    const definition = candidate.definition;
    if (definition == null) {
      return null;
    }
    const existing = this.definitionSourceProjections.get(candidate);
    if (existing != null) {
      return existing;
    }
    const projection = readResourceDefinitionSourceProjection(this.store, definition);
    this.definitionSourceProjections.set(candidate, projection);
    return projection;
  }

  private rememberExcludedDefinition(definition: FullResourceDefinition): void {
    this.excludedCompilerSyntax.add(JSON.stringify([
      definition.type,
      definition.productHandle,
      definition.identityHandle,
      'name' in definition ? definition.name : null,
    ]));
  }

  private rememberExcludedHeader(header: ResourceDefinitionHeaderEmission): void {
    this.excludedCompilerSyntax.add(JSON.stringify([
      header.resourceKind,
      header.productHandle,
      header.primaryIdentityHandle,
      header.lookupNames,
    ]));
  }
}

function resourceHidingRegistrationOpenSeamsForContainers(
  emission: ResourceInventoryIssuer,
  containerIdentityHandles: Iterable<IdentityHandle>,
) {
  return registrationHidingOpenSeamsForContainers(
    emission.preTemplate.appWorld.diWorld,
    emission.preTemplate.appWorld.configuration.openSeamScopes,
    'templates' in emission ? emission.containerChainFacts : emission.preTemplate.appWorld.containerChainFacts,
    containerIdentityHandles,
    registrationOpenSeamCanHideResource,
  );
}

/** @internal One exact compiler scope selected from a template cursor. */
export interface TemplateScopeSelection {
  readonly selection: TemplateResourceCursorSelection;
  readonly candidate: SemanticTemplateResourceScopeCandidate;
}

/** @internal Project a compiler scope without leaking its kernel identities. */
export function templateScopeSelection(
  emission: AureliaAppWorldProjectEmission,
  store: KernelStore,
  inventory: ResourceInventoryBuilder,
  selection: TemplateResourceCursorSelection,
): TemplateScopeSelection {
  const compilation = selection.resource.compilation;
  const definitionCandidate = inventory.candidateForDefinition(compilation.definition);
  const definitionIdentityKey = definitionCandidate == null
    ? semanticKey('template-owner', [
        emission.project.projectKey,
        compilation.definition.name,
        semanticSourceReferenceKey(describeAddress(store, compilation.definition.sourceAddressHandle)),
      ])
    : inventory.identityKeyForCandidate(definitionCandidate);
  const source = describeAddress(store, compilation.unit.templateSource.sourceAddressHandle);
  const templateIdentityKey = semanticKey('template-source', [
    definitionIdentityKey,
    compilation.unit.templateSource.sourceKind,
    semanticSourceReferenceKey(source),
  ]);
  const compilerWorld = compilation.compilerWorld;
  const baseKey = semanticKey('template-resource-scope', [
    templateIdentityKey,
    compilerWorld.world.worldKind,
    semanticSourceReferenceKey(describeAddress(store, compilerWorld.world.sourceAddressHandle)),
    semanticSourceReferenceKey(describeAddress(store, compilerWorld.resourceScope.sourceAddressHandle)),
  ]);
  // An owner can stay at the same address while one of its dependency
  // declarations disappears. Never let a selector for the old winner
  // select its replacement, even when only one world is visible now.
  const scopeIdentityKey = semanticKey('template-resource-scope-variant', [
    baseKey, templateScopeFingerprint(store, inventory, compilerWorld.resourceScope),
  ]);
  return {
    selection,
    candidate: {
      templateIdentityKey,
      scopeIdentityKey,
      definitionName: compilation.definition.name,
      compilationLane: selection.lane,
      source,
    },
  };
}

function namedDefinitionName(definition: FullResourceDefinition): string {
  if ('name' in definition) {
    return definition.name;
  }
  throw new Error(`Compiler-syntax definition '${definition.type}' has no runtime resource name.`);
}

function sameDefinitionProduct(
  left: FullResourceDefinition,
  right: FullResourceDefinition,
): boolean {
  return left === right
    || (left.productHandle != null && left.productHandle === right.productHandle);
}

/** @internal Keep one stable selection per exact compiler scope. */
export function distinctTemplateScopeSelections(
  selections: readonly TemplateScopeSelection[],
): readonly TemplateScopeSelection[] {
  const byScope = new Map<string, TemplateScopeSelection>();
  for (const row of selections) byScope.set(row.candidate.scopeIdentityKey, row);
  return [...byScope.values()].sort((left, right) =>
    left.candidate.scopeIdentityKey.localeCompare(right.candidate.scopeIdentityKey)
  );
}

function templateScopeFingerprint(
  store: KernelStore,
  inventory: ResourceInventoryBuilder,
  scope: TemplateResourceCursorSelection['resource']['compilation']['compilerWorld']['resourceScope'],
): string {
  const resourceIdentity = (resource: TemplateVisibleResource): string =>
    inventory.identityKeyForVisibleResource(resource)
    ?? semanticKey('unprojected-visible-resource', [
      resource.resourceKind,
      resource.name,
      resource.aliases,
      semanticSourceReferenceKey(describeAddress(store, resource.sourceAddressHandle)),
    ]);
  const lookups = scope.lookups.map((lookup) => [
    lookup.lookupKey,
    resourceIdentity(lookup.winner),
    lookup.lane,
  ]).sort(compareSemanticRows);
  const exclusions = scope.exclusions.map((exclusion) => [
    exclusion.reason,
    [...exclusion.lookupKeys].sort(),
    resourceIdentity(exclusion.winner),
    resourceIdentity(exclusion.loser),
    exclusion.winnerLane,
    exclusion.loserLane,
  ]).sort(compareSemanticRows);
  const blockedLookups = scope.blockedLookups.map((lookup) => [
    lookup.lookupKey,
    lookup.lane,
    semanticSourceReferenceKey(describeAddress(store, lookup.sourceAddressHandle)),
  ]).sort(compareSemanticRows);
  return semanticKey('template-resource-scope-content', [lookups, blockedLookups, exclusions]);
}

function compareSemanticRows(left: readonly unknown[], right: readonly unknown[]): number {
  return JSON.stringify(left).localeCompare(JSON.stringify(right));
}

function inventorySources(
  publicName: SemanticSourceReference | null,
  declaration: SemanticSourceReference | null,
  implementation: SemanticSourceReference | null,
  frameworkCatalog: boolean,
): SemanticResourceInventorySources {
  const navigation = inventoryNavigationSource([
    [publicName, SemanticResourceInventoryNavigationRole.PublicName],
    [implementation, SemanticResourceInventoryNavigationRole.Implementation],
  ]);
  return {
    publicName,
    declaration,
    implementation,
    navigation: navigation?.source ?? null,
    navigationRole: navigation?.role ?? null,
    navigationUnavailableReason: navigation != null
      ? null
      : frameworkCatalog
        ? SemanticResourceNavigationUnavailableReason.ExternalCatalog
        : SemanticResourceNavigationUnavailableReason.NoAuthoredSource,
  };
}

function inventoryNavigationSource(
  candidates: readonly (readonly [
    SemanticSourceReference | null,
    SemanticResourceInventoryNavigationRole,
  ])[],
): {
  readonly source: SemanticSourceReference;
  readonly role: SemanticResourceInventoryNavigationRole;
} | null {
  for (const [source, role] of candidates) {
    if (source != null && semanticExactSourceReference(source)?.path != null) {
      return { source, role };
    }
  }
  return null;
}

function candidateHandleKeys(input: {
  readonly resourceIdentityHandle: IdentityHandle | null;
  readonly resourceProductHandle: ProductHandle | null;
  readonly definitionProductHandle: ProductHandle | null;
}): readonly string[] {
  return [
    input.resourceIdentityHandle == null ? null : handleKey(input.resourceIdentityHandle),
    input.definitionProductHandle == null ? null : handleKey(input.definitionProductHandle),
    input.resourceProductHandle == null ? null : handleKey(input.resourceProductHandle),
  ].filter((key): key is string => key != null);
}

function handleKey(handle: IdentityHandle | ProductHandle): string {
  return String(handle);
}

function internalResourceKey(resource: TemplateVisibleResource): string {
  return JSON.stringify([
    resource.resourceKind,
    resource.name,
    resource.resourceIdentityHandle,
    resource.definitionProductHandle,
    resource.resourceProductHandle,
  ]);
}

function isInventoryKind(kind: ResourceDefinitionKind): kind is SemanticResourceInventoryKind {
  return SEMANTIC_RESOURCE_INVENTORY_KINDS.some((candidate) => candidate === kind);
}

function assertCandidateIdentity(
  candidate: ResourceInventoryCandidate,
  resourceKind: SemanticResourceInventoryKind,
  name: string,
): void {
  if (candidate.resourceKind !== resourceKind || candidate.name !== name) {
    throw new Error(
      `Resource inventory identity '${candidate.internalKey}' changed from ${candidate.resourceKind}:${candidate.name} to ${resourceKind}:${name}.`,
    );
  }
}

function resourceInventoryCandidateAuthority(candidate: ResourceInventoryCandidate): number {
  if (candidate.definition != null) return 0;
  if (candidate.header != null) return 1;
  return 2;
}

function semanticKey(namespace: string, values: readonly unknown[]): string {
  const digest = createHash('sha256').update(JSON.stringify(values)).digest('base64url').slice(0, 22);
  return `${namespace}:v1:${digest}`;
}

function nextOrdinal(counts: Map<string, number>, key: string): number {
  const ordinal = counts.get(key) ?? 0;
  counts.set(key, ordinal + 1);
  return ordinal;
}

function mapWithOrdinals<T, R>(
  rows: readonly T[],
  identity: (row: T) => string,
  project: (row: T, ordinal: number) => R,
): R[] {
  if (rows.length === 0) return [];
  const counts = new Map<string, number>();
  return rows.map((row) => project(row, nextOrdinal(counts, identity(row))));
}

function builtInResourceCatalogOwnerKind(
  packageId: BuiltInResourcePackage,
): SemanticResourceInventoryCatalogOwnerKind {
  switch (packageId) {
    case BuiltInResourcePackage.RuntimeHtml:
      return SemanticResourceInventoryCatalogOwnerKind.CoreFramework;
    case BuiltInResourcePackage.I18n:
    case BuiltInResourcePackage.Router:
    case BuiltInResourcePackage.UiVirtualization:
    case BuiltInResourcePackage.State:
    case BuiltInResourcePackage.ValidationHtml:
      return SemanticResourceInventoryCatalogOwnerKind.OfficialPlugin;
  }
}

function resourceInventoryCoverage(
  completeness: SemanticResourceInventoryCompleteness,
  sourceDiscoveryTruncated = false,
): SemanticRuntimeAnswerCoverage {
  if (sourceDiscoveryTruncated) {
    return SemanticRuntimeAnswerCoverage.Truncated;
  }
  return completeness.unnamedDefinitions > 0
      || completeness.unresolvedModules > 0
      || completeness.openVisibility > 0
    ? SemanticRuntimeAnswerCoverage.Open
    : SemanticRuntimeAnswerCoverage.Complete;
}

function resourceInventoryDisplayText(
  rows: readonly SemanticResourceInventoryRow[],
  total: number,
  completeness: SemanticResourceInventoryCompleteness,
  coverage = resourceInventoryCoverage(completeness),
): string {
  const counts = new Map<SemanticResourceInventoryKind, number>();
  for (const row of rows) {
    counts.set(row.resourceKind, (counts.get(row.resourceKind) ?? 0) + 1);
  }
  const groups = SEMANTIC_RESOURCE_INVENTORY_KINDS
    .map((kind) => `${kind}: ${counts.get(kind) ?? 0}`)
    .join(', ');
  const open = coverage === SemanticRuntimeAnswerCoverage.Truncated
    ? ' Coverage was truncated by the source-discovery guardrail.'
    : coverage === SemanticRuntimeAnswerCoverage.Open
      ? ' Coverage remains open.'
      : '';
  return `Runtime resources (${rows.length} of ${total}): ${groups}.${open}`;
}
