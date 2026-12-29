import ts from 'typescript';
import type { AppRoot } from '../configuration/app-root.js';
import type { AureliaAppWorldProjectEmission } from '../configuration/app-world-project-pass.js';
import type { ConfigurationKernelEmission } from '../configuration/configuration-kernel-emitter.js';
import { ConfigurationProductDetails } from '../configuration/product-details.js';
import { BindingContextKind, type BindingScope } from '../configuration/scope.js';
import type { ProjectBootFrame, SourceFileAdmission } from '../boot/frames.js';
import type { SemanticProjectAnalysisKind } from '../boot/project-shape.js';
import { semanticSourceReferenceHostPath } from '../boot/source-ownership.js';
import type { AddressHandle, IdentityHandle, ProductHandle } from '../kernel/handles.js';
import type { KernelStore } from '../kernel/store.js';
import {
  readApplicationServiceTopology,
  readApplicationStyleAssetSites,
  supportSourceRoleForPath,
  type ApplicationFileRole,
  type ApplicationServiceClassSite,
  type ApplicationServiceInjectionSite,
  type ApplicationServiceInteractionOperationKind,
  type ApplicationServiceInteractionSite,
  type ApplicationServiceTopology,
  type ApplicationStyleAssetKind,
  type ApplicationStyleAssetSite,
  type ApplicationStyleSourceKind,
  type ApplicationSupportSourceRole,
} from '../application/index.js';
import type { BindableBindingMode } from '../resources/bindable-definition.js';
import { CustomElementDefinition } from '../resources/custom-element-definition.js';
import { HydrateElementInstruction } from '../template/instruction-ir.js';
import type { TemplateResourceVisibilityKind } from '../template/compiler-world-reference.js';
import type { ResourceDependencyReferenceKind } from '../resources/resource-reference.js';
import {
  RuntimeBindingDataFlowDirection,
  RuntimeBindingDataFlowSourceAssignmentKind,
  type RuntimeBindingDataFlowSourceKind,
  RuntimeBindingValueChannelKind,
} from '../observation/runtime-binding-observation.js';
import {
  RuntimeBindingTargetAccessStrategy,
  RuntimeBindingTargetKind,
  RuntimeBindingTargetOperationKind,
} from '../template/runtime-binding.js';
import type { AccessScopeExpression, CallScopeExpression, ExpressionAstNode } from '../expression/ast.js';
import { runtimeAssignmentTargetAstForExpression } from '../expression/runtime-assignment.js';
import { literalPropertyKeyForExpression } from '../type-system/expression-access-target.js';
import { TypeSystemHotDetails } from '../type-system/product-details.js';
import { bindingExpressionAstForProductChain } from '../template/expression-parse-product.js';
import { RuntimeExpressionAccessRole } from '../runtime-expression/runtime-expression-access-use.js';
import { unwrapExpressionAstNodeParens } from '../expression/parse-result-inspection.js';
import { RuntimeExpressionHotDetails, RuntimeExpressionProductDetails } from '../runtime-expression/product-details.js';
import { RuntimeControllerCreationKind } from '../template/runtime-controller.js';
import {
  classifyCheckerTypeShape,
  type CheckerTypeShapeKind,
} from '../type-system/type-shape.js';
import { checkerNumberIndexValueType } from '../type-system/checker-related-types.js';
import {
  normalizeTypeSystemSourceFileName,
  typeSystemSourcePathIndex,
} from '../type-system/source-path-index.js';
import type { TemplateResourceCompilationEmission, TemplateResourceRuntimeAnalysisEmission } from '../template/template-compilation-project-pass.js';
import {
  resolvedRouteableComponentName,
  RouteConfigStageKind,
  type RouteConfigModel,
} from '../router/model.js';
import { emptyBindableTypeSurface, projectBindableTypeSurface } from './bindable-projection.js';
import {
  readBindingTargetAccessRows,
  readBindingDataFlowRows,
  readTargetOperationRows,
  templateBindingCounts,
} from './binding-projections.js';
import {
  ResourceLocalBindings,
} from '../template/runtime-resource-ownership.js';
import { readRuntimeControllerRows } from './controller-projections.js';
import type {
  SemanticBindingDataFlowRow,
  SemanticBindingTargetAccessRow,
  SemanticRuntimeControllerRow,
  SemanticTargetOperationRow,
} from './contracts.js';
import { compilerWorldLabel, describeAddress, type SemanticSourceReference } from './source-reference.js';

export interface SemanticApplicationBindableRow {
  readonly name: string;
  readonly attribute: string;
  readonly mode: BindableBindingMode | `${BindableBindingMode}`;
  readonly valueType: string | null;
  readonly valueTypeShapeKind: CheckerTypeShapeKind | `${CheckerTypeShapeKind}` | null;
  readonly effectiveValueTypeShapeKind: CheckerTypeShapeKind | `${CheckerTypeShapeKind}` | null;
  readonly valueTypeHasCallSignature: boolean | null;
  readonly valueTypeHasMembers: boolean | null;
  readonly valueTypeIsWeak: boolean | null;
  readonly source: SemanticSourceReference | null;
  readonly handles?: {
    readonly sourceAddressHandle: AddressHandle | null;
  };
}

export interface SemanticApplicationDependencyRow {
  readonly dependencyKind: ResourceDependencyReferenceKind | `${ResourceDependencyReferenceKind}`;
  readonly keyName: string | null;
  readonly localName: string | null;
  readonly registryKind: string | null;
  readonly componentName: string | null;
  readonly componentClassName: string | null;
  readonly source: SemanticSourceReference | null;
  readonly handles?: {
    readonly identityHandle: IdentityHandle | null;
    readonly definitionProductHandle: ProductHandle | null;
    readonly sourceAddressHandle: AddressHandle | null;
  };
}

export interface SemanticApplicationTemplateAsset {
  readonly sourceKind: string;
  readonly source: SemanticSourceReference | null;
  readonly htmlNodes: number | null;
  readonly runtimeBindings: number | null;
  readonly runtimeWatchers: number | null;
  readonly runtimeTargetOperations: number | null;
  readonly runtimeRendererTargetOperations: number | null;
  readonly runtimeBindingTargetAccesses: number | null;
  readonly runtimeBindingTargetOperations: number | null;
  readonly runtimeBindingSourceOperations: number | null;
  readonly runtimeBindingValueChannels: number | null;
  readonly runtimeBindingDataFlows: number | null;
  readonly runtimeBindingObservedDependencies: number | null;
  readonly openSeams: number | null;
  readonly handles?: {
    readonly sourceAddressHandle: AddressHandle | null;
  };
}

export interface SemanticApplicationStyleAsset {
  readonly ownerKind: 'component' | 'global';
  readonly assetKind: ApplicationStyleAssetKind | `${ApplicationStyleAssetKind}`;
  readonly sourceKind: ApplicationStyleSourceKind | `${ApplicationStyleSourceKind}`;
  readonly ownerSourcePath: string;
  readonly ownerClassName: string | null;
  readonly ownerElementName: string | null;
  readonly moduleSpecifier: string;
  readonly stylePath: string | null;
  readonly source: SemanticSourceReference | null;
  readonly evidenceSource: SemanticSourceReference | null;
  readonly handles?: {
    readonly sourceAddressHandle: AddressHandle | null;
    readonly evidenceSourceAddressHandle: AddressHandle | null;
  };
}

export interface SemanticApplicationComponentReference {
  readonly className: string | null;
  readonly elementName: string;
  readonly aliases: readonly string[];
  readonly source: SemanticSourceReference | null;
  readonly template: SemanticApplicationTemplateAsset | null;
  readonly styles: readonly SemanticApplicationStyleAsset[];
  readonly roles: readonly SemanticApplicationComponentRoleRow[];
  readonly bindables: readonly SemanticApplicationBindableRow[];
  readonly dependencies: readonly SemanticApplicationDependencyRow[];
  readonly handles?: {
    readonly definitionProductHandle: ProductHandle | null;
    readonly definitionIdentityHandle: IdentityHandle | null;
    readonly targetIdentityHandle: IdentityHandle | null;
    readonly sourceAddressHandle: AddressHandle | null;
    readonly templateSourceAddressHandle: AddressHandle | null;
  };
}

export interface SemanticApplicationRootRow {
  readonly source: SemanticSourceReference | null;
  readonly host: SemanticSourceReference | null;
  readonly component: SemanticApplicationComponentReference | null;
  readonly compilerWorld: string | null;
  readonly configurationSequences: number;
  readonly configurationSteps: number;
  readonly registrationAdmissions: number;
  readonly compiledTemplates: number;
  readonly handles?: {
    readonly productHandle: ProductHandle;
    readonly identityHandle: IdentityHandle;
    readonly sourceAddressHandle: AddressHandle | null;
    readonly hostAddressHandle: AddressHandle | null;
    readonly compilerWorldProductHandle: ProductHandle | null;
  };
}

export interface SemanticApplicationComponentRow extends SemanticApplicationComponentReference {
  readonly appRootCount: number;
  readonly visibleCompilerWorlds: number;
  readonly templateCompilations: number;
}

export const enum SemanticApplicationComponentRoleKind {
  /** Component is a configured Aurelia app root. */
  AppRoot = 'app-root',
  /** Component is referenced as a router component by route configuration or routed-controller materialization. */
  RoutedComponent = 'routed-component',
  /** Component template hydrates child custom elements or custom attributes. */
  ComponentCompositionHost = 'component-composition-host',
  /** Component template hydrates built-in template controllers or their synthetic views. */
  TemplateCompositionHost = 'template-composition-host',
  /** Component template uses repeat/iterator controller semantics. */
  ListRenderer = 'list-renderer',
  /** Component template uses promise controller semantics as an async display boundary. */
  AsyncBoundary = 'async-boundary',
  /** Component template has runtime target-to-source or two-way value flow excluding ref assignments. */
  DataEntrySurface = 'data-entry-surface',
  /** Component template subscribes target events through listener bindings. */
  EventSurface = 'event-surface',
  /** Component receives captured attributes or bindings that are forwarded into its own render target surface. */
  AttributeForwarder = 'attribute-forwarder',
}

export const enum SemanticApplicationComponentRoleEvidenceKind {
  /** Evidence comes from app-root configuration. */
  AppRootConfiguration = 'app-root-configuration',
  /** Evidence comes from authored route config component references. */
  RouteConfig = 'route-config',
  /** Evidence comes from routed controller materialization. */
  RoutedController = 'routed-controller',
  /** Evidence comes from child controller creation during rendering. */
  ChildController = 'child-controller',
  /** Evidence comes from built-in template-controller flow semantics. */
  TemplateControllerFlow = 'template-controller-flow',
  /** Evidence comes from binding data-flow direction and value-channel semantics. */
  BindingDataFlow = 'binding-data-flow',
  /** Evidence comes from listener target-operation materialization. */
  ListenerOperation = 'listener-operation',
  /** Evidence comes from forwarded captured attributes or bindings with parent-template provenance. */
  CapturedAttributeForwarding = 'captured-attribute-forwarding',
}

export interface SemanticApplicationComponentRoleRow {
  readonly roleKind: SemanticApplicationComponentRoleKind | `${SemanticApplicationComponentRoleKind}`;
  readonly evidenceKind: SemanticApplicationComponentRoleEvidenceKind | `${SemanticApplicationComponentRoleEvidenceKind}`;
  readonly evidenceCount: number;
  readonly source: SemanticSourceReference | null;
  readonly summary: string;
}

