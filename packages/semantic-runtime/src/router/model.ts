import type { SemanticFrameworkTarget } from '../framework/versions.js';
import { auLink } from '../kernel/au-link.js';
import type {
  AddressHandle,
  IdentityHandle,
  ProductHandle,
  ProvenanceHandle,
} from '../kernel/handles.js';
import type { FieldProvenance } from '../kernel/provenance.js';
import type { ContainerReference } from '../di/container-reference.js';
import type { AppRootReference } from '../configuration/app-root.js';
import type { RouterDeployment } from './deployment-base.js';
import type { RouterFrameworkErrorCode } from './framework-error-code.js';
import type { RouteRecognizerRawErrorAuthority } from './framework-raw-error-authority.js';
import type { OpenSeamReasonKind } from '../kernel/open-seam.js';
import type { BuiltInTemplateControllerChildViewCardinality } from '../template/template-controller-semantics.js';

export const enum RouterModelKind {
  Registration = 'registration',
  Configuration = 'configuration',
  ServiceToken = 'service-token',
  Options = 'options',
  Router = 'router',
  ContextRouter = 'context-router',
  CurrentRoute = 'current-route',
  RouteContext = 'route-context',
  RouteContextParameterRead = 'route-context-parameter-read',
  RouteConfigContext = 'route-config-context',
  RouteConfigContribution = 'route-config-contribution',
  RouteConfig = 'route-config',
  RouteableComponent = 'routeable-component',
  Viewport = 'viewport',
  ViewportAgent = 'viewport-agent',
  ComponentAgent = 'component-agent',
  RouteNode = 'route-node',
  RouteTree = 'route-tree',
  Issue = 'issue',
  ViewportRequest = 'viewport-request',
  ViewportInstruction = 'viewport-instruction',
  ViewportInstructionTree = 'viewport-instruction-tree',
  NavigationInstruction = 'navigation-instruction',
}

export const enum RouterServiceTokenKind {
  RouterOptions = 'router-options',
  Router = 'router',
  ContextRouter = 'context-router',
  CurrentRoute = 'current-route',
  RouteContext = 'route-context',
}

export const enum RouteConfigKind {
  Route = 'route',
  ChildRoute = 'child-route',
  Redirect = 'redirect',
  Open = 'open',
}

export const enum RouteConfigOriginKind {
  RouteDecorator = 'route-decorator',
  ConfigureCall = 'configure-call',
  ClassStaticDefaults = 'class-static-defaults',
  ChildRoutesProperty = 'child-routes-property',
  DynamicHook = 'dynamic-hook',
}

export const enum RouteConfigValueKind {
  ObjectLiteral = 'object-literal',
  PathExpression = 'path-expression',
  RouteableComponent = 'routeable-component',
  ClassStaticDefaults = 'class-static-defaults',
  OpenExpression = 'open-expression',
}

export const enum RouteConfigExecutionKind {
  Declarative = 'declarative',
  Embedded = 'embedded',
  Executed = 'executed',
  Unproven = 'unproven',
}

export const enum RouteConfigContributionEffectKind {
  Selected = 'selected',
  Merged = 'merged',
  Overwritten = 'overwritten',
  Applied = 'applied',
  Unproven = 'unproven',
  OpensDefinition = 'opens-definition',
}

export const enum RouteConfigStageKind {
  Definition = 'definition',
  Applied = 'applied',
}

/** Whether a router product is exact or retains product-relevant open pressure. */
export const enum RouterClosureKind {
  /** Every field consumed to produce this router product is statically exact. */
  Closed = 'closed',
  /** The product retains a usable candidate beside unresolved causal pressure. */
  Open = 'open',
}

export const enum RouteConfigFieldStateKind {
  Absent = 'absent',
  Closed = 'closed',
  Referential = 'referential',
  Open = 'open',
}

/** Whether one effective RouterOptions value came from the framework default or an accepted authored contribution. */
export const enum RouterOptionsFieldStateKind {
  Defaulted = 'defaulted',
  Configured = 'configured',
}

/** How far a router topology product has progressed toward live navigation state. */
export const enum RouterRealizationStageKind {
  Potential = 'potential',
  Planned = 'planned',
  Live = 'live',
}

/** Static closure state for one au-viewport bindable. */
export const enum ViewportFieldStateKind {
  Defaulted = 'defaulted',
  Closed = 'closed',
  Referential = 'referential',
  Open = 'open',
}

/** Aggregate result of matching one ViewportRequest against potential viewport agents. */
export const enum ViewportAgentCandidateResolutionKind {
  None = 'none',
  Sole = 'sole',
  Multiple = 'multiple',
  Open = 'open',
}

export const enum NavigationInstructionKind {
  String = 'string',
  ViewportInstruction = 'viewport-instruction',
  CustomElementDefinition = 'custom-element-definition',
  Promise = 'promise',
  RouteViewModel = 'route-view-model',
  NavigationStrategy = 'navigation-strategy',
  Unknown = 'unknown',
}

/** Authored router vocabulary used to resolve one template navigation value to its declaration. */
export const enum RouterNavigationTargetKind {
  /** RouteExpression navigation resolves through an authored RouteConfig path. */
  RoutePath = 'route-path',
  /** Navigation resolves through an effective RouteConfig id, including childless RC strings. */
  RouteId = 'route-id',
}

export const enum RouteableComponentKind {
  CustomElementName = 'custom-element-name',
  ClassReference = 'class-reference',
  ResourceDefinition = 'resource-definition',
  Promise = 'promise',
  Factory = 'factory',
  NavigationStrategy = 'navigation-strategy',
  Open = 'open',
}

export const enum RouteRecognizerModelKind {
  RouteRecognizer = 'route-recognizer',
  ConfigurableRoute = 'configurable-route',
  Endpoint = 'endpoint',
  State = 'state',
  RecognizedRoute = 'recognized-route',
  Issue = 'issue',
}

export const enum RouteRecognizerSegmentKind {
  Static = 'static',
  Dynamic = 'dynamic',
  Star = 'star',
  Residue = 'residue',
}

export const enum RouteRecognizerStateKind {
  Separator = 'separator',
  Static = 'static',
  Dynamic = 'dynamic',
  Star = 'star',
  Residue = 'residue',
}

export const enum RouteRecognizerOwnershipKind {
  Own = 'own',
  InheritedFromParent = 'inherited-from-parent',
}

export const enum RouteRecognizerIssueKind {
  DuplicatePath = 'duplicate-path',
  AmbiguousEndpoint = 'ambiguous-endpoint',
  ReservedParameterName = 'reserved-parameter-name',
  InvalidParameterConstraint = 'invalid-parameter-constraint',
}

export const enum RouterIssuePhase {
  RouterConfigurationRegistration = 'router-configuration-registration',
  RouteConfigValidation = 'route-config-validation',
  RouteConfigContextChildRouteConfiguration = 'route-config-context-child-route-configuration',
  RouteContextLazyImportResolution = 'route-context-lazy-import-resolution',
  RouteableComponentResolution = 'routeable-component-resolution',
  TypedNavigationInstructionCreation = 'typed-navigation-instruction-creation',
  RouteExpressionParsing = 'route-expression-parsing',
  RouteContextEagerPathGeneration = 'route-context-eager-path-generation',
  RouteRecognition = 'route-recognition',
  RouteTreeRedirectResolution = 'route-tree-redirect-resolution',
  RouteTreeViewportResolution = 'route-tree-viewport-resolution',
  RouteTreeRedirectMigration = 'route-tree-redirect-migration',
  RouteContextParameterReadOwnership = 'route-context-parameter-read-ownership',
  ComponentLifecycle = 'component-lifecycle',
}

