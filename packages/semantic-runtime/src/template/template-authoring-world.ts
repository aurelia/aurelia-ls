import { Container } from '../di/container.js';
import { ContainerIdentity, ContainerIdentityKind } from '../kernel/identity.js';
import { EvidenceKind, EvidenceRecord, EvidenceRole } from '../kernel/evidence.js';
import type { AddressHandle, EvidenceHandle, ProvenanceHandle } from '../kernel/handles.js';
import { MaterializationRecord, MaterializedProduct } from '../kernel/materialization.js';
import { ProvenanceRecord } from '../kernel/provenance.js';
import {
  KernelPublicationPlan,
  KernelStoreBatch,
  type KernelPublicationContext,
} from '../kernel/publication.js';
import type { KernelStore, KernelStoreRecord } from '../kernel/store.js';
import { KernelVocabulary } from '../kernel/vocabulary.js';
import {
  BuiltInResourceTargetProjectionMaterializer,
  type BuiltInResourceEmission,
} from '../resources/built-in-resource-catalog-materializer.js';
import { RuntimeHtmlBuiltInResourceCatalogs } from '../resources/built-in-resources.js';
import type { FullResourceDefinition } from '../resources/resource-definition.js';
import type { TypeSystemProject } from '../type-system/project.js';
import { RuntimeHtmlBuiltInSyntaxCatalogs } from './built-in-syntax.js';
import {
  TemplateCompilerWorldKind,
  TemplateResourceScopeExclusion,
  TemplateResourceScopeExclusionReason,
  TemplateResourceScopeLane,
  TemplateResourceScopeLookup,
  TemplateResourceScopeResolution,
} from './compiler-world.js';
import {
  TemplateResourceVisibilityKind,
  TemplateVisibleResource,
} from './compiler-world-reference.js';
import {
  TemplateCompilerWorldConstructionRequest,
  TemplateCompilerWorldMaterializer,
  type TemplateCompilerWorldEmission,
} from './compiler-world-materializer.js';
import {
  visibleResourceForDefinition,
  visibleResourceLookupKeys,
} from './resource-scope-builder.js';
import { RuntimeRendererCatalogs } from './runtime-renderer-catalog-materializer.js';
import { RuntimeKeyMappingConfiguration } from './runtime-event-modifier.js';
import { compilerTargetForRules } from '../framework/app-framework.js';
import type { SemanticFrameworkRule } from '../framework/versions.js';
import type { FrameworkSupportCatalogs } from '../framework/framework-support-authority.js';
import {
  type StaticCallableExecutionBindings,
} from '../evaluation/function-execution.js';

interface AuthoringContainerSourceSet {
  readonly records: readonly KernelStoreRecord[];
  readonly evidenceHandle: EvidenceHandle;
  readonly provenanceHandle: ProvenanceHandle;
  readonly sourceAddressHandle: AddressHandle | null;
}

export interface TemplateAuthoringCompilerWorldRequest {
  /** Project key used only for stable local handles. */
  readonly projectKey: string;
  /** Resource definitions recognized in the project. */
  readonly resourceDefinitions: readonly FullResourceDefinition[];
  /** TypeChecker epoch used to project framework-owned built-in target types. */
  readonly typeSystem: TypeSystemProject | null;
  /** Candidate-local resource predicate closures available to authoring-only compilation. */
  readonly callableBindings: StaticCallableExecutionBindings;
  readonly frameworkRules?: readonly SemanticFrameworkRule[];
}

/**
 * Constructs a standalone RuntimeHtml compiler world for authoring-time component analysis.
 *
 * App-root compiler worlds should remain the hydrated runtime lane. This authoring world is for LSP-like questions over
 * resource-library templates that have no modeled `Aurelia.app(...)` root yet, so it supplies RuntimeHtml's default
 * compiler syntax/renderers and the project-local resource definitions as compiler-visible inputs.
 */
export class TemplateAuthoringCompilerWorldMaterializer {
  private readonly compilerWorldMaterializer: TemplateCompilerWorldMaterializer;
  private readonly builtInResourceTargets: BuiltInResourceTargetProjectionMaterializer;

