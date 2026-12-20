import type { PluginOption } from 'vite';
import type { BuiltInControllersObservation } from './built-in-controllers-scenario.js';
import type { BrowserRecoveryApplicationObservation } from './browser-recovery-scenario.js';
import type { ExplicitShadowApplicationObservation } from './explicit-shadow-scenario.js';
import type { CompilerHooksApplicationObservation } from './compiler-hooks-scenario.js';
import type { CompatibleHooksApplicationObservation } from './compatible-hooks-scenario.js';
import type { ContentAttributesApplicationObservation } from './content-attributes-scenario.js';
import type { ContentMovesApplicationObservation } from './content-moves-scenario.js';
import type { OrdinaryHooksApplicationObservation } from './ordinary-hooks-scenario.js';
import type { StateStoreListApplicationObservation } from './state-store-list-scenario.js';
import type { LocalizedFormApplicationObservation } from './localized-form-scenario.js';
import type { CeCompositionApplicationObservation } from './ce-composition-scenario.js';
import type { ComponentLifetimeObservation } from './component-lifetime-scenario.js';
import type { PatchworksObservation } from './patchworks-scenario.js';
import type { PageDelivery, WrittenBuild } from './delivery.js';

export type AssuranceLane = 'jit' | 'aot';
export const assuranceScenarios = [
  'g0', 'hello-world', 'local-templates', 'built-in-controllers', 'browser-recovery', 'explicit-shadow',
  'compiler-hooks', 'strict-compiler-hooks', 'ordinary-hooks', 'compatible-hooks', 'content-attributes',
  'content-moves', 'routed-storefront', 'state-backed-form', 'state-store-list', 'localized-form',
  'ce-composition', 'projects-and-milestones', 'component-lifetime', 'patchworks',
] as const;
export type AssuranceScenario = typeof assuranceScenarios[number];

export type EmissionFalsifier =
  | 'mutate-instruction'
  | 'restore-needs-compile'
  | 'drop-nested-definition';

export interface AotAdapterRequest {
  readonly fixtureRoot: string;
  readonly sourceRoot: string;
  readonly entryHtml: string;
  readonly falsifier?: EmissionFalsifier;
  readonly compilationMode?: 'strict' | 'compatible';
}

/**
 * Narrow integration seam implemented by the build-only AOT adapter. The
 * returned plugins are the complete AOT preset, including any conventions
 * bridge it needs. The assurance package deliberately does not assemble that
 * semantic pipeline itself.
 */
export interface AotAssuranceAdapter {
  readonly plugins: PluginOption;
  readEvidence(moduleGraph: readonly RenderedModuleEvidence[]): Promise<AotBuildEvidence>;
  dispose?(): Promise<void> | void;
}

export interface AotAssuranceAdapterModule {
  createAotAssuranceAdapter(request: AotAdapterRequest): Promise<AotAssuranceAdapter> | AotAssuranceAdapter;
}

export interface AotArtifactReceipt {
  readonly generation: string;
  readonly sourceId: string;
  readonly moduleId: string;
  readonly definitionName: string;
  /** Semantic plan before any assurance-only intervention. */
  readonly needsCompile: false;
  readonly sourceMap: {
    readonly generatedFile: string;
    readonly sources: readonly string[];
  };
}

export interface AotBuildEvidence {
  /** Changed emitted modules which contributed to a chunk. Not proof of execution or activation. */
  readonly intervention?: {
    readonly mode: EmissionFalsifier;
    readonly changes: readonly {
      readonly moduleId: string;
      readonly role: 'definition' | 'patch' | 'application';
      readonly beforeSha256: string;
      readonly afterSha256: string;
    }[];
  };
  /** Actual application analyses, including conditional deeper inquiry on the same semantic runtime. */
  readonly analysisCount: number;
  readonly compilation: {
    readonly mode: 'strict' | 'compatible' | 'hybrid';
    readonly fallbackScope: 'none' | 'application' | 'template';
    readonly preserved: readonly {
      readonly resourceName: string;
      readonly disposition: 'unsupported-hook' | 'application-fallback' | 'explicit-runtime';
    }[];
  };
  readonly analysis: {
    readonly depth: 'runtime-topology' | 'binding-observation';
    readonly templateBreadth: 'app-aggregate';
  };
  readonly artifacts: readonly AotArtifactReceipt[];
  readonly runtimeConfiguration: AotRuntimeConfigurationEvidence;
}