export const enum RouterIssueKind {
  DuplicateRouterConfiguration = 'duplicate-router-configuration',
  InvalidRouteConfig = 'invalid-route-config',
  InvalidRouteConfigProperty = 'invalid-route-config-property',
  UnknownRouteConfigProperty = 'unknown-route-config-property',
  UnknownRedirectRouteConfigProperty = 'unknown-redirect-route-config-property',
  ChildRouteLazyImportMissingPath = 'child-route-lazy-import-missing-path',
  InvalidLazyImport = 'invalid-lazy-import',
  RouteableComponentNotFound = 'routeable-component-not-found',
  InvalidInstruction = 'invalid-instruction',
  RouteExpressionUnexpectedSegment = 'route-expression-unexpected-segment',
  RouteExpressionNotDone = 'route-expression-not-done',
  NoAvailableViewportAgent = 'no-available-viewport-agent',
  InstructionNoFallback = 'instruction-no-fallback',
  InstructionUnknownRedirect = 'instruction-unknown-redirect',
  EagerPathGenerationFailed = 'eager-path-generation-failed',
  RedirectUnexpectedExpressionKind = 'redirect-unexpected-expression-kind',
  SharedBaseRouteContextParameterRead = 'shared-base-route-context-parameter-read',
  NonCallableRouteHook = 'non-callable-route-hook',
}

export type RouterIssueSeverity =
  | 'information'
  | 'warning'
  | 'error';

export type RouterField =
  | 'container'
  | 'options'
  | 'routeContext'
  | 'routeConfigContext'
  | 'source';

export type RouterOptionsField =
  | 'appRoot'
  | 'container'
  | 'registration'
  | 'configurationValue'
  | 'basePath'
  | 'useUrlFragmentHash'
  | 'useHref'
  | 'historyStrategy'
  | 'useNavigationModel'
  | 'activeClass'
  | 'restorePreviousRouteTreeOnError'
  | 'treatQueryAsParameters'
  | 'useEagerLoading'
  | 'source';

export type RouterOptionsValueField = Exclude<
  RouterOptionsField,
  'appRoot' | 'container' | 'registration' | 'configurationValue' | 'source'
>;

/** Exact winning contribution, or explicit framework-default state, for one effective RouterOptions value. */
export class RouterOptionsFieldState {
  constructor(
    readonly field: RouterOptionsValueField,
    readonly stateKind: RouterOptionsFieldStateKind,
    readonly winningContributionProductHandle: ProductHandle | null,
    readonly winningContributionIdentityHandle: IdentityHandle | null,
    readonly sourceAddressHandle: AddressHandle | null,
  ) {}
}

export type RouterServiceTokenField =
  | 'friendlyName'
  | 'defaultRegistration'
  | 'source';

export type RouteConfigField =
  | 'id'
  | 'path'
  | 'title'
  | 'component'
  | 'redirectTo'
  | 'caseSensitive'
  | 'transitionPlan'
  | 'viewport'
  | 'data'
  | 'children'
  | 'fallback'
  | 'nav'
  | 'source';

export type RouteConfigValueField = Exclude<RouteConfigField, 'source'>;

export class RouteConfigFieldState {
  constructor(
    readonly field: RouteConfigValueField,
    readonly stateKind: RouteConfigFieldStateKind,
  ) {}
}

export type RouterIssueField =
  | 'phase'
  | 'issueKind'
  | 'message'
  | 'severity'
  | 'frameworkErrorCode'
  | 'property'
  | 'expected'
  | 'actual'
  | 'component'
  | 'path'
  | 'redirectTo'
  | 'unexpectedExpressionKind'
  | 'routeConfig'
  | 'recognizedRoute'
  | 'relatedInformation'
  | 'source';

export type RouteableComponentField =
  | 'componentKind'
  | 'resolvedResource'
  | 'source';

export type RouteConfigContextField =
  | 'appRoot'
  | 'options'
  | 'parent'
  | 'root'
  | 'config'
  | 'recognizer'
  | 'childRoutes'
  | 'depth'
  | 'friendlyPath'
  | 'childRoutesConfigured'
  | 'source';

export type RouteContextField =
  | 'realizationStage'
  | 'parent'
  | 'root'
  | 'container'
  | 'router'
  | 'options'
  | 'routeConfigContext'
  | 'hostingViewportAgentCandidate'
  | 'source';

export type RouteContextParameterReadField =
  | 'component'
  | 'ownership'
  | 'routeConfigs'
  | 'mergeStrategy'
  | 'includeQueryParams'
  | 'declaredParameters'
  | 'routePathParameters'
  | 'alignment'
  | 'source';

export type RouteNodeField =
  | 'realizationStage'
  | 'routeContext'
  | 'config'
  | 'parent'
  | 'children'
  | 'instruction'
  | 'originalInstruction'
  | 'recognizedRoute'
  | 'params'
  | 'queryParams'
  | 'fragment'
  | 'data'
  | 'viewport'
  | 'viewportAgentCandidate'
  | 'viewportCandidateResolution'
  | 'residue'
  | 'path'
  | 'finalPath'
  | 'component'
  | 'title'
  | 'source';

export type RouteTreeField =
  | 'realizationStage'
  | 'rootNode'
  | 'instructionTree'
  | 'options'
  | 'nodeCount'
  | 'queryParamCount'
  | 'fragment'
  | 'source';

export type ConfigurableRouteField =
  | 'recognizer'
  | 'routeConfigContext'
  | 'routeConfig'
  | 'parentPath'
  | 'path'
  | 'caseSensitive'
  | 'segments'
  | 'parameters'
  | 'source';

export type RouteRecognizerField =
  | 'recognizer'
  | 'routeConfigContext'
  | 'ownership'
  | 'configurableRoute'
  | 'path'
  | 'isResidual'
  | 'parameters'
  | 'primaryEndpoint'
  | 'residualEndpoint'
  | 'previousState'
  | 'nextStates'
  | 'endpoint'
  | 'stateKind'
  | 'segmentName'
  | 'pattern'
  | 'value'
  | 'length'
  | 'isSeparator'
  | 'isDynamic'
  | 'isOptional'
  | 'isConstrained'
  | 'recognizedPath'
  | 'residue'
  | 'parameterCount'
  | 'redirectDepth'
  | 'redirectSourceRouteConfig'
  | 'viewportInstruction'
  | 'viewportInstructionTree'
  | 'issueKind'
  | 'message'
  | 'frameworkRawErrorAuthority'
  | 'existingEndpoint'
  | 'conflictingEndpoint'
  | 'source';

export type ViewportValueField =
  | 'name'
  | 'usedBy'
  | 'default'
  | 'fallback';

export class ViewportFieldState {
  constructor(
    readonly field: ViewportValueField,
    readonly stateKind: ViewportFieldStateKind,
    readonly sourceAddressHandle: AddressHandle | null,
    readonly openReason: string | null = null,
    readonly openReasonKinds: readonly OpenSeamReasonKind[] = [],
    /** Generated instruction whose retained attribute reference supplied this field. */
    readonly sourceInstructionProductHandle: ProductHandle | null = null,
    /** Readable authored HtmlAttribute product that supplied the exact value witness. */
    readonly sourceAttributeProductHandle: ProductHandle | null = null,
    /** Exact authored attribute-value provenance, absent when the lineage is only a carrier. */
    readonly sourceProvenanceHandle: ProvenanceHandle | null = null,
  ) {}
}

export type ViewportField =
  | 'realizationStage'
  | 'presenceCardinality'
  | 'routeContext'
  | 'controller'
  | ViewportValueField
  | 'source';

export type ViewportAgentField =
  | 'realizationStage'
  | 'presenceCardinality'
  | 'viewport'
  | 'routeContext'
  | 'name'
  | 'hostController'
  | 'source';