  constructor(
    /** Store that owns the already-current framework support catalogs. */
    readonly store: KernelStore,
    /** Transaction that owns the standalone authoring container and compiler world. */
    private readonly publication: KernelPublicationContext,
    /** Stable framework catalogs borrowed by the authoring compiler world. */
    private readonly support: FrameworkSupportCatalogs,
  ) {
    this.compilerWorldMaterializer = new TemplateCompilerWorldMaterializer(publication);
    this.builtInResourceTargets = new BuiltInResourceTargetProjectionMaterializer(store, publication);
  }

  construct(request: TemplateAuthoringCompilerWorldRequest): TemplateCompilerWorldEmission | null {
    const resources = visibleAuthoringResources(request.resourceDefinitions);
    if (resources.length === 0) {
      return null;
    }
    const sourceAddressHandle = null;
    const container = this.authoringContainer(request.projectKey, sourceAddressHandle);
    const containerRecords = this.recordsForAuthoringContainer(request.projectKey, container, sourceAddressHandle);
    if (containerRecords.length > 0) {
      this.publication.publish(new KernelPublicationPlan(
        new KernelStoreBatch(containerRecords, `template-authoring-container:${request.projectKey}`),
      ));
    }
    const syntax = this.materializeAuthoringSyntax();
    const builtInResources = this.materializeAuthoringBuiltInResources(request.typeSystem);
    const renderers = this.materializeAuthoringRenderers();
    const visibleResources = [
      ...visibleBuiltInResources(builtInResources.resources),
      ...resources,
    ];
    return this.compilerWorldMaterializer.construct(new TemplateCompilerWorldConstructionRequest(
      `authoring:${request.projectKey}`,
      TemplateCompilerWorldKind.Component,
      container,
      null,
      visibleResources,
      syntax.attributePatterns,
      syntax.bindingCommands,
      renderers.renderers,
      TemplateResourceVisibilityKind.Configured,
      sourceAddressHandle,
      request.callableBindings,
      undefined,
      undefined,
      RuntimeKeyMappingConfiguration.forRules(request.frameworkRules),
      [],
      null,
      authoringResourceLookups(visibleResources),
      [],
      undefined,
      undefined,
      compilerTargetForRules(request.frameworkRules, this.support.compilerTarget),
      request.frameworkRules,
    ));
  }

  private materializeAuthoringSyntax() {
    return this.support.materializeSyntaxCatalogs(Object.values(RuntimeHtmlBuiltInSyntaxCatalogs));
  }

  private materializeAuthoringBuiltInResources(
    typeSystem: TypeSystemProject | null,
  ) {
    return this.builtInResourceTargets.project(
      this.support.materializeResourceCatalogs(Object.values(RuntimeHtmlBuiltInResourceCatalogs)),
      typeSystem,
    );
  }

  private materializeAuthoringRenderers() {
    return this.support.materializeRendererCatalogs([RuntimeRendererCatalogs.RuntimeHtmlDefaultRenderers]);
  }

  private authoringContainer(
    projectKey: string,
    sourceAddressHandle: AddressHandle | null,
  ): Container {
    return new Container(
      this.store.handles.product(`di-container:template-authoring:${projectKey}`),
      this.store.handles.identity(`di-container:template-authoring:${projectKey}`),
      ContainerIdentityKind.Root,
      null,
      null,
      sourceAddressHandle,
    );
  }

  private recordsForAuthoringContainer(
    projectKey: string,
    container: Container,
    sourceAddressHandle: AddressHandle | null,
  ): readonly KernelStoreRecord[] {
    if (this.publication.read(container.productHandle) != null) {
      return [];
    }
    const local = `di-container:template-authoring:${projectKey}`;
    const source = this.authoringContainerSource(local, sourceAddressHandle);
    return [
      ...source.records,
      ...this.authoringContainerProductRecords(local, container, source),
    ];
  }

  private authoringContainerSource(
    local: string,
    sourceAddressHandle: AddressHandle | null,
  ): AuthoringContainerSourceSet {
    const evidenceHandle = this.store.handles.evidence(local);
    const provenanceHandle = this.store.handles.provenance(local);
    const records = [
      new EvidenceRecord(
        evidenceHandle,
        EvidenceKind.SemanticObservation,
        [EvidenceRole.Scope, EvidenceRole.TransformInput],
        'Template authoring compiler world uses a standalone root container for resource-library component analysis.',
        sourceAddressHandle,
      ),
      new ProvenanceRecord(
        provenanceHandle,
        [evidenceHandle],
      ),
    ];
    return {
      records,
      evidenceHandle,
      provenanceHandle,
      sourceAddressHandle,
    };
  }