export interface AotRuntimeRegistrationReference {
  readonly moduleSpecifier: string;
  readonly exportName: string;
}

export type AotRuntimeRegistrationSelection =
  | { readonly kind: 'conservative-group'; readonly group: AotRuntimeRegistrationReference }
  | { readonly kind: 'exact-leaves'; readonly leaves: readonly AotRuntimeRegistrationReference[] };

export interface AotRuntimeConfigurationEvidence {
  readonly mode: string;
  readonly occurrences: readonly {
    readonly carrierKind: string;
    readonly disposition: string;
  }[];
  readonly modules: readonly {
    readonly moduleSpecifier: string;
    readonly registrations: {
      readonly resources: AotRuntimeRegistrationSelection;
      readonly eventModifier: AotRuntimeRegistrationReference | null;
      readonly renderers: AotRuntimeRegistrationSelection;
    };
  }[];
}

export interface RenderedModuleEvidence {
  readonly chunkFile: string;
  readonly moduleId: string;
  readonly renderedLength: number;
  readonly renderedExports: readonly string[];
}

export interface RuntimeProbeSnapshot {
  readonly parserParse: number;
}

export interface DomAttributeTranscript {
  readonly name: string;
  readonly value: string;
}

export type DomNodeTranscript =
  | {
    readonly kind: 'element';
    readonly name: string;
    readonly namespace: string | null;
    readonly attributes: readonly DomAttributeTranscript[];
    readonly children: readonly DomNodeTranscript[];
  }
  | { readonly kind: 'text'; readonly value: string }
  | { readonly kind: 'comment'; readonly value: string };

export interface LiveElementTranscript {
  readonly id: string;
  readonly value?: string;
  readonly checked?: boolean;
  readonly selectedIndex?: number;
}

interface ApplicationObservationBase {
  readonly live: readonly LiveElementTranscript[];
  readonly focus: string | null;
}

export interface G0ApplicationObservation extends ApplicationObservationBase {
  readonly kind: 'g0';
  readonly dom: readonly DomNodeTranscript[];
  readonly model: unknown;
  readonly events: readonly string[];
  readonly browserStructure: {
    readonly parentId: string | null;
    readonly nextElementId: string | null;
  };
  readonly svgNamespace: string | null;
}

export interface HelloWorldApplicationObservation extends ApplicationObservationBase {
  readonly kind: 'hello-world';
  readonly model: HelloWorldObservation;
}

export interface RoutedStorefrontApplicationObservation extends ApplicationObservationBase {
  readonly kind: 'routed-storefront';
  readonly model: RoutedStorefrontObservation;
}

export interface StateBackedFormApplicationObservation extends ApplicationObservationBase {
  readonly kind: 'state-backed-form';
  readonly model: StateBackedFormObservation;
}

export interface LocalTemplatesApplicationObservation extends ApplicationObservationBase {
  readonly kind: 'local-templates';
  readonly model: LocalTemplatesObservation;
}

export interface ProjectsAndMilestonesApplicationObservation extends ApplicationObservationBase {
  readonly kind: 'projects-and-milestones';
  readonly model: ProjectsAndMilestonesObservation;
}

export type ApplicationObservation =
  | G0ApplicationObservation
  | HelloWorldApplicationObservation
  | LocalTemplatesApplicationObservation
  | BuiltInControllersObservation
  | BrowserRecoveryApplicationObservation
  | ExplicitShadowApplicationObservation
  | CompilerHooksApplicationObservation
  | OrdinaryHooksApplicationObservation
  | CompatibleHooksApplicationObservation
  | ContentAttributesApplicationObservation
  | ContentMovesApplicationObservation
  | RoutedStorefrontApplicationObservation
  | StateBackedFormApplicationObservation
  | StateStoreListApplicationObservation
  | LocalizedFormApplicationObservation
  | CeCompositionApplicationObservation
  | ComponentLifetimeObservation
  | PatchworksObservation
  | ProjectsAndMilestonesApplicationObservation;