export type ComponentAgentField =
  | 'realizationStage'
  | 'routeContext'
  | 'routeNode'
  | 'viewportAgentCandidate'
  | 'controller'
  | 'component'
  | 'source';

export type RouterInstructionField =
  | 'instructionKind'
  | 'value'
  | 'routeContext'
  | 'component'
  | 'viewport'
  | 'parameters'
  | 'parameterCount'
  | 'children'
  | 'open'
  | 'close'
  | 'options'
  | 'isAbsolute'
  | 'queryParamCount'
  | 'fragment'
  | 'recognizedRoute'
  | 'source';

/** Runtime ViewportRequest used by RouteContext._resolveViewportAgent before RouteContext creation. */
@auLink('router:ViewportRequest')
export class ViewportRequestModel {
  readonly routerKind = RouterModelKind.ViewportRequest;

  constructor(
    readonly viewportName: string,
    readonly componentName: string,
  ) {}
}

/** Reference to a modeled router product without expanding route trees or instructions. */
export class RouterReference {
  constructor(
    /** Product handle for this router product, when materialized. */
    readonly productHandle: ProductHandle | null,
    /** Identity for this router product, when known. */
    readonly identityHandle: IdentityHandle | null,
    /** Router lane represented by this product. */
    readonly routerKind: RouterModelKind,
    /** Source address for the source shape, configuration call, or runtime owner. */
    readonly sourceAddressHandle: AddressHandle | null,
    /** Trace label while identity is still open. */
    readonly localName: string | null,
  ) {}
}

/** Router registration value that installs router services and default router resources. */
@auLink('router:RouterRegistration')
export class RouterRegistrationModel {
  readonly routerKind = RouterModelKind.Registration;

  constructor(
    readonly productHandle: ProductHandle,
    readonly identityHandle: IdentityHandle,
    readonly sourceAddressHandle: AddressHandle | null,
    readonly fieldProvenance: readonly FieldProvenance<RouterField>[] = [],
  ) {}

  toReference(): RouterReference {
    return new RouterReference(this.productHandle, this.identityHandle, this.routerKind, this.sourceAddressHandle, null);
  }
}

/** Runtime RouterConfiguration registry facade, including customize(...) option pressure. */
@auLink('router:RouterConfiguration')
export class RouterConfigurationModel {
  readonly routerKind = RouterModelKind.Configuration;

  constructor(
    readonly productHandle: ProductHandle,
    readonly identityHandle: IdentityHandle,
    readonly options: RouterOptionsReference | null,
    readonly sourceAddressHandle: AddressHandle | null,
    readonly fieldProvenance: readonly FieldProvenance<RouterField>[] = [],
  ) {}

  toReference(): RouterReference {
    return new RouterReference(this.productHandle, this.identityHandle, this.routerKind, this.sourceAddressHandle, null);
  }
}

/** Reference to router options without expanding every option contribution. */
export class RouterOptionsReference {
  constructor(
    readonly productHandle: ProductHandle | null,
    readonly identityHandle: IdentityHandle | null,
    readonly sourceAddressHandle: AddressHandle | null,
    readonly localName: string | null,
  ) {}
}

/** Reference to a router-owned DI interface symbol without conflating the token with the service implementation. */
export class RouterServiceTokenReference {
  constructor(
    readonly productHandle: ProductHandle | null,
    readonly identityHandle: IdentityHandle | null,
    readonly tokenKind: RouterServiceTokenKind,
    readonly sourceAddressHandle: AddressHandle | null,
    readonly localName: string | null,
  ) {}
}

/** Runtime IRouterOptions interface symbol, used as the DI key for router option registration. */
@auLink('router:IRouterOptions')
export class RouterOptionsInterfaceToken {
  readonly routerKind = RouterModelKind.ServiceToken;
  readonly tokenKind = RouterServiceTokenKind.RouterOptions;

  constructor(
    readonly productHandle: ProductHandle,
    readonly identityHandle: IdentityHandle,
    readonly friendlyName: 'RouterOptions',
    readonly sourceAddressHandle: AddressHandle | null,
    readonly fieldProvenance: readonly FieldProvenance<RouterServiceTokenField>[] = [],
  ) {}

  toReference(): RouterServiceTokenReference {
    return new RouterServiceTokenReference(
      this.productHandle,
      this.identityHandle,
      this.tokenKind,
      this.sourceAddressHandle,
      this.friendlyName,
    );
  }
}

/** Runtime IRouter interface symbol, including its default singleton Router registration pressure. */
@auLink('router:IRouter')
export class RouterInterfaceToken {
  readonly routerKind = RouterModelKind.ServiceToken;
  readonly tokenKind = RouterServiceTokenKind.Router;

  constructor(
    readonly productHandle: ProductHandle,
    readonly identityHandle: IdentityHandle,
    readonly friendlyName: 'IRouter',
    readonly defaultRegistration: RouterReference | null,
    readonly sourceAddressHandle: AddressHandle | null,
    readonly fieldProvenance: readonly FieldProvenance<RouterServiceTokenField>[] = [],
  ) {}

  toReference(): RouterServiceTokenReference {
    return new RouterServiceTokenReference(
      this.productHandle,
      this.identityHandle,
      this.tokenKind,
      this.sourceAddressHandle,
      this.friendlyName,
    );
  }
}

/** Runtime IContextRouter interface symbol for context-local router facade lookup. */
@auLink('router:IContextRouter')
export class ContextRouterInterfaceToken {
  readonly routerKind = RouterModelKind.ServiceToken;
  readonly tokenKind = RouterServiceTokenKind.ContextRouter;

  constructor(
    readonly productHandle: ProductHandle,
    readonly identityHandle: IdentityHandle,
    readonly friendlyName: 'IContextRouter',
    readonly defaultRegistration: RouterReference | null,
    readonly sourceAddressHandle: AddressHandle | null,
    readonly fieldProvenance: readonly FieldProvenance<RouterServiceTokenField>[] = [],
  ) {}

  toReference(): RouterServiceTokenReference {
    return new RouterServiceTokenReference(
      this.productHandle,
      this.identityHandle,
      this.tokenKind,
      this.sourceAddressHandle,
      this.friendlyName,
    );
  }
}

/** Runtime ICurrentRoute interface symbol, including its default singleton CurrentRoute registration pressure. */
@auLink('router:ICurrentRoute')
export class CurrentRouteInterfaceToken {
  readonly routerKind = RouterModelKind.ServiceToken;
  readonly tokenKind = RouterServiceTokenKind.CurrentRoute;

  constructor(
    readonly productHandle: ProductHandle,
    readonly identityHandle: IdentityHandle,
    readonly friendlyName: 'ICurrentRoute',
    readonly defaultRegistration: RouterReference | null,
    readonly sourceAddressHandle: AddressHandle | null,
    readonly fieldProvenance: readonly FieldProvenance<RouterServiceTokenField>[] = [],
  ) {}

  toReference(): RouterServiceTokenReference {
    return new RouterServiceTokenReference(
      this.productHandle,
      this.identityHandle,
      this.tokenKind,
      this.sourceAddressHandle,
      this.friendlyName,
    );
  }
}

/** Runtime IRouteContext interface symbol for route-context lookup. */
@auLink('router:IRouteContext')
export class RouteContextInterfaceToken {
  readonly routerKind = RouterModelKind.ServiceToken;
  readonly tokenKind = RouterServiceTokenKind.RouteContext;

  constructor(
    readonly productHandle: ProductHandle,
    readonly identityHandle: IdentityHandle,
    readonly friendlyName: 'IRouteContext',
    readonly defaultRegistration: RouterReference | null,
    readonly sourceAddressHandle: AddressHandle | null,
    readonly fieldProvenance: readonly FieldProvenance<RouterServiceTokenField>[] = [],
  ) {}