export interface SemanticApplicationFileRow {
  readonly path: string;
  readonly roles: readonly ApplicationFileRole[];
  readonly source: SemanticSourceReference | null;
}

export interface SemanticApplicationRouteRow {
  readonly id: string | null;
  readonly paths: readonly string[];
  readonly routeKind: string;
  readonly stage: string;
  readonly closure: string;
  /** Authored class, alias, or resource spelling. */
  readonly componentName: string | null;
  /** Custom-element registration name after routeable resolution. */
  readonly resolvedComponentName: string | null;
  readonly viewport: string | null;
  readonly childRouteCount: number;
  readonly source: SemanticSourceReference | null;
}

export interface SemanticApplicationServiceRow {
  readonly path: string;
  readonly role: Extract<ApplicationFileRole, 'service-source' | 'state-source' | 'model-source'>;
  readonly className: string;
  readonly isExported: boolean;
  readonly resolveCallCount: number;
  readonly source: SemanticSourceReference | null;
}

export interface SemanticApplicationInjectionRow {
  readonly mechanism: 'resolve-call';
  readonly consumerPath: string;
  readonly consumerClassName: string | null;
  readonly consumerMemberName: string | null;
  readonly consumerMemberKind: string;
  readonly consumerMemberStatic: boolean;
  readonly executionContextKind: string;
  readonly activeContainerExpectation: string;
  readonly keyExpressionText: string | null;
  readonly argumentCount: number;
  readonly nullishKeyArguments: readonly {
    readonly index: number;
    readonly kind: string;
    readonly text: string;
  }[];
  readonly keyName: string | null;
  readonly keyDeclarationKind: string;
  readonly keyDeclarationName: string | null;
  readonly keyDeclarationSourcePath: string | null;
  readonly keyDeclarationRole: ApplicationFileRole | null;
  readonly keyImportModuleSpecifier: string | null;
  readonly keyImportName: string | null;
  readonly keyImportKind: string;
  readonly source: SemanticSourceReference | null;
  readonly keyDeclarationSource: SemanticSourceReference | null;
}

export interface SemanticApplicationServiceInteractionRow {
  readonly operationKind: ApplicationServiceInteractionOperationKind | `${ApplicationServiceInteractionOperationKind}`;
  readonly consumerPath: string;
  readonly consumerRole: ApplicationFileRole | null;
  readonly consumerClassName: string | null;
  readonly consumerMemberName: string | null;
  readonly targetSourcePath: string;
  readonly targetRole: ApplicationSupportSourceRole | `${ApplicationSupportSourceRole}`;
  readonly targetClassName: string;
  readonly memberName: string;
  readonly argumentCount: number;
  readonly isSelfInteraction: boolean;
  readonly source: SemanticSourceReference | null;
}

export interface SemanticApplicationServiceInteractionBindingRow {
  readonly definitionName: string;
  readonly componentClassName: string;
  readonly bindingSourceKind: RuntimeBindingDataFlowSourceKind | `${RuntimeBindingDataFlowSourceKind}`;
  readonly bindingSourceName: string;
  readonly bindingSourceRootName: string;
  readonly bindingDirection: RuntimeBindingDataFlowDirection | `${RuntimeBindingDataFlowDirection}`;
  readonly bindingTargetProperty: string | null;
  readonly interactionOperationKind: ApplicationServiceInteractionOperationKind | `${ApplicationServiceInteractionOperationKind}`;
  readonly interactionTargetRole: ApplicationSupportSourceRole | `${ApplicationSupportSourceRole}`;
  readonly interactionTargetClassName: string;
  readonly interactionMemberName: string;
  readonly interactionIsSelfInteraction: boolean;
  readonly bindingSource: SemanticSourceReference | null;
  readonly interactionSource: SemanticSourceReference | null;
}

export interface SemanticApplicationStateCompositionRow {
  readonly ownerPath: string;
  readonly ownerClassName: string;
  readonly memberName: string;
  readonly memberKind: 'property';
  readonly valueType: string;
  readonly valueTypeShapeKind: CheckerTypeShapeKind | `${CheckerTypeShapeKind}`;
  readonly valueDeclarationKind: string;
  readonly valueDeclarationName: string | null;
  readonly valueDeclarationSourcePath: string | null;
  readonly valueDeclarationRole: ApplicationFileRole | null;
  readonly source: SemanticSourceReference | null;
  readonly valueDeclarationSource: SemanticSourceReference | null;
}

export interface SemanticApplicationTopologyResult {
  readonly projectKey: string;
  readonly rootDir: string;
  readonly files: readonly SemanticApplicationFileRow[];
  readonly appRoots: readonly SemanticApplicationRootRow[];
  readonly components: readonly SemanticApplicationComponentRow[];
  readonly services: readonly SemanticApplicationServiceRow[];
  readonly injections: readonly SemanticApplicationInjectionRow[];
  readonly serviceInteractions: readonly SemanticApplicationServiceInteractionRow[];
  readonly serviceInteractionBindings: readonly SemanticApplicationServiceInteractionBindingRow[];
  readonly stateCompositions: readonly SemanticApplicationStateCompositionRow[];
  readonly styles: readonly SemanticApplicationStyleAsset[];
  readonly routes: readonly SemanticApplicationRouteRow[];
}

/**
 * Exact source paths retained as templates by converged custom-element definitions.
 *
 * This is the bounded ownership projection of application topology's `component-template` file-role lane. Transport
 * callers can intersect it with boot-authored HTML ownership when deciding whether a document enters template mode.
 */
export interface SemanticTemplateDocumentOwnershipResult {
  readonly projectKey: string;
  /** Only when requested on the routed query. Template ownership alone does not establish project eligibility. */
  readonly projectAnalysisKind?: SemanticProjectAnalysisKind | `${SemanticProjectAnalysisKind}`;
  readonly rootDir: string;
  readonly sources: readonly SemanticSourceReference[];
  readonly components: readonly SemanticComponentFileOwnership[];
  /** Optional, source-backed entry and consumer evidence. Absent on ordinary document admission reads. */
  readonly features?: readonly SemanticTemplateFeatureSource[];
}

/**
 * Indices refer only to this answer's components array. Null means the product
 * does not identify a retained template owner. Never rejoin by name or path.
 */
export type SemanticTemplateFeatureSource = {
  readonly componentIndex: number | null;
  readonly source: SemanticSourceReference | null;
} & (
  | { readonly kind: 'root' }
  | ({ readonly kind: 'route' } & SemanticApplicationRouteRow)
  | {
    readonly kind: 'use';
    readonly consumerIndex: number | null;
    readonly lookup: string;
    readonly visibility: TemplateResourceVisibilityKind | null;
    readonly visibilitySource: SemanticSourceReference | null;
  }
);

/** Physical file sources for one component, preserving the definition and its backing declaration separately. */
export interface SemanticComponentFileOwnership {
  readonly elementName: string;
  readonly className: string | null;
  readonly registrationSource: SemanticSourceReference | null;
  readonly targetDeclarationSource: SemanticSourceReference | null;
  readonly templateSource: SemanticSourceReference;
  readonly handles?: { readonly definitionProductHandle: ProductHandle | null };
}

/** Test one exact authored document against a bounded template-document ownership answer. */
export function semanticTemplateDocumentOwnershipOwnsSource(
  ownership: SemanticTemplateDocumentOwnershipResult,
  matchesSource: (source: SemanticSourceReference) => boolean,
): boolean {
  return ownership.sources.some(matchesSource);
}

/**
 * Read the complete converged component-template source set without projecting the rest of application topology.
 *
 * Keep this in exact parity with `applicationFileRows`: both consume the same converged definition template address,
 * retain its file path, collapse the public carrier to its immediate anchor, deduplicate by stored path, and sort by
 * that path. Unrelated admitted HTML never enters the set because no converged definition retains it as its template.
 */
export function readSemanticTemplateDocumentOwnership(
  store: KernelStore,
  emission: AureliaAppWorldProjectEmission,
  includeFeatureSources = false,
): SemanticTemplateDocumentOwnershipResult {
  const compilations = emission.templates.resources.map(row => row.compilation);
  return includeFeatureSources ? readCompiledTemplateFeatures(store, emission, compilations)
    : readComponentTemplateOwnership(store, emission, compilations.map(row => row.definition));
}

/** Compact ownership does not spend route, binding or rendering products. The compiler
 * supplies the matching definitions in the same order used by full topology. */
export function readComponentTemplateOwnership(
  store: KernelStore,
  emission: Pick<AureliaAppWorldProjectEmission, 'project' | 'resourceIndex'>,
  compiledDefinitions: readonly CustomElementDefinition[],
  includeHandles = false,
): SemanticTemplateDocumentOwnershipResult {
  const sources = new Map<string, SemanticSourceReference>();
  const components: SemanticComponentFileOwnership[] = [];
  const fileSource = (handle: AddressHandle | null): SemanticSourceReference | null => {
    const source = describeAddress(store, handle);
    return source?.path == null ? null : source.anchor ?? source;
  };
  const firstCompilation = firstByHandles(compiledDefinitions, row => row);
  for (const definition of uniqueCustomElementDefinitions(emission)) {
    const compilation = firstCompilation(definition);
    const template = fileSource(compilation?.template?.addressHandle
      ?? definition.template?.addressHandle ?? null);
    if (template?.path == null) continue;
    if (!sources.has(template.path)) sources.set(template.path, template);
    components.push({
      elementName: definition.name,
      className: definition.target.localName,
      registrationSource: fileSource(definition.sourceAddressHandle),
      targetDeclarationSource: fileSource(definition.target.declarationSourceAddressHandle),
      templateSource: template,
      ...(includeHandles ? { handles: { definitionProductHandle: definition.productHandle } } : {}),
    });
  }
  components.sort((left, right) =>
    left.elementName.localeCompare(right.elementName)
    || (left.className ?? '').localeCompare(right.className ?? '')
  );
  return {
    projectKey: emission.project.projectKey,
    rootDir: emission.project.rootDir,
    sources: [...sources.entries()]
      .sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)
      .map(([, source]) => source),
    components,
  };
}

/** Use only the complete ordered app compiler schedule. No standalone inventory
 * or subset of rendered resources can stand in for all mounted call sites. */
export function readCompiledTemplateFeatures(
  store: KernelStore,
  emission: Pick<AureliaAppWorldProjectEmission, 'project' | 'resourceIndex' | 'configuration' | 'routes'>,
  compilations: readonly TemplateResourceCompilationEmission[],
): SemanticTemplateDocumentOwnershipResult {
  const ownership = readComponentTemplateOwnership(store, emission, compilations.map(row => row.definition), true);
  const { components } = ownership;
  const byProduct = new Map<ProductHandle, number>();
  for (const [i, component] of components.entries()) {
    const handle = component.handles?.definitionProductHandle;
    if (handle != null) byProduct.set(handle, i);
  }
  const index = (handle: ProductHandle | null | undefined) => handle == null ? null : byProduct.get(handle) ?? null;
  const rows: SemanticTemplateFeatureSource[] = [];
  for (const root of emission.configuration.readConfiguration().appRoots) {
    rows.push({
      kind: 'root', source: describeAddress(store, root.sourceAddressHandle),
      componentIndex: index(rootDefinition(emission, root)?.productHandle),
    });
  }
  for (const route of emission.routes.readRouteConfigs()) {
    // A definition's default path is not a placement in a parent's route table.
    if (route.stage !== RouteConfigStageKind.Applied) continue;
    rows.push({
      kind: 'route', ...applicationRouteRow(store, route),
      componentIndex: index(route.component?.resolvedProductHandle),
    });
  }
  for (const compilation of compilations) {
    const consumerIndex = index(compilation.definition.productHandle);
    for (const instruction of compilation.compiledTemplate.instructions) {
      if (!(instruction instanceof HydrateElementInstruction)) continue;
      rows.push({
        kind: 'use', consumerIndex,
        componentIndex: index(instruction.definitionProductHandle),
        source: describeAddress(store, instruction.sourceAddressHandle),
        lookup: instruction.resourceLookupName,
        visibility: instruction.resource?.visibilityKind ?? null,
        visibilitySource: describeAddress(store, instruction.resource?.sourceAddressHandle ?? null),
      });
    }
  }
  return { ...ownership, features: rows };
}