  private authoringContainerProductRecords(
    local: string,
    container: Container,
    source: AuthoringContainerSourceSet,
  ): readonly KernelStoreRecord[] {
    return [
      new ContainerIdentity(
        container.identityHandle,
        ContainerIdentityKind.Root,
        null,
        null,
        source.sourceAddressHandle,
        'template-authoring',
      ),
      new MaterializedProduct(
        container.productHandle,
        KernelVocabulary.Di.Container.key,
        container.identityHandle,
        source.sourceAddressHandle,
        source.provenanceHandle,
      ),
      new MaterializationRecord(
        this.store.handles.materialization(local),
        container.identityHandle,
        [container.productHandle],
        [],
      ),
    ];
  }
}

/** The synthetic root has no resource slots. Fall back only to its configured
 * defaults, never the project-wide discovery surface. Spend exact keys: a
 * blocked key or a local alias must not fall through to a built-in. */
export function withAuthoringRootDefaults(
  leaf: TemplateResourceScopeResolution,
  defaults: readonly TemplateResourceScopeLookup[],
): TemplateResourceScopeResolution {
  const winners = new Map(leaf.lookups.map(row => [row.lookupKey, row]));
  const blocked = new Set(leaf.blockedLookups.map(row => row.lookupKey));
  const resources = new Set(leaf.resources);
  const lookups = [...leaf.lookups];
  const exclusions = [...leaf.exclusions];
  for (const { lookupKey, winner, sourceAddressHandle } of defaults) {
    if (blocked.has(lookupKey)) continue;
    const nearer = winners.get(lookupKey);
    if (nearer == null) {
      resources.add(winner);
      lookups.push(new TemplateResourceScopeLookup(lookupKey, winner, TemplateResourceScopeLane.Inherited, sourceAddressHandle));
    } else if (nearer.winner.resourceProductHandle !== winner.resourceProductHandle) {
      exclusions.push(new TemplateResourceScopeExclusion(
        TemplateResourceScopeExclusionReason.LookupKeyConflict,
        nearer.lane, TemplateResourceScopeLane.Inherited, [lookupKey], nearer.winner, winner,
        nearer.sourceAddressHandle, sourceAddressHandle,
      ));
    }
  }
  return new TemplateResourceScopeResolution([...resources], exclusions, lookups, leaf.blockedLookups);
}

/** Authoring-only worlds have no runtime registration pass, so their intentionally broad resource policy supplies rows. */
function authoringResourceLookups(
  resources: readonly TemplateVisibleResource[],
): readonly TemplateResourceScopeLookup[] {
  const byKey = new Map<string, TemplateResourceScopeLookup>();
  for (const resource of resources) {
    for (const lookupKey of visibleResourceLookupKeys(resource)) {
      if (!byKey.has(lookupKey)) {
        byKey.set(lookupKey, new TemplateResourceScopeLookup(
          lookupKey,
          resource,
          TemplateResourceScopeLane.Local,
          resource.sourceAddressHandle,
        ));
      }
    }
  }
  return [...byKey.values()];
}

function visibleAuthoringResources(
  definitions: readonly FullResourceDefinition[],
): readonly TemplateVisibleResource[] {
  return definitions
    .map((definition) =>
      visibleResourceForDefinition(
        definition,
        TemplateResourceVisibilityKind.Local,
        definition.sourceAddressHandle,
      )
    )
    .filter((resource): resource is TemplateVisibleResource => resource != null);
}

function visibleBuiltInResources(
  resources: readonly BuiltInResourceEmission[],
): readonly TemplateVisibleResource[] {
  return resources.flatMap((emission) => {
    const resource = emission.resource;
    return [new TemplateVisibleResource(
      resource.resourceKind,
      resource.name,
      resource.aliases,
      resource.productHandle,
      resource.identityHandle,
      emission.definition?.productHandle ?? null,
      TemplateResourceVisibilityKind.Configured,
      resource.sourceAddressHandle,
    )];
  });
}