  toReference(): RouterServiceTokenReference {
    return new RouterServiceTokenReference(
      this.productHandle,
      this.identityHandle,
      this.tokenKind,
      this.sourceAddressHandle,
      this.friendlyName,
    );
  }
}

/** Runtime RouterOptions model after option contribution convergence has enough facts. */
@auLink('router:RouterOptions')
export class RouterOptionsModel {
  readonly routerKind = RouterModelKind.Options;

  constructor(
    readonly productHandle: ProductHandle,
    readonly identityHandle: IdentityHandle,
    readonly appRoot: AppRootReference,
    readonly container: ContainerReference,
    readonly registrationProductHandle: ProductHandle,
    readonly registrationIdentityHandle: IdentityHandle,
    readonly registrationSourceAddressHandle: AddressHandle | null,
    /** Runtime configuration/registry value spent by this registration, when materialized. */
    readonly configurationValueProductHandle: ProductHandle | null,
    readonly configurationValueIdentityHandle: IdentityHandle | null,
    readonly configurationValueSourceAddressHandle: AddressHandle | null,
    readonly basePath: string | null,
    readonly useUrlFragmentHash: boolean | null,
    readonly useHref: boolean | null,
    readonly historyStrategy: string | null,
    readonly useNavigationModel: boolean | null,
    readonly activeClass: string | null,
    readonly restorePreviousRouteTreeOnError: boolean | null,
    readonly treatQueryAsParameters: boolean | null,
    readonly useEagerLoading: boolean | null,
    /** Complete configured/defaulted state with exact winning contribution identity for every option field. */
    readonly fieldStates: readonly RouterOptionsFieldState[],
    /** Legacy contribution representative for row navigation; never used as field-level causal authority. */
    readonly sourceAddressHandle: AddressHandle | null,
    readonly fieldProvenance: readonly FieldProvenance<RouterOptionsField>[] = [],
    readonly installedRouterVersion: string | null = null,
    /** Whether defaults and configured values are sufficient for a static browser-address prediction. */
    readonly linkOptionsClosed = false,
    /** Selected at the registration's actual importer, independent of any cursor proposal. */
    readonly activeProfile: SemanticFrameworkTarget | null = null,
    /** A selected package alone does not prove that the app can consume its services. */
    readonly registrationProblem: string | null = null,
    readonly deployment: RouterDeployment = { basis: 'assumed', pathname: '/' },
  ) {}

  toReference(): RouterOptionsReference {
    return new RouterOptionsReference(this.productHandle, this.identityHandle, this.sourceAddressHandle, null);
  }
}

/** Runtime IRouter/Router service model as seen through DI world construction. */
@auLink('router:Router')
export class RouterModel {
  readonly routerKind = RouterModelKind.Router;

  constructor(
    readonly productHandle: ProductHandle,
    readonly identityHandle: IdentityHandle,
    readonly container: ContainerReference,
    readonly options: RouterOptionsReference | null,
    readonly routeContext: RouterReference | null,
    readonly sourceAddressHandle: AddressHandle | null,
    readonly fieldProvenance: readonly FieldProvenance<RouterField>[] = [],
  ) {}

  toReference(): RouterReference {
    return new RouterReference(this.productHandle, this.identityHandle, this.routerKind, this.sourceAddressHandle, null);
  }
}

/** Context-local router facade registered for a RouteContext. */
@auLink('router:ContextRouter')
export class ContextRouterModel {
  readonly routerKind = RouterModelKind.ContextRouter;

  constructor(
    readonly productHandle: ProductHandle,
    readonly identityHandle: IdentityHandle,
    readonly router: RouterReference,
    readonly routeContext: RouterReference,
    readonly sourceAddressHandle: AddressHandle | null,
    readonly fieldProvenance: readonly FieldProvenance<RouterField>[] = [],
  ) {}

  toReference(): RouterReference {
    return new RouterReference(this.productHandle, this.identityHandle, this.routerKind, this.sourceAddressHandle, null);
  }
}

/** CurrentRoute service model exposed by router state. */
@auLink('router:CurrentRoute')
export class CurrentRouteModel {
  readonly routerKind = RouterModelKind.CurrentRoute;

  constructor(
    readonly productHandle: ProductHandle,
    readonly identityHandle: IdentityHandle,
    readonly router: RouterReference | null,
    readonly routeContext: RouterReference | null,
    readonly sourceAddressHandle: AddressHandle | null,
    readonly fieldProvenance: readonly FieldProvenance<RouterField>[] = [],
  ) {}

  toReference(): RouterReference {
    return new RouterReference(this.productHandle, this.identityHandle, this.routerKind, this.sourceAddressHandle, null);
  }
}

/** Potential RouteContext topology before navigation selects and activates a live context. */
@auLink('router:RouteContext')
export class RouteContextModel {
  readonly routerKind = RouterModelKind.RouteContext;

  constructor(
    readonly productHandle: ProductHandle,
    readonly identityHandle: IdentityHandle,
    readonly realizationStage: RouterRealizationStageKind,
    readonly parent: RouterReference | null,
    readonly root: RouterReference,
    readonly container: ContainerReference | null,
    readonly router: RouterReference | null,
    readonly options: RouterOptionsReference | null,
    readonly routeConfigContext: RouterReference | null,
    readonly hostingViewportAgentCandidate: RouterReference | null,
    readonly localName: string | null,
    readonly sourceAddressHandle: AddressHandle | null,
    readonly fieldProvenance: readonly FieldProvenance<RouteContextField>[] = [],
  ) {}

  toReference(): RouterReference {
    return new RouterReference(this.productHandle, this.identityHandle, this.routerKind, this.sourceAddressHandle, this.localName);
  }
}

export type RouteContextParameterMergeStrategy =
  | 'child-first'
  | 'parent-first'
  | 'append'
  | 'by-route'
  | 'unknown';

export type RouteContextParameterReadAlignment =
  | 'aligned'
  | 'query-or-open-parameters'
  | 'open-declared-shape'
  | 'missing-route-path-parameters'
  | 'unknown-declared-parameters'
  | 'unmatched-component';

export const enum RouteContextParameterReadOwnershipKind {
  Direct = 'direct',
  Inherited = 'inherited',
  Unmatched = 'unmatched',
}

/** Source-backed RouteContext.getRouteParameters(...) read correlated with route-recognizer path parameters. */
@auLink('router:RouteContext.getRouteParameters')
export class RouteContextParameterReadModel {
  readonly routerKind = RouterModelKind.RouteContextParameterRead;

  constructor(
    readonly productHandle: ProductHandle,
    readonly identityHandle: IdentityHandle,
    readonly componentClassName: string | null,
    readonly ownershipKind: RouteContextParameterReadOwnershipKind,
    readonly knownOwnerCount: number,
    readonly component: RouteableComponentReference | null,
    readonly routeConfigs: readonly RouteConfigReference[],
    readonly mergeStrategy: RouteContextParameterMergeStrategy,
    readonly includeQueryParams: boolean | null,
    readonly declaredParameterNames: readonly string[],
    readonly declaredOptionalParameterNames: readonly string[],
    readonly declaredOpenKeySpace: boolean,
    readonly routePathParameterNames: readonly string[],
    readonly missingRoutePathParameterNames: readonly string[],
    readonly declaredNonPathParameterNames: readonly string[],
    readonly alignment: RouteContextParameterReadAlignment,
    readonly sourceAddressHandle: AddressHandle | null,
    readonly fieldProvenance: readonly FieldProvenance<RouteContextParameterReadField>[] = [],
    /** Authored member containing this read. Never use a spelling to identify a routed owner. */
    readonly label?: string,
    /** Absence distinguishes the router's default includeQueryParams from an unresolved option. */
    readonly runtimeOptionsProblem?: string,
    /** Exact Program site for receiver checks even when the caller selected an incoming link instead. */
    readonly call?: { readonly filePath: string; readonly start: number; readonly end: number },
    readonly method?: { readonly filePath: string; readonly start: number; readonly end: number },
  ) {}