/**
 * Test one exact authored document against the external/HTML template sources retained by converged custom elements.
 *
 * Boot admission alone is deliberately insufficient here: an ordinary HTML file can belong to the same project
 * without being an Aurelia template. The topology file index only assigns `component-template` after resource
 * recognition and definition convergence retained a template source address. Callers own host/URI normalization and
 * supply the exact source predicate so this semantic boundary remains transport-independent.
 */
export function semanticApplicationTopologyOwnsTemplateDocument(
  topology: SemanticApplicationTopologyResult,
  matchesSource: (source: SemanticSourceReference) => boolean,
): boolean {
  return topology.files.some((file) =>
    file.roles.includes('component-template')
    && file.source != null
    && matchesSource(file.source)
  );
}

export interface SemanticApplicationTopologySummaryResult {
  readonly counts: Record<string, number>;
  readonly scalars: Record<string, unknown>;
}

export interface SemanticApplicationTopologyOptions {
  /** Include query-local TypeChecker projection of bindable value surfaces. Defaults to false for overview reads. */
  readonly includeTypeSurfaces?: boolean;
}

export function readSemanticApplicationTopology(
  store: KernelStore,
  emission: AureliaAppWorldProjectEmission,
  handles: boolean,
  options: SemanticApplicationTopologyOptions = {},
): SemanticApplicationTopologyResult {
  const configuration = emission.configuration.readConfiguration();
  const roots = indexApplicationRoots(emission, configuration);
  const componentDefinitions = uniqueCustomElementDefinitions(emission);
  const dataFlows = readBindingDataFlowRows(emission, store, true);
  const componentRoles = applicationComponentRoleRowsByDefinition(
    store, emission, componentRoleDefinitionIndex(store, componentDefinitions), roots.byDefinition, dataFlows,
  );
  const styles = applicationStyleRows(store, emission, componentDefinitions, handles);
  const stylesByDefinition = applicationStyleRowsByDefinition(styles);
  const includeTypeSurfaces = options.includeTypeSurfaces === true;
  const templates = indexApplicationTemplates(store, emission, componentDefinitions);
  const component = (definition: CustomElementDefinition) => applicationComponentReference(
    store, emission, definition, templates, componentRoles, stylesByDefinition, handles, includeTypeSurfaces,
  );
  const appRoots = applicationRootRows(store, roots, templates, component, handles);
  const components = componentDefinitions.map((definition): SemanticApplicationComponentRow => ({
    ...component(definition),
    appRootCount: definition.productHandle == null ? 0 : roots.byDefinition.get(definition.productHandle)?.count ?? 0,
    visibleCompilerWorlds: templates.visible.get(definition.productHandle) ?? 0,
    templateCompilations: templates.count(definition),
  })).sort((left, right) =>
    `${left.elementName}:${left.className ?? ''}`.localeCompare(`${right.elementName}:${right.className ?? ''}`)
  );
  const serviceTopology = readApplicationServiceTopology(emission.project, emission.typeSystem);
  const sources = sourceAdmissionsByPath(emission.project.sourceFiles);
  const services = applicationServiceRows(store, sources, serviceTopology.services);
  const roleByPath = applicationInteractionConsumerRoleByPath(store, emission, componentDefinitions);
  // Preserve the public ordering of source sites even where binding sort keys tie.
  const injectionSites = serviceTopology.injections.toSorted((left, right) =>
    left.sourcePath.localeCompare(right.sourcePath)
    || (left.enclosingClassName ?? '').localeCompare(right.enclosingClassName ?? '')
    || (left.enclosingMemberName ?? '').localeCompare(right.enclosingMemberName ?? '')
    || (left.keyName ?? '').localeCompare(right.keyName ?? '')
  );
  const interactionSites = serviceTopology.interactions.toSorted((left, right) =>
    left.sourcePath.localeCompare(right.sourcePath)
    || (left.consumerClassName ?? '').localeCompare(right.consumerClassName ?? '')
    || (left.consumerMemberName ?? '').localeCompare(right.consumerMemberName ?? '')
    || left.targetClassName.localeCompare(right.targetClassName)
    || left.memberName.localeCompare(right.memberName)
  );
  const sourceBySite = new Map<ServiceSite, SemanticSourceReference | null>();
  for (const site of injectionSites) sourceBySite.set(site, serviceSiteSource(store, sources, site));
  for (const site of interactionSites) sourceBySite.set(site, serviceSiteSource(store, sources, site));
  const injections = applicationInjectionRows(store, sources, sourceBySite, injectionSites);
  const serviceInteractions = applicationServiceInteractionRows(emission.project, sourceBySite, roleByPath, interactionSites);
  const serviceInteractionBindings: SemanticApplicationServiceInteractionBindingRow[] = [];
  collectServiceInteractionBindings(
    store, emission, componentDefinitions,
    { injections: injectionSites, interactions: interactionSites },
    { sourceBySite, roleByPath, dataFlows, rows: serviceInteractionBindings },
  );
  const stateCompositions = applicationStateCompositionRows(store, emission, serviceTopology);
  const routes = applicationRouteRows(store, emission);
  const files = applicationFileRows(store, emission, appRoots, components, services, stateCompositions, styles, routes);
  return {
    projectKey: emission.project.projectKey,
    rootDir: emission.project.rootDir,
    files,
    appRoots,
    components,
    services,
    injections,
    serviceInteractions,
    serviceInteractionBindings,
    stateCompositions,
    styles,
    routes,
  };
}

export function readSemanticApplicationTopologySummary(
  store: KernelStore,
  emission: AureliaAppWorldProjectEmission,
): SemanticApplicationTopologySummaryResult {
  const configuration = emission.configuration.readConfiguration();
  const componentDefinitions = uniqueCustomElementDefinitions(emission);
  const styleSites = applicationStyleSites(store, emission, componentDefinitions);
  const serviceTopology = readApplicationServiceTopology(emission.project, emission.typeSystem);
  const stateCompositions = applicationStateCompositionRows(store, emission, serviceTopology);
  const routeConfigs = emission.routes.readRouteConfigs();
  const files = applicationTopologySummaryFilePaths(
    store,
    emission,
    configuration.appRoots,
    componentDefinitions,
    styleSites,
    serviceTopology,
    stateCompositions,
    routeConfigs,
  );
  return {
    counts: {
      files: files.size,
      appRoots: configuration.appRoots.length,
      components: componentDefinitions.length,
      services: serviceTopology.services.length,
      injections: serviceTopology.injections.length,
      serviceInteractions: serviceTopology.interactions.length,
      serviceInteractionBindings: collectServiceInteractionBindings(store, emission, componentDefinitions, serviceTopology),
      stateCompositions: stateCompositions.length,
      styles: styleSites.length,
      routes: routeConfigs.length,
    },
    scalars: {
      projectKey: emission.project.projectKey,
      rootDir: emission.project.rootDir,
    },
  };
}

function applicationRootRows(
  store: KernelStore,
  roots: ReturnType<typeof indexApplicationRoots>,
  templates: ReturnType<typeof indexApplicationTemplates>,
  component: (definition: CustomElementDefinition) => SemanticApplicationComponentReference,
  handles: boolean,
): readonly SemanticApplicationRootRow[] {
  return roots.entries.map(({ appRoot, definition }) => {
    const compilerWorld = roots.firstWorld(appRoot);
    const configuration = roots.byProduct.get(appRoot.productHandle);
    return {
      source: describeAddress(store, appRoot.sourceAddressHandle),
      host: describeAddress(store, appRoot.hostAddressHandle),
      component: definition == null ? null : component(definition),
      compilerWorld: compilerWorld == null ? null : compilerWorldLabel(store, compilerWorld),
      configurationSequences: configuration?.sequences ?? 0,
      configurationSteps: configuration?.steps ?? 0,
      registrationAdmissions: configuration?.admissions.size ?? 0,
      compiledTemplates: definition == null ? 0 : templates.compiledAtRoot(appRoot, definition),
      ...(handles ? {
        handles: {
          productHandle: appRoot.productHandle,
          identityHandle: appRoot.identityHandle,
          sourceAddressHandle: appRoot.sourceAddressHandle,
          hostAddressHandle: appRoot.hostAddressHandle,
          compilerWorldProductHandle: compilerWorld?.world.productHandle ?? null,
        },
      } : {}),
    };
  });
}

type RootOccurrences = { first: AppRoot; count: number };
type RootConfiguration = { sequences: number; steps: number; admissions: Set<ProductHandle> };

function rootDefinition(emission: Pick<AureliaAppWorldProjectEmission, 'resourceIndex'>, root: AppRoot) {
  const candidate = emission.resourceIndex.lookupByTargetReference(root.component);
  return candidate instanceof CustomElementDefinition ? candidate : null;
}

/** Product owns configuration and definition roles; compiler world selection also admits identity. */
function indexApplicationRoots(emission: AureliaAppWorldProjectEmission, configuration: ConfigurationKernelEmission) {
  const byDefinition = new Map<ProductHandle, RootOccurrences>();
  const entries = configuration.appRoots.map(appRoot => {
    const definition = rootDefinition(emission, appRoot);
    if (definition?.productHandle != null) {
      const owners = byDefinition.get(definition.productHandle);
      if (owners == null) byDefinition.set(definition.productHandle, { first: appRoot, count: 1 });
      else owners.count++;
    }
    return { appRoot, definition };
  });

  const byProduct = new Map<ProductHandle, RootConfiguration>();
  const rootBySequence = new Map<ProductHandle, RootConfiguration>();
  for (const sequence of configuration.sequences) {
    const product = sequence.appRoot?.productHandle;
    if (product == null) continue;
    const counts = byProduct.get(product) ?? { sequences: 0, steps: 0, admissions: new Set<ProductHandle>() };
    counts.sequences++;
    byProduct.set(product, counts);
    rootBySequence.set(sequence.productHandle, counts);
  }
  for (const step of configuration.steps) {
    const sequence = step.sequence?.productHandle;
    const counts = sequence == null ? null : rootBySequence.get(sequence);
    if (counts == null) continue;
    counts.steps++;
    for (const handle of step.registrationAdmissionProductHandles) counts.admissions.add(handle);
  }
  return {
    entries,
    byDefinition,
    byProduct,
    firstWorld: firstByHandles(emission.appWorld.compilerWorlds, world => world.world.appRoot),
  };
}

function uniqueCustomElementDefinitions(
  emission: Pick<AureliaAppWorldProjectEmission, 'resourceIndex'>,
): readonly CustomElementDefinition[] {
  const definitions: CustomElementDefinition[] = [];
  const seen = new Set<string>();
  for (const entry of emission.resourceIndex.entries) {
    const definition = entry.definition;
    if (!(definition instanceof CustomElementDefinition)) {
      continue;
    }
    const key = definition.productHandle ?? `${entry.moduleKey}:${entry.localName}:${definition.name}`;
    if (!seen.has(key)) {
      seen.add(key);
      definitions.push(definition);
    }
  }
  return definitions;
}