export interface CheckpointTranscript {
  readonly label: string;
  readonly observation: ApplicationObservation;
}

export interface SemanticTranscript {
  readonly checkpoints: readonly CheckpointTranscript[];
  readonly teardownEvents: readonly string[] | null;
  readonly console: readonly string[];
  readonly pageErrors: readonly string[];
}

export interface LaneTranscript {
  readonly lane: AssuranceLane;
  readonly semantic: SemanticTranscript;
  readonly probes: RuntimeProbeSnapshot | null;
  /** Present when the caller supplied a verified build for this page. */
  readonly delivery?: PageDelivery;
}

export interface LaneBuildReceipt {
  readonly lane: AssuranceLane;
  readonly durationMs: number;
  readonly moduleGraph: readonly RenderedModuleEvidence[];
  readonly written: WrittenBuild;
}

export interface AssuranceReceipt {
  readonly scenario: AssuranceScenario;
  readonly fixture: string;
  /** Paired index.html, src/ and public/ bytes, not a build configuration or dependency digest. */
  readonly sourceTree: string;
  readonly builds: readonly [LaneBuildReceipt, LaneBuildReceipt];
  readonly transcripts: readonly [LaneTranscript, LaneTranscript];
  readonly aot: AotBuildEvidence;
}

export interface HelloWorldCardObservation {
  readonly label: string;
  readonly description: string;
  readonly sku: string;
  readonly stockText: string;
  readonly selected: boolean;
  readonly progressWidth: string;
  readonly svgLabel: string | null;
  readonly svgNamespace: string | null;
  readonly circleStrokeWidth: string;
  readonly foreignObjectWidth: string;
  readonly foreignObjectHtmlNamespace: string | null;
}

export interface LocalTemplatesObservation {
  readonly ownedDependencyHookDocuments: readonly (string | null)[];
  readonly ownedDependencyMoves: readonly (readonly string[])[];
  readonly ownedDependencyRemovals: { readonly nodes: number; readonly attributes: number };
  readonly message: string;
  readonly cardValues: readonly string[];
  readonly ownedDependencyCount: number;
  readonly peerCardValue: string | null;
  readonly nestedValue: string | null;
  readonly conventionValue: string | null;
}

export interface HelloWorldObservation {
  readonly heading: string;
  readonly searchValue: string;
  readonly onlyInStock: boolean;
  readonly headerProgress: string;
  readonly preview: {
    readonly classes: readonly string[];
    readonly title: string | null;
    readonly displayTone: string | null;
    readonly name: string;
    readonly description: string;
    readonly stockLabel: string;
    readonly badgeClasses: readonly string[];
    readonly badgeText: string;
  };
  readonly cards: readonly HelloWorldCardObservation[];
  readonly emptyMessage: string | null;
}

export interface RoutedStorefrontLinkObservation {
  readonly label: string;
  readonly location: string;
  readonly active: boolean;
}

export interface RoutedStorefrontCardObservation {
  readonly name: string;
  readonly summary: string;
  readonly price: string;
  readonly stock: string;
  readonly availability: string;
  readonly classes: readonly string[];
  readonly padding: string;
  readonly borderColor: string;
  readonly detailLocation: string;
  readonly selectDisabled: boolean;
}

export interface RoutedStorefrontListObservation {
  readonly kind: 'list';
  readonly heading: string;
  readonly searchValue: string;
  readonly onlyInStock: boolean;
  readonly badgeFilter: string;
  readonly badgeOptions: readonly string[];
  readonly messages: readonly string[];
  readonly cards: readonly RoutedStorefrontCardObservation[];
}

export interface RoutedStorefrontDetailObservation {
  readonly kind: 'detail';
  readonly heading: string;
  readonly summary: string;
  readonly fields: readonly { readonly label: string; readonly value: string }[];
  readonly allItemsLocation: string;
  readonly selectDisabled: boolean;
}

export type RoutedStorefrontRouteObservation =
  | RoutedStorefrontListObservation
  | RoutedStorefrontDetailObservation;

export interface RoutedStorefrontObservation {
  readonly location: string;
  readonly documentTitle: string;
  readonly shellClasses: readonly string[];
  readonly selectionCount: number;
  readonly selectionProgress: string;
  readonly catalogStatus: string;
  readonly navigation: readonly RoutedStorefrontLinkObservation[];
  readonly route: RoutedStorefrontRouteObservation;
  readonly selectedNames: readonly string[];
  readonly emptySelectionMessage: string | null;
}