  toReference(): RouterReference {
    return new RouterReference(
      this.productHandle,
      this.identityHandle,
      this.routerKind,
      this.sourceAddressHandle,
      this.componentClassName,
    );
  }
}

/** Runtime RouteConfigContext model that stores configured route records. */
@auLink('router:RouteConfigContext')
export class RouteConfigContextModel {
  readonly routerKind = RouterModelKind.RouteConfigContext;

  constructor(
    readonly productHandle: ProductHandle,
    readonly identityHandle: IdentityHandle,
    readonly appRoot: AppRootReference | null,
    readonly options: RouterOptionsReference | null,
    readonly parent: RouterReference | null,
    readonly root: RouterReference,
    readonly config: RouteConfigReference,
    readonly recognizer: RouteRecognizerReference,
    readonly childRoutes: readonly RouteConfigReference[],
    readonly depth: number,
    readonly friendlyPath: string,
    readonly childRoutesConfigured: boolean | null,
    readonly sourceAddressHandle: AddressHandle | null,
    readonly fieldProvenance: readonly FieldProvenance<RouteConfigContextField>[] = [],
  ) {}

  toReference(): RouterReference {
    return new RouterReference(this.productHandle, this.identityHandle, this.routerKind, this.sourceAddressHandle, this.friendlyPath);
  }
}

/** Reference to a route-recognizer product without expanding state graphs or endpoints. */
export class RouteRecognizerReference {
  constructor(
    readonly productHandle: ProductHandle | null,
    readonly identityHandle: IdentityHandle | null,
    readonly recognizerKind: RouteRecognizerModelKind,
    readonly sourceAddressHandle: AddressHandle | null,
    readonly localName: string | null,
  ) {}
}

/** Runtime RouteRecognizer model owned by or inherited into a RouteConfigContext. */
@auLink('route-recognizer:RouteRecognizer')
export class RouteRecognizerModel {
  readonly recognizerKind = RouteRecognizerModelKind.RouteRecognizer;

  constructor(
    readonly productHandle: ProductHandle,
    readonly identityHandle: IdentityHandle,
    readonly routeConfigContext: RouterReference,
    readonly ownership: RouteRecognizerOwnershipKind,
    readonly sourceAddressHandle: AddressHandle | null,
    readonly fieldProvenance: readonly FieldProvenance<RouteRecognizerField>[] = [],
  ) {}

  toReference(): RouteRecognizerReference {
    return new RouteRecognizerReference(
      this.productHandle,
      this.identityHandle,
      this.recognizerKind,
      this.sourceAddressHandle,
      null,
    );
  }
}

/** Reference to a modeled route config without expanding child config trees. */
export class RouteConfigReference {
  constructor(
    readonly productHandle: ProductHandle | null,
    readonly identityHandle: IdentityHandle | null,
    readonly routeKind: RouteConfigKind,
    readonly sourceAddressHandle: AddressHandle | null,
    readonly localName: string | null,
  ) {}
}

/** Reference to one source-backed route-config contribution without expanding nested authored routes. */
export class RouteConfigContributionReference {
  constructor(
    readonly productHandle: ProductHandle,
    readonly identityHandle: IdentityHandle,
    readonly routeKind: RouteConfigKind,
    readonly sourceAddressHandle: AddressHandle | null,
    readonly localName: string | null,
  ) {}
}

/** Source-level routeable component reference before route-context resolution turns it into a component agent. */
export class RouteableComponentReference {
  constructor(
    readonly productHandle: ProductHandle | null,
    readonly identityHandle: IdentityHandle | null,
    readonly componentKind: RouteableComponentKind,
    readonly sourceAddressHandle: AddressHandle | null,
    readonly localName: string | null,
    readonly resolvedName: string | null,
    readonly resolvedProductHandle: ProductHandle | null = null,
    readonly resolvedIdentityHandle: IdentityHandle | null = null,
  ) {}
}

/** Converged router RouteableComponent source input before RouteConfigContext resolves it into a component definition. */
@auLink('router:RouteableComponent')
export class RouteableComponentModel {
  readonly routerKind = RouterModelKind.RouteableComponent;

  constructor(
    readonly productHandle: ProductHandle,
    readonly identityHandle: IdentityHandle,
    readonly componentKind: RouteableComponentKind,
    readonly resolvedProductHandle: ProductHandle | null,
    readonly resolvedIdentityHandle: IdentityHandle | null,
    readonly sourceAddressHandle: AddressHandle | null,
    readonly localName: string | null,
    readonly resolvedName: string | null,
    readonly fieldProvenance: readonly FieldProvenance<RouteableComponentField>[] = [],
  ) {}

  toReference(): RouteableComponentReference {
    return new RouteableComponentReference(
      this.productHandle,
      this.identityHandle,
      this.componentKind,
      this.sourceAddressHandle,
      this.localName,
      this.resolvedName,
      this.resolvedProductHandle,
      this.resolvedIdentityHandle,
    );
  }
}

/** Name Aurelia spends after routeable resolution; null until a custom-element definition is proven. */
export function resolvedRouteableComponentName(
  component: RouteableComponentReference | null,
): string | null {
  return component?.resolvedName ?? null;
}

/** Parsed route-recognizer parameter fact produced from one authored path segment. */
@auLink('route-recognizer:Parameter')
export class ParameterModel {
  constructor(
    readonly name: string,
    readonly isOptional: boolean,
    readonly isStar: boolean,
    readonly pattern: string | null,
  ) {}
}

/** Decoded parameter value produced by route recognition and consumed by RouteNode creation. */
export class RouteParameterValueModel {
  constructor(
    readonly name: string,
    readonly value: string | null,
    readonly isFulfilled: boolean,
    readonly isResidue: boolean,
  ) {}
}

/** Decoded static query parameter produced by ViewportInstructionTree creation and carried by RouteTree state. */
export class RouteQueryParameterValueModel {
  constructor(
    readonly name: string,
    readonly value: string,
  ) {}
}

/** Parsed static path segment before StaticSegment.appendTo(...) materializes state transitions. */
@auLink('route-recognizer:StaticSegment')
export class StaticSegmentModel {
  readonly segmentKind = RouteRecognizerSegmentKind.Static;
  readonly name = null;
  readonly optional = null;
  readonly pattern = null;

  constructor(
    readonly raw: string,
    readonly value: string,
    readonly caseSensitive: boolean,
  ) {}
}

/** Parsed dynamic parameter segment before DynamicSegment.appendTo(...) materializes a state transition. */
@auLink('route-recognizer:DynamicSegment')
export class DynamicSegmentModel {
  readonly segmentKind = RouteRecognizerSegmentKind.Dynamic;
  readonly value = null;
  readonly caseSensitive = null;

  constructor(
    readonly raw: string,
    readonly name: string,
    readonly optional: boolean,
    readonly pattern: string | null,
  ) {}
}

/** Parsed star or residual segment before StarSegment.appendTo(...) materializes a state transition. */
@auLink('route-recognizer:StarSegment')
export class StarSegmentModel {
  readonly value = null;
  readonly optional = false;
  readonly pattern = null;
  readonly caseSensitive = null;

  constructor(
    readonly segmentKind: RouteRecognizerSegmentKind.Star | RouteRecognizerSegmentKind.Residue,
    readonly raw: string,
    readonly name: string,
  ) {}
}