type ComponentRoleRowsByDefinition = ReadonlyMap<string, readonly SemanticApplicationComponentRoleRow[]>;

interface ComponentRoleAccumulator {
  readonly roleKind: SemanticApplicationComponentRoleKind;
  readonly evidenceKind: SemanticApplicationComponentRoleEvidenceKind;
  evidenceCount: number;
  source: SemanticSourceReference | null;
}

interface ComponentRoleDefinitionIndex {
  readonly definitions: readonly CustomElementDefinition[];
  readonly keyByProductHandle: ReadonlyMap<ProductHandle, string>;
  readonly keyByElementName: ReadonlyMap<string, string>;
  readonly keyByClassName: ReadonlyMap<string, string>;
  readonly templateSourcePathByKey: ReadonlyMap<string, string>;
}

function applicationComponentRoleRowsByDefinition(
  store: KernelStore,
  emission: AureliaAppWorldProjectEmission,
  index: ComponentRoleDefinitionIndex,
  rootsByDefinition: ReadonlyMap<ProductHandle, RootOccurrences>,
  dataFlows: readonly SemanticBindingDataFlowRow[],
): ComponentRoleRowsByDefinition {
  const roles = new Map<string, Map<string, ComponentRoleAccumulator>>();
  addAppRootRoleRows(roles, index, rootsByDefinition, store);
  addRouteRoleRows(roles, index, store, emission);
  addControllerRoleRows(roles, index, readRuntimeControllerRows(emission, store, false));
  addBindingDataFlowRoleRows(
    roles,
    index,
    dataFlows,
    nativeFormTargetAccessSources(readBindingTargetAccessRows(emission, store, true)),
  );
  addTargetOperationRoleRows(roles, index, readTargetOperationRows(emission, store, false));
  return finalizeComponentRoleRows(roles);
}

function componentRoleDefinitionIndex(
  store: KernelStore,
  definitions: readonly CustomElementDefinition[],
): ComponentRoleDefinitionIndex {
  const keyByProductHandle = new Map<ProductHandle, string>();
  const keyByElementName = new Map<string, string>();
  const keyByClassName = new Map<string, string>();
  const templateSourcePathByKey = new Map<string, string>();
  for (const definition of definitions) {
    const key = componentDefinitionRoleKey(definition);
    if (definition.productHandle != null) {
      keyByProductHandle.set(definition.productHandle, key);
    }
    keyByElementName.set(definition.name, key);
    if (definition.target.localName != null) {
      keyByClassName.set(definition.target.localName, key);
    }
    const templateSource = describeAddress(store, definition.template?.addressHandle ?? null);
    if (templateSource?.path != null) {
      templateSourcePathByKey.set(key, templateSource.path);
    }
  }
  return {
    definitions,
    keyByProductHandle,
    keyByElementName,
    keyByClassName,
    templateSourcePathByKey,
  };
}

function addAppRootRoleRows(
  roles: Map<string, Map<string, ComponentRoleAccumulator>>,
  index: ComponentRoleDefinitionIndex,
  rootsByDefinition: ReadonlyMap<ProductHandle, RootOccurrences>,
  store: KernelStore,
): void {
  for (const definition of index.definitions) {
    if (definition.productHandle == null) continue;
    const appRoot = rootsByDefinition.get(definition.productHandle)?.first;
    if (appRoot == null) continue;
    addComponentRole(
      roles,
      componentDefinitionRoleKey(definition),
      SemanticApplicationComponentRoleKind.AppRoot,
      SemanticApplicationComponentRoleEvidenceKind.AppRootConfiguration,
      describeAddress(store, appRoot.sourceAddressHandle ?? definition.sourceAddressHandle),
    );
  }
}

function addRouteRoleRows(
  roles: Map<string, Map<string, ComponentRoleAccumulator>>,
  index: ComponentRoleDefinitionIndex,
  store: KernelStore,
  emission: AureliaAppWorldProjectEmission,
): void {
  for (const routeConfig of emission.routes.readRouteConfigs()) {
    const key = componentRoleKeyForRoute(routeConfig, index);
    if (key == null) {
      continue;
    }
    addComponentRole(
      roles,
      key,
      SemanticApplicationComponentRoleKind.RoutedComponent,
      SemanticApplicationComponentRoleEvidenceKind.RouteConfig,
      describeAddress(store, routeConfig.component?.sourceAddressHandle ?? routeConfig.sourceAddressHandle),
    );
  }
}

function addControllerRoleRows(
  roles: Map<string, Map<string, ComponentRoleAccumulator>>,
  index: ComponentRoleDefinitionIndex,
  rows: readonly SemanticRuntimeControllerRow[],
): void {
  for (const row of rows) {
    const renderedKey = index.keyByElementName.get(row.renderingDefinitionName);
    const controllerKey = componentRoleKeyForController(row, index);
    if (controllerKey != null && row.creationKind === RuntimeControllerCreationKind.RoutedCustomElement) {
      addComponentRole(
        roles,
        controllerKey,
        SemanticApplicationComponentRoleKind.RoutedComponent,
        SemanticApplicationComponentRoleEvidenceKind.RoutedController,
        row.source,
      );
    }
    if (renderedKey == null) {
      continue;
    }
    if (
      row.creationKind === RuntimeControllerCreationKind.CustomElement
      || row.creationKind === RuntimeControllerCreationKind.CustomAttribute
    ) {
      addComponentRole(
        roles,
        renderedKey,
        SemanticApplicationComponentRoleKind.ComponentCompositionHost,
        SemanticApplicationComponentRoleEvidenceKind.ChildController,
        row.source,
      );
    }
    if (row.templateControllerFlowKind != null) {
      addComponentRole(
        roles,
        renderedKey,
        SemanticApplicationComponentRoleKind.TemplateCompositionHost,
        SemanticApplicationComponentRoleEvidenceKind.TemplateControllerFlow,
        row.source,
      );
      if (row.templateControllerFlowKind === 'iteration') {
        addComponentRole(
          roles,
          renderedKey,
          SemanticApplicationComponentRoleKind.ListRenderer,
          SemanticApplicationComponentRoleEvidenceKind.TemplateControllerFlow,
          row.source,
        );
      }
      if (String(row.templateControllerFlowKind).startsWith('promise')) {
        addComponentRole(
          roles,
          renderedKey,
          SemanticApplicationComponentRoleKind.AsyncBoundary,
          SemanticApplicationComponentRoleEvidenceKind.TemplateControllerFlow,
          row.source,
        );
      }
    }
  }
}

function addBindingDataFlowRoleRows(
  roles: Map<string, Map<string, ComponentRoleAccumulator>>,
  index: ComponentRoleDefinitionIndex,
  rows: readonly SemanticBindingDataFlowRow[],
  nativeFormSources: ReadonlySet<string>,
): void {
  for (const row of rows) {
    const key = index.keyByElementName.get(row.definitionName);
    if (key == null) {
      continue;
    }
    if (bindingDataFlowIsDataEntry(row, nativeFormSources)) {
      addComponentRole(
        roles,
        key,
        SemanticApplicationComponentRoleKind.DataEntrySurface,
        SemanticApplicationComponentRoleEvidenceKind.BindingDataFlow,
        row.source,
      );
    }
    if (sourceIsOutsideComponentTemplate(row.source, index.templateSourcePathByKey.get(key) ?? null)) {
      addComponentRole(
        roles,
        key,
        SemanticApplicationComponentRoleKind.AttributeForwarder,
        SemanticApplicationComponentRoleEvidenceKind.CapturedAttributeForwarding,
        row.source,
      );
    }
  }
}

function addTargetOperationRoleRows(
  roles: Map<string, Map<string, ComponentRoleAccumulator>>,
  index: ComponentRoleDefinitionIndex,
  rows: readonly SemanticTargetOperationRow[],
): void {
  for (const row of rows) {
    const key = index.keyByElementName.get(row.definitionName);
    if (key == null) {
      continue;
    }
    if (row.operationKind === RuntimeBindingTargetOperationKind.EventListenerAdd) {
      addComponentRole(
        roles,
        key,
        SemanticApplicationComponentRoleKind.EventSurface,
        SemanticApplicationComponentRoleEvidenceKind.ListenerOperation,
        row.source,
      );
    }
    if (sourceIsOutsideComponentTemplate(row.source, index.templateSourcePathByKey.get(key) ?? null)) {
      addComponentRole(
        roles,
        key,
        SemanticApplicationComponentRoleKind.AttributeForwarder,
        SemanticApplicationComponentRoleEvidenceKind.CapturedAttributeForwarding,
        row.source,
      );
    }
  }
}

function nativeFormTargetAccessSources(
  rows: readonly SemanticBindingTargetAccessRow[],
): ReadonlySet<string> {
  const sources = new Set<string>();
  for (const row of rows) {
    const key = sourceAddressHandleKey(row.handles?.sourceAddressHandle ?? null);
    if (key != null && targetAccessIsNativeFormValue(row)) {
      sources.add(key);
    }
  }
  return sources;
}

function targetAccessIsNativeFormValue(row: SemanticBindingTargetAccessRow): boolean {
  if (row.targetKind !== RuntimeBindingTargetKind.Node) {
    return false;
  }
  if (
    row.strategy === RuntimeBindingTargetAccessStrategy.CheckedObserver
    || row.strategy === RuntimeBindingTargetAccessStrategy.SelectValueObserver
    || row.strategy === RuntimeBindingTargetAccessStrategy.ValueAttributeObserver
  ) {
    return true;
  }
  return row.targetProperty === 'value'
    && (
      row.targetType === 'HTMLInputElement'
      || row.targetType === 'HTMLSelectElement'
      || row.targetType === 'HTMLTextAreaElement'
    );
}

function bindingDataFlowIsDataEntry(
  row: SemanticBindingDataFlowRow,
  nativeFormSources: ReadonlySet<string>,
): boolean {
  if (
    row.direction !== RuntimeBindingDataFlowDirection.TargetToSource
    && row.direction !== RuntimeBindingDataFlowDirection.TwoWay
  ) {
    return false;
  }
  const key = sourceAddressHandleKey(row.handles?.sourceAddressHandle ?? null);
  return row.valueChannelKind !== RuntimeBindingValueChannelKind.RefTarget
    && key != null
    && nativeFormSources.has(key);
}

function componentRoleKeyForRoute(
  routeConfig: RouteConfigModel,
  index: ComponentRoleDefinitionIndex,
): string | null {
  if (routeConfig.component?.resolvedProductHandle != null) {
    const key = index.keyByProductHandle.get(routeConfig.component.resolvedProductHandle);
    if (key != null) {
      return key;
    }
  }
  return routeConfig.component?.localName == null
    ? null
    : index.keyByClassName.get(routeConfig.component.localName)
      ?? index.keyByElementName.get(routeConfig.component.localName)
      ?? null;
}

function componentRoleKeyForController(
  row: SemanticRuntimeControllerRow,
  index: ComponentRoleDefinitionIndex,
): string | null {
  if (row.definitionName != null) {
    const byElement = index.keyByElementName.get(row.definitionName);
    if (byElement != null) {
      return byElement;
    }
  }
  return row.definitionClassName == null
    ? null
    : index.keyByClassName.get(row.definitionClassName) ?? null;
}