export interface StateBackedFormFieldObservation {
  readonly label: string;
  readonly labelFor: string;
  readonly id: string;
  readonly type: string;
  readonly value: string;
}

export interface StateBackedFormSelectObservation {
  readonly options: readonly string[];
  readonly selected: readonly string[];
}

export interface StateBackedFormObservation {
  readonly selectedRequest: string;
  readonly requestOptions: readonly string[];
  readonly submissionCount: number;
  readonly formClasses: readonly string[];
  readonly submitDisabled: boolean;
  readonly fields: readonly StateBackedFormFieldObservation[];
  readonly notes: string;
  readonly urgent: boolean;
  readonly contactPreference: readonly {
    readonly label: string;
    readonly checked: boolean;
  }[];
  readonly primaryTopic: StateBackedFormSelectObservation;
  readonly assignee: StateBackedFormSelectObservation;
  readonly topics: StateBackedFormSelectObservation;
}

export interface ProjectsAndMilestonesLinkObservation {
  readonly label: string;
  readonly location: string;
}

export interface ProjectsAndMilestonesSelectObservation {
  readonly options: readonly string[];
  readonly selected: string;
}

export interface ProjectListRouteObservation {
  readonly kind: 'project-list';
  readonly heading: string;
  readonly name: string;
  readonly phase: string;
  readonly projects: readonly {
    readonly name: string;
    readonly detailLocation: string;
  }[];
}

export interface ProjectDetailRouteObservation {
  readonly kind: 'project-detail';
  readonly heading: string;
  readonly phase: string;
  readonly backLocation: string;
  readonly assignments: readonly {
    readonly title: string;
    readonly status: string;
    readonly detailLocation: string;
  }[];
}

export interface MilestoneListRouteObservation {
  readonly kind: 'milestone-list';
  readonly heading: string;
  readonly milestones: readonly {
    readonly title: string;
    readonly detailLocation: string;
  }[];
}

export interface MilestoneDetailRouteObservation {
  readonly kind: 'milestone-detail';
  readonly heading: string;
  readonly targetDate: string;
  readonly backLocation: string;
}

export interface AssignmentListRouteObservation {
  readonly kind: 'assignment-list';
  readonly heading: string;
  readonly title: string;
  readonly done: boolean;
  readonly project: ProjectsAndMilestonesSelectObservation;
  readonly statusMessage: string | null;
  readonly assignments: readonly {
    readonly title: string;
    readonly project: string;
    readonly projectLocation: string;
    readonly status: string;
    readonly detailLocation: string;
  }[];
}

export interface AssignmentDetailRouteObservation {
  readonly kind: 'assignment-detail';
  readonly heading: string;
  readonly status: string;
  readonly project: string;
  readonly backLocation: string;
}

export interface ReviewListRouteObservation {
  readonly kind: 'review-list';
  readonly heading: string;
  readonly title: string;
  readonly done: boolean;
  readonly reviewer: ProjectsAndMilestonesSelectObservation;
  readonly statusMessage: string | null;
  readonly reviews: readonly {
    readonly title: string;
    readonly reviewer: string;
    readonly status: string;
    readonly detailLocation: string;
  }[];
}

export interface ReviewDetailRouteObservation {
  readonly kind: 'review-detail';
  readonly heading: string;
  readonly status: string;
  readonly reviewer: string;
  readonly backLocation: string;
}

export type ProjectsAndMilestonesRouteObservation =
  | ProjectListRouteObservation
  | ProjectDetailRouteObservation
  | MilestoneListRouteObservation
  | MilestoneDetailRouteObservation
  | AssignmentListRouteObservation
  | AssignmentDetailRouteObservation
  | ReviewListRouteObservation
  | ReviewDetailRouteObservation;

export interface ProjectsAndMilestonesObservation {
  readonly location: string;
  readonly documentTitle: string;
  readonly navigation: readonly ProjectsAndMilestonesLinkObservation[];
  readonly route: ProjectsAndMilestonesRouteObservation;
}