export type RouteRecognizerSegmentModel =
  | StaticSegmentModel
  | DynamicSegmentModel
  | StarSegmentModel;

/** Source-backed ConfigurableRoute path before RouteRecognizer.$add(...) builds endpoint/state products. */
@auLink('route-recognizer:ConfigurableRoute')
export class ConfigurableRouteModel {
  readonly recognizerKind = RouteRecognizerModelKind.ConfigurableRoute;

  constructor(
    readonly productHandle: ProductHandle,
    readonly identityHandle: IdentityHandle,
    readonly recognizer: RouteRecognizerReference,
    readonly routeConfigContext: RouterReference,
    readonly routeConfig: RouteConfigReference,
    readonly parentPath: string | null,
    readonly path: string,
    readonly caseSensitive: boolean,
    readonly segments: readonly RouteRecognizerSegmentModel[],
    readonly parameters: readonly ParameterModel[],
    readonly sourceAddressHandle: AddressHandle | null,
    readonly fieldProvenance: readonly FieldProvenance<ConfigurableRouteField>[] = [],
  ) {}

  toReference(): RouteRecognizerReference {
    return new RouteRecognizerReference(
      this.productHandle,
      this.identityHandle,
      this.recognizerKind,
      this.sourceAddressHandle,
      this.path,
    );
  }
}

/** Route-recognizer Endpoint model created from one configurable route. */
@auLink('route-recognizer:Endpoint')
export class EndpointModel {
  readonly recognizerKind = RouteRecognizerModelKind.Endpoint;

  constructor(
    readonly productHandle: ProductHandle,
    readonly identityHandle: IdentityHandle,
    readonly recognizer: RouteRecognizerReference,
    readonly configurableRoute: RouteRecognizerReference,
    readonly path: string,
    readonly isResidual: boolean,
    readonly parameters: readonly ParameterModel[],
    readonly primaryEndpoint: RouteRecognizerReference | null,
    readonly residualEndpoint: RouteRecognizerReference | null,
    readonly sourceAddressHandle: AddressHandle | null,
    readonly fieldProvenance: readonly FieldProvenance<RouteRecognizerField>[] = [],
  ) {}

  toReference(): RouteRecognizerReference {
    return new RouteRecognizerReference(
      this.productHandle,
      this.identityHandle,
      this.recognizerKind,
      this.sourceAddressHandle,
      this.path,
    );
  }
}

/** Route-recognizer State node created while RouteRecognizer.$add(...) appends path segments. */
@auLink('route-recognizer:State')
export class StateModel {
  readonly recognizerKind = RouteRecognizerModelKind.State;

  constructor(
    readonly productHandle: ProductHandle,
    readonly identityHandle: IdentityHandle,
    readonly recognizer: RouteRecognizerReference,
    readonly previousState: RouteRecognizerReference | null,
    readonly nextStates: readonly RouteRecognizerReference[],
    readonly endpoint: RouteRecognizerReference | null,
    readonly stateKind: RouteRecognizerStateKind,
    readonly segmentName: string | null,
    readonly pattern: string | null,
    readonly value: string,
    readonly length: number,
    readonly isSeparator: boolean,
    readonly isDynamic: boolean,
    readonly isOptional: boolean,
    readonly isConstrained: boolean,
    readonly sourceAddressHandle: AddressHandle | null,
    readonly fieldProvenance: readonly FieldProvenance<RouteRecognizerField>[] = [],
  ) {}

  toReference(): RouteRecognizerReference {
    return new RouteRecognizerReference(
      this.productHandle,
      this.identityHandle,
      this.recognizerKind,
      this.sourceAddressHandle,
      `${this.stateKind}:${this.value}:${this.length}`,
    );
  }
}

/** Route-recognizer RecognizedRoute produced from a concrete navigation path. */
@auLink('route-recognizer:RecognizedRoute')
export class RecognizedRouteModel {
  readonly recognizerKind = RouteRecognizerModelKind.RecognizedRoute;

  constructor(
    readonly productHandle: ProductHandle,
    readonly identityHandle: IdentityHandle,
    readonly recognizer: RouteRecognizerReference,
    readonly endpoint: RouteRecognizerReference,
    readonly viewportInstruction: RouterReference,
    readonly viewportInstructionTree: RouterReference,
    readonly routeContext: RouterReference | null,
    readonly path: string,
    readonly residue: string | null,
    readonly parameterCount: number,
    readonly parameters: readonly RouteParameterValueModel[],
    readonly redirectDepth: number,
    readonly redirectSourceRouteConfig: RouteConfigReference | null,
    readonly sourceAddressHandle: AddressHandle | null,
    readonly fieldProvenance: readonly FieldProvenance<RouteRecognizerField>[] = [],
    readonly targetKind: RouterNavigationTargetKind = RouterNavigationTargetKind.RoutePath,
  ) {}

  toReference(): RouteRecognizerReference {
    return new RouteRecognizerReference(
      this.productHandle,
      this.identityHandle,
      this.recognizerKind,
      this.sourceAddressHandle,
      this.path,
    );
  }
}

/** Static route-recognizer condition where the framework would throw while registering or walking routes. */
export class RouteRecognizerIssueModel {
  readonly recognizerKind = RouteRecognizerModelKind.Issue;

  constructor(
    readonly productHandle: ProductHandle,
    readonly identityHandle: IdentityHandle,
    readonly recognizer: RouteRecognizerReference,
    readonly issueKind: RouteRecognizerIssueKind,
    readonly frameworkRawErrorAuthority: RouteRecognizerRawErrorAuthority | null,
    readonly message: string,
    readonly path: string | null,
    readonly existingEndpoint: RouteRecognizerReference | null,
    readonly conflictingEndpoint: RouteRecognizerReference | null,
    readonly state: RouteRecognizerReference | null,
    readonly sourceAddressHandle: AddressHandle | null,
    readonly fieldProvenance: readonly FieldProvenance<RouteRecognizerField>[] = [],
  ) {}

  toReference(): RouteRecognizerReference {
    return new RouteRecognizerReference(
      this.productHandle,
      this.identityHandle,
      this.recognizerKind,
      this.sourceAddressHandle,
      this.path,
    );
  }
}

/** Static router condition where RouteTree, RouteContext, or router resource semantics would throw. */
export class RouterIssueModel {
  readonly routerKind = RouterModelKind.Issue;

  constructor(
    readonly productHandle: ProductHandle,
    readonly identityHandle: IdentityHandle,
    readonly phase: RouterIssuePhase,
    readonly issueKind: RouterIssueKind,
    readonly message: string,
    readonly severity: RouterIssueSeverity,
    readonly frameworkErrorCode: RouterFrameworkErrorCode | null,
    readonly routeConfig: RouteConfigReference | null,
    readonly recognizedRoute: RouteRecognizerReference | null,
    readonly property: string | null,
    readonly expected: string | null,
    readonly actual: string | null,
    readonly component: string | null,
    readonly path: string | null,
    readonly redirectTo: string | null,
    readonly unexpectedExpressionKind: string | null,
    readonly sourceAddressHandle: AddressHandle | null,
    readonly relatedInformation: readonly RouterIssueRelatedInformation[],
    readonly fieldProvenance: readonly FieldProvenance<RouterIssueField>[] = [],
  ) {}

  toReference(): RouterReference {
    return new RouterReference(
      this.productHandle,
      this.identityHandle,
      this.routerKind,
      this.sourceAddressHandle,
      this.path,
    );
  }
}

export class RouterIssueRelatedInformation {
  constructor(
    readonly message: string,
    readonly sourceAddressHandle: AddressHandle | null,
  ) {}
}