function addComponentRole(
  roles: Map<string, Map<string, ComponentRoleAccumulator>>,
  definitionKey: string,
  roleKind: SemanticApplicationComponentRoleKind,
  evidenceKind: SemanticApplicationComponentRoleEvidenceKind,
  source: SemanticSourceReference | null,
): void {
  const rows = roles.get(definitionKey) ?? new Map<string, ComponentRoleAccumulator>();
  const key = `${roleKind}:${evidenceKind}`;
  const existing = rows.get(key);
  if (existing == null) {
    rows.set(key, {
      roleKind,
      evidenceKind,
      evidenceCount: 1,
      source,
    });
  } else {
    existing.evidenceCount += 1;
    existing.source ??= source;
  }
  roles.set(definitionKey, rows);
}

function finalizeComponentRoleRows(
  roles: ReadonlyMap<string, ReadonlyMap<string, ComponentRoleAccumulator>>,
): ComponentRoleRowsByDefinition {
  const result = new Map<string, readonly SemanticApplicationComponentRoleRow[]>();
  for (const [definitionKey, rows] of roles) {
    result.set(
      definitionKey,
      [...rows.values()]
        .map((row) => ({
          roleKind: row.roleKind,
          evidenceKind: row.evidenceKind,
          evidenceCount: row.evidenceCount,
          source: row.source,
          summary: componentRoleSummary(row.roleKind, row.evidenceKind, row.evidenceCount),
        }))
        .sort((left, right) =>
          left.roleKind.localeCompare(right.roleKind)
          || left.evidenceKind.localeCompare(right.evidenceKind)
        ),
    );
  }
  return result;
}

function componentRoleSummary(
  roleKind: SemanticApplicationComponentRoleKind,
  evidenceKind: SemanticApplicationComponentRoleEvidenceKind,
  count: number,
): string {
  return `${roleKind} from ${count} ${evidenceKind} evidence row(s).`;
}

function componentRoleRowsForDefinition(
  rowsByDefinition: ComponentRoleRowsByDefinition,
  definition: CustomElementDefinition,
): readonly SemanticApplicationComponentRoleRow[] {
  return rowsByDefinition.get(componentDefinitionRoleKey(definition)) ?? [];
}

function componentDefinitionRoleKey(definition: CustomElementDefinition): string {
  return definition.productHandle ?? `${definition.name}:${definition.target.localName ?? 'anonymous'}`;
}

function sourceIsOutsideComponentTemplate(
  source: SemanticSourceReference | null,
  templateSourcePath: string | null,
): boolean {
  return source?.path != null
    && templateSourcePath != null
    && source.path !== templateSourcePath;
}

function sourceAddressHandleKey(handle: AddressHandle | null): string | null {
  return handle;
}

function applicationStyleRows(
  store: KernelStore,
  emission: AureliaAppWorldProjectEmission,
  definitions: readonly CustomElementDefinition[],
  handles: boolean,
): readonly SemanticApplicationStyleAsset[] {
  const sourceByPath = sourceAdmissionsByPath(emission.project.sourceFiles);
  const sites = applicationStyleSites(store, emission, definitions);
  return sites.map((site) =>
    applicationStyleRow(store, sourceByPath, site, handles)
  );
}

function applicationStyleSites(
  store: KernelStore,
  emission: AureliaAppWorldProjectEmission,
  definitions: readonly CustomElementDefinition[],
): readonly ApplicationStyleAssetSite[] {
  return readApplicationStyleAssetSites(
    emission.project,
    emission.typeSystem,
    definitions.map((definition) => ({
      sourcePath: projectSourcePathForAddress(store, emission, definition.sourceAddressHandle),
      className: definition.target.localName,
      elementName: definition.name,
    })),
  );
}

function applicationStyleRow(
  store: KernelStore,
  sourceByPath: ReadonlyMap<string, SourceFileAdmission>,
  site: ApplicationStyleAssetSite,
  handles: boolean,
): SemanticApplicationStyleAsset {
  const styleSource = site.stylePath == null ? null : sourceByPath.get(site.stylePath) ?? null;
  const evidenceSource = sourceByPath.get(site.evidenceSourcePath) ?? null;
  return {
    ownerKind: site.ownerKind,
    assetKind: site.assetKind,
    sourceKind: site.sourceKind,
    ownerSourcePath: site.ownerSourcePath,
    ownerClassName: site.ownerClassName,
    ownerElementName: site.ownerElementName,
    moduleSpecifier: site.moduleSpecifier,
    stylePath: site.stylePath,
    source: styleSource == null ? null : describeAddress(store, styleSource.addressHandle),
    evidenceSource: evidenceSource == null
      ? null
      : sourceSpanReference(store, evidenceSource, site.start, site.end, `style-${site.sourceKind}`),
    ...(handles ? {
      handles: {
        sourceAddressHandle: styleSource?.addressHandle ?? null,
        evidenceSourceAddressHandle: evidenceSource?.addressHandle ?? null,
      },
    } : {}),
  };
}

function applicationStyleRowsByDefinition(
  rows: readonly SemanticApplicationStyleAsset[],
): ReadonlyMap<string, readonly SemanticApplicationStyleAsset[]> {
  const result = new Map<string, SemanticApplicationStyleAsset[]>();
  for (const row of rows) {
    if (row.ownerKind !== 'component' || row.ownerElementName == null) {
      continue;
    }
    const key = componentStyleKeyForNames(row.ownerElementName, row.ownerClassName);
    const existing = result.get(key) ?? [];
    existing.push(row);
    result.set(key, existing);
  }
  return result;
}

function componentStyleKeyForDefinition(definition: CustomElementDefinition): string {
  return componentStyleKeyForNames(definition.name, definition.target.localName);
}

function componentStyleKeyForNames(
  elementName: string,
  className: string | null,
): string {
  return `${elementName}\0${className ?? ''}`;
}

function projectSourcePathForAddress(
  store: KernelStore,
  emission: AureliaAppWorldProjectEmission,
  handle: AddressHandle | null,
): string | null {
  const source = describeAddress(store, handle);
  if (source?.path == null) {
    return null;
  }
  const hostPath = semanticSourceReferenceHostPath(emission.project.workspaceRootDir, source);
  if (hostPath == null) return null;
  const resolution = emission.project.sourceOwnership.resolvePath(hostPath);
  return resolution.kind === 'resolved' ? resolution.source.projectPath : null;
}

function applicationComponentReference(
  store: KernelStore,
  emission: AureliaAppWorldProjectEmission,
  definition: CustomElementDefinition,
  templates: ReturnType<typeof indexApplicationTemplates>,
  componentRoles: ComponentRoleRowsByDefinition,
  stylesByDefinition: ReadonlyMap<string, readonly SemanticApplicationStyleAsset[]>,
  handles: boolean,
  includeTypeSurfaces: boolean,
): SemanticApplicationComponentReference {
  const template = applicationTemplateAsset(store, templates, definition, handles);
  return {
    className: definition.target.localName,
    elementName: definition.name,
    aliases: definition.aliases.map((alias) => alias.name),
    source: describeAddress(store, definition.sourceAddressHandle),
    template,
    styles: stylesByDefinition.get(componentStyleKeyForDefinition(definition)) ?? [],
    roles: componentRoleRowsForDefinition(componentRoles, definition),
    bindables: definition.bindables.map((bindable) => {
      const typeSurface = includeTypeSurfaces
        ? projectBindableTypeSurface(
            store,
            emission.templates.expressionWorld.projector,
            bindable,
            definition.target,
          )
        : emptyBindableTypeSurface();
      return {
        name: bindable.name,
        attribute: bindable.attribute,
        mode: bindable.mode,
        ...typeSurface,
        source: describeAddress(store, bindable.sourceAddressHandle),
        ...(handles ? {
          handles: {
            sourceAddressHandle: bindable.sourceAddressHandle,
          },
        } : {}),
      };
    }),
    dependencies: definition.dependencies.flatMap((dependency) => {
      const dependencyDefinitions = emission.resourceIndex.lookupAllByDependencyReference(dependency)
        .filter((candidate): candidate is CustomElementDefinition => candidate instanceof CustomElementDefinition);
      const components = dependencyDefinitions.length === 0 ? [null] : dependencyDefinitions;
      return components.map((component) => ({
        dependencyKind: dependency.dependencyKind,
        keyName: dependency.keyName,
        localName: dependency.localName,
        registryKind: dependency.registryKind,
        componentName: component?.name ?? null,
        componentClassName: component?.target.localName ?? null,
        source: describeAddress(store, component?.sourceAddressHandle ?? null),
        ...(handles ? {
          handles: {
            identityHandle: dependency.identityHandle,
            definitionProductHandle: component?.productHandle ?? null,
            sourceAddressHandle: component?.sourceAddressHandle ?? null,
          },
        } : {}),
      }));
    }),
    ...(handles ? {
      handles: {
        definitionProductHandle: definition.productHandle,
        definitionIdentityHandle: definition.identityHandle,
        targetIdentityHandle: definition.target.identityHandle,
        sourceAddressHandle: definition.sourceAddressHandle,
        templateSourceAddressHandle: definition.template?.addressHandle ?? null,
      },
    } : {}),
  };
}

function applicationTemplateAsset(
  store: KernelStore,
  templates: ReturnType<typeof indexApplicationTemplates>,
  definition: CustomElementDefinition,
  handles: boolean,
): SemanticApplicationTemplateAsset | null {
  const compilation = templates.first(definition);
  const sourceAddressHandle = definition.template?.addressHandle ?? null;
  if (compilation == null && sourceAddressHandle == null) {
    return null;
  }
  const counts = compilation == null ? null : templates.countsFor(compilation);
  return {
    sourceKind: compilation?.compilation.unit.templateSource.sourceKind ?? definition.template?.kind ?? 'unknown',
    source: describeAddress(store, compilation?.compilation.definition.template?.addressHandle ?? sourceAddressHandle),
    htmlNodes: compilation?.compilation.html.nodes.length ?? null,
    runtimeBindings: counts?.runtimeBindings ?? null,
    runtimeWatchers: compilation?.runtimeAnalysis.runtimeRendering.watchers.length ?? null,
    runtimeTargetOperations: counts?.runtimeTargetOperations ?? null,
    runtimeRendererTargetOperations: counts?.runtimeRendererTargetOperations ?? null,
    runtimeBindingTargetAccesses: counts?.runtimeBindingTargetAccesses ?? null,
    runtimeBindingTargetOperations: counts?.runtimeBindingTargetOperations ?? null,
    runtimeBindingSourceOperations: counts?.runtimeBindingSourceOperations ?? null,
    runtimeBindingValueChannels: counts?.runtimeBindingValueChannels ?? null,
    runtimeBindingDataFlows: counts?.runtimeBindingDataFlows ?? null,
    runtimeBindingObservedDependencies: counts?.runtimeBindingObservedDependencies ?? null,
    openSeams: counts?.openSeams ?? null,
    ...(handles ? {
      handles: {
        sourceAddressHandle: compilation?.compilation.definition.template?.addressHandle ?? sourceAddressHandle,
      },
    } : {}),
  };
}