/** Potential au-viewport semantics discovered from static template/controller hydration. */
@auLink('router:ViewportCustomElement', { facet: 'router-runtime-model' })
export class ViewportCustomElementModel {
  readonly routerKind = RouterModelKind.Viewport;

  constructor(
    readonly productHandle: ProductHandle,
    readonly identityHandle: IdentityHandle,
    readonly realizationStage: RouterRealizationStageKind,
    readonly presenceCardinality: BuiltInTemplateControllerChildViewCardinality,
    readonly routeContext: RouterReference | null,
    readonly controllerProductHandle: ProductHandle | null,
    readonly name: string | null,
    readonly usedBy: readonly string[] | null,
    readonly defaultComponent: string | null,
    readonly fallback: string | null,
    readonly fieldStates: readonly ViewportFieldState[],
    readonly sourceAddressHandle: AddressHandle | null,
    readonly fieldProvenance: readonly FieldProvenance<ViewportField>[] = [],
  ) {}

  toReference(): RouterReference {
    return new RouterReference(this.productHandle, this.identityHandle, this.routerKind, this.sourceAddressHandle, this.name);
  }
}

/** Potential ViewportAgent candidate corresponding to an au-viewport registration site. */
@auLink('router:ViewportAgent')
export class ViewportAgentModel {
  readonly routerKind = RouterModelKind.ViewportAgent;

  constructor(
    readonly productHandle: ProductHandle,
    readonly identityHandle: IdentityHandle,
    readonly realizationStage: RouterRealizationStageKind,
    readonly presenceCardinality: BuiltInTemplateControllerChildViewCardinality,
    readonly viewport: RouterReference,
    readonly routeContext: RouterReference | null,
    readonly localName: string | null,
    readonly hostControllerProductHandle: ProductHandle | null,
    readonly sourceAddressHandle: AddressHandle | null,
    readonly fieldProvenance: readonly FieldProvenance<ViewportAgentField>[] = [],
  ) {}

  toReference(): RouterReference {
    return new RouterReference(this.productHandle, this.identityHandle, this.routerKind, this.sourceAddressHandle, this.localName);
  }
}

/** Planned ComponentAgent handoff before guards, scheduling, or component activation run. */
@auLink('router:ComponentAgent')
export class ComponentAgentModel {
  readonly routerKind = RouterModelKind.ComponentAgent;

  constructor(
    readonly productHandle: ProductHandle,
    readonly identityHandle: IdentityHandle,
    readonly realizationStage: RouterRealizationStageKind,
    readonly routeContext: RouterReference,
    readonly routeNode: RouterReference,
    readonly viewportAgentCandidate: RouterReference | null,
    readonly controllerProductHandle: ProductHandle | null,
    readonly component: RouteableComponentReference | null,
    readonly sourceAddressHandle: AddressHandle | null,
    readonly fieldProvenance: readonly FieldProvenance<ComponentAgentField>[] = [],
  ) {}

  toReference(): RouterReference {
    return new RouterReference(this.productHandle, this.identityHandle, this.routerKind, this.sourceAddressHandle, this.routeContext.localName);
  }
}

/** One authored or statically observed input to RouteConfig convergence. */
export class RouteConfigContributionModel {
  readonly routerKind = RouterModelKind.RouteConfigContribution;

  constructor(
    readonly productHandle: ProductHandle,
    readonly identityHandle: IdentityHandle,
    readonly routeKind: RouteConfigKind,
    readonly originKind: RouteConfigOriginKind,
    readonly valueKind: RouteConfigValueKind,
    readonly executionKind: RouteConfigExecutionKind,
    readonly moduleKey: string,
    readonly sourceOrder: number,
    readonly executionOrder: number | null,
    readonly id: string | null,
    readonly paths: readonly string[],
    readonly title: string | null,
    readonly component: RouteableComponentReference | null,
    readonly redirectTo: string | null,
    readonly caseSensitive: boolean | null,
    readonly transitionPlan: string | null,
    readonly viewport: string | null,
    readonly hasData: boolean | null,
    readonly childRoutes: readonly RouteConfigContributionReference[],
    readonly fallback: RouteableComponentReference | null,
    readonly nav: boolean | null,
    readonly fieldStates: readonly RouteConfigFieldState[],
    readonly sourceAddressHandle: AddressHandle | null,
    /** Exact authored id field. Derived ids belong to the effective RouteConfig. */
    readonly idSourceAddressHandle: AddressHandle | null,
    readonly pathSourceAddressHandles: readonly (AddressHandle | null)[],
    readonly redirectToSourceAddressHandle: AddressHandle | null,
    readonly fieldProvenance: readonly FieldProvenance<RouteConfigField>[] = [],
  ) {}

  toReference(): RouteConfigContributionReference {
    return new RouteConfigContributionReference(
      this.productHandle,
      this.identityHandle,
      this.routeKind,
      this.sourceAddressHandle,
      this.id,
    );
  }

  toRouteConfigReference(): RouteConfigReference {
    return new RouteConfigReference(
      this.productHandle,
      this.identityHandle,
      this.routeKind,
      this.sourceAddressHandle,
      this.id,
    );
  }
}

/** Effective framework-shaped RouteConfig definition or per-use child application. */
@auLink('router:RouteConfig')
export class RouteConfigModel {
  readonly routerKind = RouterModelKind.RouteConfig;

  constructor(
    readonly productHandle: ProductHandle,
    readonly identityHandle: IdentityHandle,
    readonly stage: RouteConfigStageKind,
    readonly closure: RouterClosureKind,
    readonly routeKind: RouteConfigKind,
    readonly id: string | null,
    readonly paths: readonly string[],
    readonly title: string | null,
    readonly component: RouteableComponentReference | null,
    readonly redirectTo: string | null,
    readonly caseSensitive: boolean | null,
    readonly transitionPlan: string | null,
    readonly viewport: string | null,
    readonly hasData: boolean | null,
    readonly childRoutes: readonly RouteConfigReference[],
    readonly fallback: RouteableComponentReference | null,
    readonly nav: boolean | null,
    readonly fieldStates: readonly RouteConfigFieldState[],
    readonly openFields: readonly RouteConfigValueField[],
    readonly sourceContribution: RouteConfigContributionReference | null,
    readonly sourceAddressHandle: AddressHandle | null,
    /** Exact source of the effective id, including convention and path-derived ids. */
    readonly idSourceAddressHandle: AddressHandle | null,
    readonly pathSourceAddressHandles: readonly (AddressHandle | null)[],
    readonly redirectToSourceAddressHandle: AddressHandle | null,
    readonly fieldProvenance: readonly FieldProvenance<RouteConfigField>[] = [],
    readonly idOrigin: 'mount-id' | 'component-id' | 'component-path' | 'mount-path' | 'convention' | 'open' = 'open',
  ) {}

  toReference(): RouteConfigReference {
    return new RouteConfigReference(
      this.productHandle,
      this.identityHandle,
      this.routeKind,
      this.sourceAddressHandle,
      this.id,
    );
  }
}

export interface RouteNodeModelFields {
  readonly productHandle: ProductHandle;
  readonly identityHandle: IdentityHandle;
  readonly realizationStage: RouterRealizationStageKind;
  readonly routeContext: RouterReference;
  readonly config: RouteConfigReference | null;
  readonly parent: RouterReference | null;
  readonly children: readonly RouterReference[];
  readonly instruction: RouterReference | null;
  readonly originalInstruction: RouterReference | null;
  readonly recognizedRoute: RouteRecognizerReference | null;
  readonly parameterCount: number;
  readonly params: readonly RouteParameterValueModel[];
  readonly queryParamCount: number;
  readonly queryParams: readonly RouteQueryParameterValueModel[];
  readonly fragment: string | null;
  readonly hasData: boolean | null;
  readonly viewport: string | null;
  readonly viewportAgentCandidate: RouterReference | null;
  readonly viewportCandidateResolution: ViewportAgentCandidateResolutionKind | null;
  readonly residueInstructionCount: number;
  readonly path: string;
  readonly finalPath: string;
  readonly component: RouteableComponentReference | null;
  readonly title: string | null;
  readonly sourceAddressHandle: AddressHandle | null;
  readonly fieldProvenance?: readonly FieldProvenance<RouteNodeField>[];
}