function applicationFileRows(
  store: KernelStore,
  emission: AureliaAppWorldProjectEmission,
  appRoots: readonly SemanticApplicationRootRow[],
  components: readonly SemanticApplicationComponentRow[],
  services: readonly SemanticApplicationServiceRow[],
  stateCompositions: readonly SemanticApplicationStateCompositionRow[],
  styles: readonly SemanticApplicationStyleAsset[],
  routes: readonly SemanticApplicationRouteRow[],
): readonly SemanticApplicationFileRow[] {
  const files = new Map<string, {
    source: SemanticSourceReference | null;
    roles: Set<ApplicationFileRole>;
  }>();
  const addRole = (
    source: SemanticSourceReference | null,
    role: ApplicationFileRole,
  ): void => {
    if (source == null || source.path == null) {
      return;
    }
    const path = source.path;
    const file = files.get(path) ?? {
      source: source.anchor ?? source,
      roles: new Set<ApplicationFileRole>(),
    };
    file.roles.add(role);
    files.set(path, file);
  };

  for (const appRoot of appRoots) {
    addRole(appRoot.source, 'entrypoint');
    addRole(appRoot.source, 'configuration-source');
  }
  for (const component of components) {
    addRole(component.source, 'component-source');
    addRole(component.template?.source ?? null, 'component-template');
    for (const style of component.styles) {
      addRole(style.source, styleFileRole(style));
    }
  }
  for (const style of styles) {
    if (style.ownerKind === 'global') {
      addRole(style.source, styleFileRole(style));
    }
  }
  for (const route of routes) {
    addRole(route.source, 'route-source');
  }
  for (const service of services) {
    addRole(service.source, service.role);
  }
  for (const stateComposition of stateCompositions) {
    if (stateComposition.valueDeclarationRole != null) {
      addRole(stateComposition.valueDeclarationSource, stateComposition.valueDeclarationRole);
    }
  }
  for (const source of emission.project.sourceFiles) {
    const role = supportSourceRoleForPath(source.path);
    if (role == null) {
      continue;
    }
    addRole(describeAddress(store, source.addressHandle), role);
  }

  return [...files.entries()]
    .map(([path, file]) => ({
      path,
      roles: [...file.roles].sort(),
      source: file.source,
    }))
    .sort((left, right) => left.path.localeCompare(right.path));
}

function applicationTopologySummaryFilePaths(
  store: KernelStore,
  emission: AureliaAppWorldProjectEmission,
  appRoots: readonly AppRoot[],
  definitions: readonly CustomElementDefinition[],
  styles: readonly ApplicationStyleAssetSite[],
  serviceTopology: ApplicationServiceTopology,
  stateCompositions: readonly SemanticApplicationStateCompositionRow[],
  routes: readonly RouteConfigModel[],
): ReadonlySet<string> {
  const files = new Set<string>();
  const addPath = (path: string | null | undefined): void => {
    if (path != null && path.length > 0) {
      files.add(path);
    }
  };
  const addAddress = (handle: AddressHandle | null): void => {
    addPath(projectSourcePathForAddress(store, emission, handle));
  };
  for (const appRoot of appRoots) {
    addAddress(appRoot.sourceAddressHandle);
  }
  for (const definition of definitions) {
    addAddress(definition.sourceAddressHandle);
    addAddress(definition.template?.addressHandle ?? null);
  }
  for (const style of styles) {
    addPath(style.stylePath);
  }
  for (const route of routes) {
    addAddress(route.sourceAddressHandle);
  }
  for (const service of serviceTopology.services) {
    addPath(service.path);
  }
  for (const stateComposition of stateCompositions) {
    addPath(stateComposition.valueDeclarationSourcePath);
  }
  for (const source of emission.project.sourceFiles) {
    if (supportSourceRoleForPath(source.path) != null) {
      addPath(source.path);
    }
  }
  return files;
}

function styleFileRole(style: SemanticApplicationStyleAsset): Extract<ApplicationFileRole, 'component-style' | 'global-style'> {
  return style.ownerKind === 'global' ? 'global-style' : 'component-style';
}

function applicationRouteRows(
  store: KernelStore,
  emission: AureliaAppWorldProjectEmission,
): readonly SemanticApplicationRouteRow[] {
  return emission.routes.readRouteConfigs()
    .map((routeConfig) => applicationRouteRow(store, routeConfig))
    .sort((left, right) =>
      `${left.routeKind}:${left.id ?? ''}:${left.paths.join('|')}:${left.source?.label ?? ''}`
        .localeCompare(`${right.routeKind}:${right.id ?? ''}:${right.paths.join('|')}:${right.source?.label ?? ''}`)
    );
}

function applicationRouteRow(
  store: KernelStore,
  routeConfig: RouteConfigModel,
): SemanticApplicationRouteRow {
  return {
    id: routeConfig.id,
    paths: routeConfig.paths,
    routeKind: routeConfig.routeKind,
    stage: routeConfig.stage,
    closure: routeConfig.closure,
    componentName: routeConfig.component?.localName ?? null,
    resolvedComponentName: resolvedRouteableComponentName(routeConfig.component),
    viewport: routeConfig.viewport,
    childRouteCount: routeConfig.childRoutes.length,
    source: describeAddress(store, routeConfig.sourceAddressHandle),
  };
}

function applicationServiceRows(
  store: KernelStore,
  sourceByPath: ReadonlyMap<string, SourceFileAdmission>,
  sites: readonly ApplicationServiceClassSite[],
): readonly SemanticApplicationServiceRow[] {
  return sites.map((site) => ({
    path: site.path,
    role: site.role,
    className: site.className,
    isExported: site.isExported,
    resolveCallCount: site.resolveCallCount,
    source: describeAddress(store, sourceByPath.get(site.path)?.addressHandle ?? null),
  }));
}

type ServiceSite = ApplicationServiceInjectionSite | ApplicationServiceInteractionSite;

function serviceSiteSource(
  store: KernelStore,
  sources: ReadonlyMap<string, SourceFileAdmission>,
  site: ServiceSite,
): SemanticSourceReference | null {
  const source = sources.get(site.sourcePath);
  const role = 'operationKind' in site ? `service-interaction-${site.operationKind}` : 'di-resolve-call';
  return source == null ? null : sourceSpanReference(store, source, site.start, site.end, role);
}

function applicationInjectionRows(
  store: KernelStore,
  sourceByPath: ReadonlyMap<string, SourceFileAdmission>,
  sourceBySite: ReadonlyMap<ServiceSite, SemanticSourceReference | null>,
  sites: readonly ApplicationServiceInjectionSite[],
): readonly SemanticApplicationInjectionRow[] {
  return sites.map((site) => {
    const keyDeclarationSource = site.keyDeclarationSourcePath == null
      ? null
      : sourceByPath.get(site.keyDeclarationSourcePath) ?? null;
    return {
      mechanism: 'resolve-call' as const,
      consumerPath: site.sourcePath,
      consumerClassName: site.enclosingClassName,
      consumerMemberName: site.enclosingMemberName,
      consumerMemberKind: site.enclosingMemberKind,
      consumerMemberStatic: site.enclosingMemberStatic,
      executionContextKind: site.executionContextKind,
      activeContainerExpectation: site.activeContainerExpectation,
      keyExpressionText: site.keyExpressionText,
      argumentCount: site.argumentCount,
      nullishKeyArguments: site.nullishKeyArguments.map((argument) => ({
        index: argument.index,
        kind: argument.kind,
        text: argument.text,
      })),
      keyName: site.keyName,
      keyDeclarationKind: site.keyDeclarationKind,
      keyDeclarationName: site.keyDeclarationName,
      keyDeclarationSourcePath: site.keyDeclarationSourcePath,
      keyDeclarationRole: site.keyDeclarationRole,
      keyImportModuleSpecifier: site.keyImportModuleSpecifier,
      keyImportName: site.keyImportName,
      keyImportKind: site.keyImportKind,
      source: sourceBySite.get(site) ?? null,
      keyDeclarationSource: keyDeclarationSource == null
        ? null
        : describeAddress(store, keyDeclarationSource.addressHandle),
    };
  });
}

function applicationServiceInteractionRows(
  project: ProjectBootFrame,
  sourceBySite: ReadonlyMap<ServiceSite, SemanticSourceReference | null>,
  sourceRoleByPath: ReadonlyMap<string, ApplicationFileRole>,
  sites: readonly ApplicationServiceInteractionSite[],
): readonly SemanticApplicationServiceInteractionRow[] {
  return sites.map((site) => ({
    operationKind: site.operationKind,
    consumerPath: site.sourcePath,
    consumerRole: applicationInteractionConsumerRole(sourceRoleByPath, project, site.sourcePath)
      ?? supportSourceRoleForPath(site.sourcePath),
    consumerClassName: site.consumerClassName,
    consumerMemberName: site.consumerMemberName,
    targetSourcePath: site.targetSourcePath,
    targetRole: site.targetRole,
    targetClassName: site.targetClassName,
    memberName: site.memberName,
    argumentCount: site.argumentCount,
    isSelfInteraction: site.isSelfInteraction,
    source: sourceBySite.get(site) ?? null,
  }));
}

/** One join over the authored sites. Overview needs the cardinality, not binding rows or their source DTOs. */
function collectServiceInteractionBindings(
  store: KernelStore,
  emission: AureliaAppWorldProjectEmission,
  definitions: readonly CustomElementDefinition[],
  { injections, interactions }: Pick<ApplicationServiceTopology, 'injections' | 'interactions'>,
  detail?: {
    readonly sourceBySite: ReadonlyMap<ServiceSite, SemanticSourceReference | null>;
    readonly roleByPath: ReadonlyMap<string, ApplicationFileRole>;
    readonly dataFlows: readonly SemanticBindingDataFlowRow[];
    readonly rows: SemanticApplicationServiceInteractionBindingRow[];
  },
): number {
  if (injections.length === 0 && interactions.length === 0) return 0;
  const dataFlows = detail?.dataFlows ?? readBindingDataFlowRows(emission, store, true);
  if (dataFlows.length === 0) return 0;
  const roleByPath = detail?.roleByPath ?? applicationInteractionConsumerRoleByPath(store, emission, definitions);
  const classByElement = componentClassNameByDefinitionElementName(definitions);
  const injected = serviceInjectionSitesByComponentMember(injections);
  const byMember = serviceInteractionSitesByComponentMember(interactions, roleByPath, emission.project);
  let count = 0;
  for (const flow of dataFlows) {
    const componentClassName = classByElement.get(flow.definitionName);
    const sourceName = flow.sourceName;
    const handles = flow.handles;
    if (componentClassName == null || sourceName == null || handles?.bindingScopeProductHandle == null) continue;
    const scope = store.readProductDetail(ConfigurationProductDetails.BindingScope, handles.bindingScopeProductHandle);
    if (scope == null) continue;
    const seen = new Map<ServiceSite, Set<string>>();

    const record = (
      root: AccessScopeExpression | CallScopeExpression,
      site: ServiceSite,
      operation: ApplicationServiceInteractionOperationKind,
      member: string,
      assignsRoot: boolean,
    ): void => {
      const interaction = 'operationKind' in site;
      const role = interaction ? site.targetRole : site.keyDeclarationRole;
      const target = interaction ? site.targetClassName : site.keyDeclarationName;
      if (role == null || target == null) return;
      // The same declared member can occur twice in one expression or both halves
      // of a two-way binding. Keep different injection sites and operations separate.
      const key = operation + ':' + member;
      const previous = seen.get(site);
      if (previous?.has(key) || !scopeMemberOwnsSite(store, emission, scope, root, site, assignsRoot)) return;
      if (previous == null) seen.set(site, new Set([key]));
      else previous.add(key);
      count++;
      if (detail == null) return;
      detail.rows.push({
        definitionName: flow.definitionName,
        componentClassName,
        bindingSourceKind: flow.sourceKind,
        bindingSourceName: sourceName,
        bindingSourceRootName: root.name.name,
        bindingDirection: flow.direction,
        bindingTargetProperty: flow.targetProperty,
        interactionOperationKind: operation,
        interactionTargetRole: role,
        interactionTargetClassName: target,
        interactionMemberName: member,
        interactionIsSelfInteraction: interaction && site.isSelfInteraction,
        bindingSource: flow.source,
        interactionSource: detail.sourceBySite.get(site) ?? null,
      });
    };

    const listener = flow.valueChannelKind === RuntimeBindingValueChannelKind.EventHandlerInvocation;
    const handler = listener ? listenerCallee(store, flow) : null;
    for (const handle of handles.accessUseProductHandles) {
      const use = store.readProductDetail(RuntimeExpressionProductDetails.AccessUse, handle);
      if (use?.occurrenceHandle == null || use.lexicalLocal || use.scopeProductHandle !== scope.productHandle) continue;
      const node = store.readHotDetail(RuntimeExpressionHotDetails.TemplateAccessOccurrence, use.occurrenceHandle)?.expression;
      if (node == null || (listener && node !== handler)) continue;
      const write = use.role === RuntimeExpressionAccessRole.WriteTarget;
      if (node.$kind === 'AccessScope' || node.$kind === 'CallScope') {
        const key = semanticApplicationComponentMemberKey(componentClassName, node.name.name);
        for (const site of byMember.get(key) ?? []) {
          record(node, site, site.operationKind, site.memberName, write);
        }
        continue;
      }
      if (node.$kind !== 'AccessMember' && node.$kind !== 'CallMember' && node.$kind !== 'AccessKeyed') continue;
      // A write to state.profile.name targets the profile branch. Walk the receiver
      // spine only: a separate read used to compute a key is not a write target.
      let access = node;
      let root = unwrapExpressionAstNodeParens(access.object);
      while (write && (root.$kind === 'AccessMember' || root.$kind === 'AccessKeyed')) {
        access = root;
        root = unwrapExpressionAstNodeParens(access.object);
      }
      if (root.$kind !== 'AccessScope') continue;
      const key = semanticApplicationComponentMemberKey(componentClassName, root.name.name);
      const sites = injected.get(key);
      if (sites == null) continue;
      const member = directServiceMember(access);
      if (member == null) continue;
      const operation = serviceAccessOperation(flow, write);
      if (operation == null) continue;
      // Writing a member of an injected object still reads the injection itself.
      for (const site of sites) record(root, site, operation, member, false);
    }
  }
  detail?.rows.sort((left, right) =>
    left.definitionName.localeCompare(right.definitionName)
    || left.bindingSourceRootName.localeCompare(right.bindingSourceRootName)
    || left.bindingSourceName.localeCompare(right.bindingSourceName)
    || left.interactionTargetRole.localeCompare(right.interactionTargetRole)
    || left.interactionOperationKind.localeCompare(right.interactionOperationKind)
    || left.interactionMemberName.localeCompare(right.interactionMemberName)
  );
  return count;
}

function componentClassNameByDefinitionElementName(
  definitions: readonly CustomElementDefinition[],
): ReadonlyMap<string, string> {
  const classNameByElementName = new Map<string, string>();
  for (const definition of definitions.toSorted((left, right) =>
    `${left.name}:${left.target.localName ?? ''}`.localeCompare(`${right.name}:${right.target.localName ?? ''}`)
  )) {
    if (definition.target.localName != null) {
      classNameByElementName.set(definition.name, definition.target.localName);
    }
  }
  return classNameByElementName;
}

function serviceInteractionSitesByComponentMember(
  interactions: readonly ApplicationServiceInteractionSite[],
  roleByPath: ReadonlyMap<string, ApplicationFileRole>,
  project: ProjectBootFrame,
): ReadonlyMap<string, readonly ApplicationServiceInteractionSite[]> {
  const interactionsByMember = new Map<string, ApplicationServiceInteractionSite[]>();
  for (const interaction of interactions) {
    if (
      applicationInteractionConsumerRole(roleByPath, project, interaction.sourcePath) !== 'component-source'
      || interaction.consumerClassName == null
      || interaction.consumerMemberName == null
    ) {
      continue;
    }
    const key = semanticApplicationComponentMemberKey(interaction.consumerClassName, interaction.consumerMemberName);
    const rows = interactionsByMember.get(key) ?? [];
    rows.push(interaction);
    interactionsByMember.set(key, rows);
  }
  return interactionsByMember;
}

function serviceInjectionSitesByComponentMember(
  injections: readonly ApplicationServiceInjectionSite[],
): ReadonlyMap<string, readonly ApplicationServiceInjectionSite[]> {
  const injectionsByMember = new Map<string, ApplicationServiceInjectionSite[]>();
  for (const injection of injections) {
    if (
      injection.keyDeclarationRole == null
      || injection.keyDeclarationName == null
      || injection.enclosingClassName == null
      || injection.enclosingMemberName == null
    ) {
      continue;
    }
    const key = semanticApplicationComponentMemberKey(injection.enclosingClassName, injection.enclosingMemberName);
    const rows = injectionsByMember.get(key) ?? [];
    rows.push(injection);
    injectionsByMember.set(key, rows);
  }
  return injectionsByMember;
}

/**
 * Class/name matches only nominate a site. Require the actual slot's owning declaration:
 * an inline local, a different component or a static namesake may even be in the same file.
 */
function scopeMemberOwnsSite(
  store: KernelStore,
  emission: AureliaAppWorldProjectEmission,
  scope: BindingScope,
  root: AccessScopeExpression | CallScopeExpression,
  site: ServiceSite,
  assignsRoot: boolean,
): boolean {
  const { context, slot } = scope.locate(root.name.name, root.ancestor);
  if (context?.contextKind !== BindingContextKind.ViewModel || slot?.targetTypeMemberHandle == null) return false;
  const member = store.readHotDetail(TypeSystemHotDetails.TypeMember, slot.targetTypeMemberHandle);
  const source = emission.typeSystem.readProgramSourceFileByProjectPath(site.sourcePath);
  return source != null && member?.carrier?.declarations.some(declaration =>
    declaration.getSourceFile() === source && declaration.getStart(source) <= site.start && site.end <= declaration.end
    && !(assignsRoot ? ts.isGetAccessorDeclaration(declaration) : ts.isSetAccessorDeclaration(declaration))
  ) === true;
}

function directServiceMember(
  node: Extract<ExpressionAstNode, { $kind: 'AccessMember' | 'CallMember' | 'AccessKeyed' }>,
): string | null {
  if (node.$kind !== 'AccessKeyed') return node.name.name;
  let key = node.key;
  while (key.$kind === 'Paren') key = key.expression;
  return literalPropertyKeyForExpression(key);
}

/** An event's argument reads are not additional handlers. */
function listenerCallee(store: KernelStore, flow: SemanticBindingDataFlowRow): ExpressionAstNode | null {
  const expression = bindingExpressionAstForProductChain(
    store, flow.handles?.expressionProductHandle ?? null, flow.expressionChainIndex ?? 0,
  );
  if (expression == null) return null;
  const target = runtimeAssignmentTargetAstForExpression(expression);
  return target.$kind === 'CallFunction' ? unwrapExpressionAstNodeParens(target.func) : target;
}

function serviceAccessOperation(
  dataFlow: SemanticBindingDataFlowRow,
  write: boolean,
): ApplicationServiceInteractionOperationKind | null {
  if (dataFlow.valueChannelKind === RuntimeBindingValueChannelKind.EventHandlerInvocation) return 'call';
  if (dataFlow.direction === RuntimeBindingDataFlowDirection.Open) return null;
  if (!write) return dataFlow.direction === RuntimeBindingDataFlowDirection.TargetToSource ? null : 'read';
  return (dataFlow.direction === RuntimeBindingDataFlowDirection.TargetToSource
    || dataFlow.direction === RuntimeBindingDataFlowDirection.TwoWay) && dataFlowIsWritable(dataFlow) ? 'write' : null;
}

function dataFlowIsWritable(dataFlow: SemanticBindingDataFlowRow): boolean {
  return dataFlow.sourceAssignmentKind === RuntimeBindingDataFlowSourceAssignmentKind.RuntimeAssignable
    || dataFlow.sourceAssignmentKind === RuntimeBindingDataFlowSourceAssignmentKind.RuntimeAssignableWithTypeScriptStrictness;
}

export function semanticApplicationComponentMemberKey(className: string, memberName: string): string {
  return `${className}\0${memberName}`;
}

function applicationInteractionConsumerRole(
  roleByPath: ReadonlyMap<string, ApplicationFileRole>,
  project: ProjectBootFrame,
  sourcePath: string,
): ApplicationFileRole | null {
  const resolution = project.sourceOwnership.resolveProjectPath(sourcePath);
  return resolution.kind === 'resolved'
    ? roleByPath.get(resolution.source.projectPath) ?? null
    : null;
}

function applicationInteractionConsumerRoleByPath(
  store: KernelStore,
  emission: AureliaAppWorldProjectEmission,
  definitions: readonly CustomElementDefinition[],
): ReadonlyMap<string, ApplicationFileRole> {
  const roleByPath = new Map<string, ApplicationFileRole>();
  for (const definition of definitions) {
    const source = describeAddress(store, definition.sourceAddressHandle);
    if (source?.path == null) continue;
    const resolution = emission.project.sourceOwnership.resolveWorkspacePath(source.path);
    if (resolution.kind === 'resolved') roleByPath.set(resolution.source.projectPath, 'component-source');
  }
  return roleByPath;
}

function applicationStateCompositionRows(
  store: KernelStore,
  emission: AureliaAppWorldProjectEmission,
  serviceTopology: ApplicationServiceTopology,
): readonly SemanticApplicationStateCompositionRow[] {
  const sourceByPath = sourceAdmissionsByPath(emission.project.sourceFiles);
  const sourcePathByFileName = typeSystemSourcePathIndex(emission.project, emission.typeSystem);
  const rows = stateSourceClassDeclarations(emission, serviceTopology).flatMap((stateClass) =>
    stateCompositionRowsForClass({
      store,
      emission,
      sourceByPath,
      sourcePathByFileName,
      serviceTopology,
      stateClass,
    })
  );
  return rows.sort((left, right) =>
    left.ownerPath.localeCompare(right.ownerPath)
    || left.ownerClassName.localeCompare(right.ownerClassName)
    || left.memberName.localeCompare(right.memberName)
  );
}

interface StateCompositionReadContext {
  readonly store: KernelStore;
  readonly emission: AureliaAppWorldProjectEmission;
  readonly sourceByPath: ReadonlyMap<string, SourceFileAdmission>;
  readonly sourcePathByFileName: ReadonlyMap<string, string>;
  readonly serviceTopology: ApplicationServiceTopology;
  readonly stateClass: StateSourceClassDeclaration;
}

interface StateSourceClassDeclaration {
  readonly source: SourceFileAdmission;
  readonly sourceFile: ts.SourceFile;
  readonly declaration: ts.ClassDeclaration;
  readonly ownerClassName: string;
}

function stateSourceClassDeclarations(
  emission: AureliaAppWorldProjectEmission,
  serviceTopology: ApplicationServiceTopology,
): readonly StateSourceClassDeclaration[] {
  const stateClassKeys = new Set(
    serviceTopology.services
      .filter((service) => service.role === 'state-source')
      .map((service) => `${service.sourcePath}\0${service.className}`),
  );
  return emission.project.sourceFiles.flatMap((source) => {
    const sourceFile = emission.typeSystem.readProgramSourceFileByProjectPath(source.path);
    return sourceFile == null
      ? []
      : topLevelNamedClasses(source, sourceFile)
        .filter((entry) => supportSourceRoleForPath(source.path) === 'state-source'
          || stateClassKeys.has(`${source.path}\0${entry.ownerClassName}`));
  });
}