/** Potential synthetic root or planned pre-activation RouteNode. */
@auLink('router:RouteNode')
export class RouteNodeModel {
  readonly routerKind = RouterModelKind.RouteNode;
  readonly productHandle: ProductHandle;
  readonly identityHandle: IdentityHandle;
  readonly realizationStage: RouterRealizationStageKind;
  readonly routeContext: RouterReference;
  readonly config: RouteConfigReference | null;
  readonly parent: RouterReference | null;
  readonly children: readonly RouterReference[];
  readonly instruction: RouterReference | null;
  readonly originalInstruction: RouterReference | null;
  readonly recognizedRoute: RouteRecognizerReference | null;
  readonly parameterCount: number;
  readonly params: readonly RouteParameterValueModel[];
  readonly queryParamCount: number;
  readonly queryParams: readonly RouteQueryParameterValueModel[];
  readonly fragment: string | null;
  readonly hasData: boolean | null;
  readonly viewport: string | null;
  readonly viewportAgentCandidate: RouterReference | null;
  readonly viewportCandidateResolution: ViewportAgentCandidateResolutionKind | null;
  readonly residueInstructionCount: number;
  readonly path: string;
  readonly finalPath: string;
  readonly component: RouteableComponentReference | null;
  readonly title: string | null;
  readonly sourceAddressHandle: AddressHandle | null;
  readonly fieldProvenance: readonly FieldProvenance<RouteNodeField>[];

  constructor(fields: RouteNodeModelFields) {
    this.productHandle = fields.productHandle;
    this.identityHandle = fields.identityHandle;
    this.realizationStage = fields.realizationStage;
    this.routeContext = fields.routeContext;
    this.config = fields.config;
    this.parent = fields.parent;
    this.children = fields.children;
    this.instruction = fields.instruction;
    this.originalInstruction = fields.originalInstruction;
    this.recognizedRoute = fields.recognizedRoute;
    this.parameterCount = fields.parameterCount;
    this.params = fields.params;
    this.queryParamCount = fields.queryParamCount;
    this.queryParams = fields.queryParams;
    this.fragment = fields.fragment;
    this.hasData = fields.hasData;
    this.viewport = fields.viewport;
    this.viewportAgentCandidate = fields.viewportAgentCandidate;
    this.viewportCandidateResolution = fields.viewportCandidateResolution;
    this.residueInstructionCount = fields.residueInstructionCount;
    this.path = fields.path;
    this.finalPath = fields.finalPath;
    this.component = fields.component;
    this.title = fields.title;
    this.sourceAddressHandle = fields.sourceAddressHandle;
    this.fieldProvenance = fields.fieldProvenance ?? [];
  }

  toReference(): RouterReference {
    return new RouterReference(this.productHandle, this.identityHandle, this.routerKind, this.sourceAddressHandle, this.routeContext.localName);
  }
}

/** Potential synthetic root or planned pre-activation RouteTree. */
@auLink('router:RouteTree')
export class RouteTreeModel {
  readonly routerKind = RouterModelKind.RouteTree;

  constructor(
    readonly productHandle: ProductHandle,
    readonly identityHandle: IdentityHandle,
    readonly realizationStage: RouterRealizationStageKind,
    readonly rootNode: RouterReference | null,
    readonly instructionTree: RouterReference | null,
    readonly options: RouterOptionsReference | null,
    readonly nodeCount: number,
    readonly queryParamCount: number,
    readonly queryParams: readonly RouteQueryParameterValueModel[],
    readonly fragment: string | null,
    readonly sourceAddressHandle: AddressHandle | null,
    readonly fieldProvenance: readonly FieldProvenance<RouteTreeField>[] = [],
  ) {}

  toReference(): RouterReference {
    return new RouterReference(this.productHandle, this.identityHandle, this.routerKind, this.sourceAddressHandle, null);
  }
}

/** Runtime ViewportInstruction model before route-tree realization. */
@auLink('router:ViewportInstruction')
export class ViewportInstructionModel {
  readonly routerKind = RouterModelKind.ViewportInstruction;

  constructor(
    readonly productHandle: ProductHandle,
    readonly identityHandle: IdentityHandle,
    readonly closure: RouterClosureKind,
    readonly component: RouterReference | null,
    readonly viewport: string | null,
    readonly parametersProductHandle: ProductHandle | null,
    readonly parameterCount: number,
    readonly children: readonly RouterReference[],
    readonly open: number,
    readonly close: number,
    readonly recognizedRoute: RouteRecognizerReference | null,
    readonly sourceAddressHandle: AddressHandle | null,
    readonly fieldProvenance: readonly FieldProvenance<RouterInstructionField>[] = [],
  ) {}

  toReference(): RouterReference {
    return new RouterReference(this.productHandle, this.identityHandle, this.routerKind, this.sourceAddressHandle, null);
  }
}

/** The authored slot survives lowering, even when both load forms set the same route property. */
export type RouterLinkSlot = 'primary' | 'route' | 'href';

/** Runtime ViewportInstructionTree model. */
@auLink('router:ViewportInstructionTree')
export class ViewportInstructionTreeModel {
  readonly routerKind = RouterModelKind.ViewportInstructionTree;

  constructor(
    readonly productHandle: ProductHandle,
    readonly identityHandle: IdentityHandle,
    readonly closure: RouterClosureKind,
    readonly routeContext: RouterReference | null,
    readonly instructions: readonly RouterReference[],
    readonly options: RouterOptionsReference | null,
    readonly isAbsolute: boolean,
    readonly queryParamCount: number,
    readonly queryParams: readonly RouteQueryParameterValueModel[],
    readonly fragment: string | null,
    readonly sourceAddressHandle: AddressHandle | null,
    readonly fieldProvenance: readonly FieldProvenance<RouterInstructionField>[] = [],
    /** The parsed route is a parameter-shape sample; only positive recognition is evidence. */
    readonly parameterShapeOnly = false,
    readonly attributeProductHandle: ProductHandle | null = null,
    readonly authoredSlot: RouterLinkSlot | null = null,
    /** Do not interpret an already generated endpoint as a second authored string. */
    readonly generated: {
      readonly endpoint: EndpointModel;
      readonly path: string;
      readonly consumed: ReadonlyMap<string, string>;
    } | null = null,
  ) {}

  toReference(): RouterReference {
    return new RouterReference(this.productHandle, this.identityHandle, this.routerKind, this.sourceAddressHandle, null);
  }
}

/** Runtime TypedNavigationInstruction model. */
@auLink('router:TypedNavigationInstruction')
export class TypedNavigationInstructionModel {
  readonly routerKind = RouterModelKind.NavigationInstruction;

  constructor(
    readonly productHandle: ProductHandle,
    readonly identityHandle: IdentityHandle,
    readonly closure: RouterClosureKind,
    readonly instructionKind: NavigationInstructionKind,
    readonly value: string | null,
    readonly component: RouterReference | null,
    readonly sourceAddressHandle: AddressHandle | null,
    readonly fieldProvenance: readonly FieldProvenance<RouterInstructionField>[] = [],
  ) {}

  toReference(): RouterReference {
    return new RouterReference(this.productHandle, this.identityHandle, this.routerKind, this.sourceAddressHandle, null);
  }
}