function topLevelNamedClasses(
  source: SourceFileAdmission,
  sourceFile: ts.SourceFile,
): readonly StateSourceClassDeclaration[] {
  return sourceFile.statements.flatMap((declaration) =>
    !ts.isClassDeclaration(declaration) || declaration.name == null
      ? []
      : [{
        source,
        sourceFile,
        declaration,
        ownerClassName: declaration.name.text,
      }]
  );
}

function stateCompositionRowsForClass(
  context: StateCompositionReadContext,
): readonly SemanticApplicationStateCompositionRow[] {
  return context.stateClass.declaration.members.flatMap((member) =>
    stateCompositionRowForMember(context, member)
  );
}

function stateCompositionRowForMember(
  context: StateCompositionReadContext,
  member: ts.ClassElement,
): readonly SemanticApplicationStateCompositionRow[] {
  if (!ts.isPropertyDeclaration(member) || !stateCompositionMemberIsPublic(member)) {
    return [];
  }
  const memberName = propertyMemberName(member.name, context.stateClass.sourceFile);
  const target = stateCompositionTarget(context, member);
  if (memberName == null || target == null) {
    return [];
  }
  return [stateCompositionRow(context, member, memberName, target)];
}

interface StateCompositionTarget {
  readonly type: ts.Type;
  readonly shapeSymbol: ts.Symbol | null;
  readonly valueSymbol: ts.Symbol | null;
  readonly valueDeclaration: ts.ClassDeclaration;
  readonly valueDeclarationSourcePath: string;
  readonly valueDeclarationRole: ApplicationFileRole | null;
  readonly valueSource: SourceFileAdmission | null;
}

function stateCompositionTarget(
  context: StateCompositionReadContext,
  member: ts.PropertyDeclaration,
): StateCompositionTarget | null {
  const type = context.emission.typeSystem.readProgramTypeAtLocation(member.name);
  if (type == null) {
    return null;
  }
  const shapeSymbol = type.aliasSymbol ?? type.getSymbol() ?? null;
  const valueType = stateCompositionValueType(context.emission.typeSystem.checker, type);
  const valueSymbol = valueType.aliasSymbol ?? valueType.getSymbol() ?? null;
  const valueDeclaration = valueSymbol?.declarations?.[0] ?? null;
  if (valueDeclaration == null || !ts.isClassDeclaration(valueDeclaration)) {
    return null;
  }
  const valueDeclarationSourcePath = context.sourcePathByFileName.get(
    normalizeTypeSystemSourceFileName(valueDeclaration.getSourceFile().fileName),
  ) ?? null;
  if (valueDeclarationSourcePath == null) {
    return null;
  }
  const valueDeclarationRole = stateCompositionValueDeclarationRole(
    context,
    valueDeclarationSourcePath,
    valueDeclaration.name?.text ?? valueSymbol?.getName() ?? null,
  );
  if (!stateCompositionValueIsLocalStateShape(member, valueDeclarationSourcePath, valueDeclarationRole)) {
    return null;
  }
  return {
    type,
    shapeSymbol,
    valueSymbol,
    valueDeclaration,
    valueDeclarationSourcePath,
    valueDeclarationRole,
    valueSource: context.sourceByPath.get(valueDeclarationSourcePath) ?? null,
  };
}

function stateCompositionRow(
  context: StateCompositionReadContext,
  member: ts.PropertyDeclaration,
  memberName: string,
  target: StateCompositionTarget,
): SemanticApplicationStateCompositionRow {
  const { store, emission, stateClass } = context;
  return {
    ownerPath: stateClass.source.path,
    ownerClassName: stateClass.ownerClassName,
    memberName,
    memberKind: 'property',
    valueType: emission.typeSystem.checker.typeToString(target.type),
    valueTypeShapeKind: classifyCheckerTypeShape(target.type, target.shapeSymbol),
    valueDeclarationKind: 'class',
    valueDeclarationName: target.valueDeclaration.name?.text ?? target.valueSymbol?.getName() ?? null,
    valueDeclarationSourcePath: target.valueDeclarationSourcePath,
    valueDeclarationRole: target.valueDeclarationRole,
    source: sourceSpanReference(
      store,
      stateClass.source,
      member.name.getStart(stateClass.sourceFile),
      member.name.end,
      'state-composition-member',
    ),
    valueDeclarationSource: target.valueSource == null
      ? null
      : describeAddress(store, target.valueSource.addressHandle),
  };
}

function stateCompositionValueType(
  checker: ts.TypeChecker,
  type: ts.Type,
): ts.Type {
  return checkerNumberIndexValueType(checker, type) ?? type;
}

function stateCompositionValueDeclarationRole(
  context: StateCompositionReadContext,
  valueDeclarationSourcePath: string,
  valueDeclarationName: string | null,
): ApplicationFileRole | null {
  const role = valueDeclarationName == null
    ? null
    : context.serviceTopology.services.find((service) =>
      service.sourcePath === valueDeclarationSourcePath && service.className === valueDeclarationName
    )?.role ?? null;
  return role
    ?? supportSourceRoleForPath(valueDeclarationSourcePath)
    ?? 'model-source';
}

function stateCompositionMemberIsPublic(member: ts.PropertyDeclaration): boolean {
  const flags = ts.getCombinedModifierFlags(member);
  return (flags & (ts.ModifierFlags.Private | ts.ModifierFlags.Protected)) === 0;
}

function stateCompositionValueIsLocalStateShape(
  member: ts.PropertyDeclaration,
  valueDeclarationSourcePath: string | null,
  valueDeclarationRole: ApplicationFileRole | null,
): boolean {
  if (valueDeclarationSourcePath == null) {
    return false;
  }
  if (
    valueDeclarationRole === 'state-source'
    || valueDeclarationRole === 'model-source'
    || valueDeclarationRole === 'service-source'
  ) {
    return true;
  }
  return member.initializer != null && ts.isNewExpression(unwrapPropertyInitializer(member.initializer));
}

function unwrapPropertyInitializer(expression: ts.Expression): ts.Expression {
  let current = expression;
  while (
    ts.isAsExpression(current)
    || ts.isTypeAssertionExpression(current)
    || ts.isSatisfiesExpression(current)
    || ts.isParenthesizedExpression(current)
  ) {
    current = current.expression;
  }
  return current;
}

function propertyMemberName(
  name: ts.PropertyName,
  sourceFile: ts.SourceFile,
): string | null {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)) {
    return name.text;
  }
  return name.getText(sourceFile);
}

function sourceAdmissionsByPath(
  sources: readonly SourceFileAdmission[],
): ReadonlyMap<string, SourceFileAdmission> {
  return new Map(sources.map((source) => [source.path, source]));
}

function sourceSpanReference(
  store: KernelStore,
  source: SourceFileAdmission,
  start: number,
  end: number,
  role: string,
): SemanticSourceReference {
  const anchor = describeAddress(store, source.addressHandle);
  return {
    kind: 'source-span-address',
    label: `${anchor?.label ?? source.path}@${start}..${end}`,
    path: anchor?.path ?? source.path,
    start,
    end,
    role,
    anchor,
  };
}

type TopologyHandles = Pick<CustomElementDefinition, 'productHandle' | 'identityHandle'>;

/**
 * The two keys are alternatives, not a product lookup with identity fallback.
 * The reverse scan keeps the first ordinal per key, including null keys.
 */
function firstByHandles<T>(
  rows: readonly T[],
  handles: (row: T) => TopologyHandles | null,
): (key: TopologyHandles) => T | null {
  const product = new Map<ProductHandle | null, number>();
  const identity = new Map<IdentityHandle | null, number>();
  for (let i = rows.length - 1; i >= 0; i--) {
    const key = handles(rows[i]!);
    if (key == null) continue;
    product.set(key.productHandle, i);
    identity.set(key.identityHandle, i);
  }
  return key => {
    const index = Math.min(product.get(key.productHandle) ?? rows.length, identity.get(key.identityHandle) ?? rows.length);
    return index === rows.length ? null : rows[index]!;
  };
}

/** Only full topology needs compilation totals, visibility or binding products. */
function indexApplicationTemplates(
  store: KernelStore,
  emission: AureliaAppWorldProjectEmission,
  definitions: readonly CustomElementDefinition[],
) {
  const resources = emission.templates.resources;
  const first = firstByHandles(resources, row => row.compilation.definition);
  const products = new Map<ProductHandle | null, number>();
  const identities = new Map<IdentityHandle | null, number>();
  const pairs = new Map<ProductHandle | null, Map<IdentityHandle | null, number>>();
  const byRoot = new Map<IdentityHandle, TemplateResourceRuntimeAnalysisEmission[]>();
  for (const resource of resources) {
    const { definition, compilerWorld } = resource.compilation;
    const { productHandle, identityHandle } = definition;
    products.set(productHandle, (products.get(productHandle) ?? 0) + 1);
    identities.set(identityHandle, (identities.get(identityHandle) ?? 0) + 1);
    const matches = pairs.get(productHandle) ?? new Map<IdentityHandle | null, number>();
    matches.set(identityHandle, (matches.get(identityHandle) ?? 0) + 1);
    pairs.set(productHandle, matches);
    const root = compilerWorld.world.appRoot?.identityHandle;
    if (root != null) {
      const owned = byRoot.get(root) ?? [];
      owned.push(resource);
      byRoot.set(root, owned);
    }
  }

  const visible = new Map<ProductHandle | null, number>();
  for (const definition of definitions) visible.set(definition.productHandle, 0);
  for (const world of emission.appWorld.compilerWorlds) {
    const seen = new Set<ProductHandle | null>();
    for (const row of world.resourceScope.resources) {
      if (visible.has(row.definitionProductHandle)) seen.add(row.definitionProductHandle);
      if (visible.has(row.resourceProductHandle)) seen.add(row.resourceProductHandle);
      if (seen.size === visible.size) break;
    }
    for (const product of seen) visible.set(product, (visible.get(product) ?? 0) + 1);
  }

  // Multiple roots can project the same first compilation. Share only scalar counts
  // within this answer, not the public objects or a retained compiler generation.
  const counts = new Map<TemplateResourceRuntimeAnalysisEmission, ReturnType<typeof templateBindingCounts> & { openSeams: number }>();
  return {
    first,
    visible,
    countsFor(resource: TemplateResourceRuntimeAnalysisEmission) {
      let row = counts.get(resource);
      if (row == null) {
        row = {
          ...templateBindingCounts(new ResourceLocalBindings(store, resource)),
          openSeams: resource.compilation.compiledTemplate.openSeams.length + resource.runtimeAnalysis.readOpenSeams().length,
        };
        counts.set(resource, row);
      }
      return row;
    },
    count({ productHandle, identityHandle }: TopologyHandles) {
      // One emitted row can match both sides of the union. Do not count it twice.
      return (products.get(productHandle) ?? 0) + (identities.get(identityHandle) ?? 0)
        - (pairs.get(productHandle)?.get(identityHandle) ?? 0);
    },
    compiledAtRoot(root: AppRoot, definition: CustomElementDefinition) {
      let count = 0;
      for (const { compilation } of byRoot.get(root.identityHandle) ?? []) {
        if (compilation.definition.productHandle === definition.productHandle
          || compilation.definition.identityHandle === definition.identityHandle) {
          count += compilation.compiledTemplate.compiledTemplates.length;
        }
      }
      return count;
    },
  };
}
