import { auLink } from '../kernel/au-link.js';
import { runtimeClassNames } from '../strings.js';
import type {
  AddressHandle,
  IdentityHandle,
  ProductHandle,
  ProvenanceHandle,
} from '../kernel/handles.js';
import type { AppTaskSlot } from '../configuration/app-task.js';
import type { FieldProvenance } from '../kernel/provenance.js';
import type { ExpressionPrimitiveLiteralValue } from '../expression/ast.js';
import type {
  BindingKindKey,
} from '../kernel/vocabulary.js';
import type { CheckerTypeReference } from '../type-system/type-shape.js';
import type { BindingCommandExecutableReference } from './binding-command-reference.js';
import { HtmlNamespaceKind, type HtmlAttributeReference, type HtmlNodeReference } from './html-ir.js';
import { TemplateBindingMode } from './instruction-ir.js';
import type {
  TemplateListenerStrategy,
} from './instruction-ir.js';
import type { RuntimeRendererReference } from './runtime-renderer-reference.js';
import type { RuntimeOperationReachability } from '../runtime-expression/runtime-operation.js';

export const enum RuntimeBindingKind {
  Iterate = 'iterate',
  Property = 'property',
  Attribute = 'attribute',
  Let = 'let',
  Listener = 'listener',
  Interpolation = 'interpolation',
  Ref = 'ref',
  Content = 'content',
  Spread = 'spread',
  SpreadValue = 'spread-value',
  Translation = 'translation',
  TranslationParameters = 'translation-parameters',
  State = 'state',
  StateDispatch = 'state-dispatch',
}

export const enum RuntimeBindingScopeEffectKind {
  Let = 'let',
  Iterator = 'iterator',
}

export const enum LetBindingTargetContext {
  BindingContext = 'binding-context',
  OverrideContext = 'override-context',
}

export const enum RuntimeBindingTargetAccessLookup {
  Accessor = 'accessor',
  Observer = 'observer',
  Open = 'open',
}

export const enum RuntimeBindingTargetAccessStrategy {
  PropertyAccessor = 'property-accessor',
  SetterObserver = 'setter-observer',
  ObservableSetterNotifier = 'observable-setter-notifier',
  ComputedObserver = 'computed-observer',
  ControlledComputedObserver = 'controlled-computed-observer',
  CollectionLengthObserver = 'collection-length-observer',
  CollectionSizeObserver = 'collection-size-observer',
  ArrayIndexObserver = 'array-index-observer',
  ValueAttributeObserver = 'value-attribute-observer',
  CheckedObserver = 'checked-observer',
  SelectValueObserver = 'select-value-observer',
  CustomNodeObserver = 'custom-node-observer',
  ElementPropertyAccessor = 'element-property-accessor',
  AttributeNSAccessor = 'attribute-ns-accessor',
  DataAttributeAccessor = 'data-attribute-accessor',
  ClassAttributeAccessor = 'class-attribute-accessor',
  StyleAttributeAccessor = 'style-attribute-accessor',
  DirtyCheck = 'dirty-check',
  Unknown = 'unknown',
}

export const enum RuntimeBindingTargetAccessAuthority {
  FrameworkConfig = 'framework-config',
  TypeChecker = 'type-checker',
  FrameworkConfigAndTypeChecker = 'framework-config-and-type-checker',
  RuntimeRendererImplementation = 'runtime-renderer-implementation',
  BindingBehavior = 'binding-behavior',
  FrameworkErrorCode = 'framework-error-code',
  Open = 'open',
}

/** Whether an ObserverLocator selection survives as the target object's cached observer. */
export const enum RuntimeBindingTargetObserverCacheDisposition {
  /** The selected observer is retained in the target's observer lookup. */
  Cached = 'cached',
  /** The selected observer explicitly opts out of target-object caching. */
  NotCached = 'not-cached',
  /** The access path does not create or consult an observer cache entry. */
  NotApplicable = 'not-applicable',
  /** Runtime-only adapter or descriptor behavior prevents a static cache ruling. */
  Open = 'open',
}

/** Result of installing one bindable observer during controller hydration. */
export const enum RuntimeControllerObserverSetupOutcome {
  /** Observer selection completed and controller setup admitted the bindable. */
  Installed = 'installed',
  /** Runtime-only selection or capability behavior prevents a closed setup result. */
  Open = 'open',
  /** The selected observer cannot install the bindable coercer. */
  RejectedCoercer = 'rejected-coercer',
  /** The selected observer cannot install the bindable change callback. */
  RejectedCallback = 'rejected-callback',
  /** Framework hydration stopped at an earlier bindable, so this setup was not attempted. */
  NotReached = 'not-reached',
}

/** Ordered app-authored object-observation adapter visible to one ObserverLocator. */
export class RuntimeObjectObservationAdapterReference {
  constructor(
    readonly order: number,
    readonly adapterName: string | null,
    readonly appTaskSlot: AppTaskSlot,
    readonly sourceAddressHandle: AddressHandle | null,
    readonly provenanceHandle: ProvenanceHandle | null,
  ) {}
}

/** Distinct witness lanes that contributed to one final target-access selection. */
export class RuntimeBindingTargetAccessProvenance {
  static readonly none = new RuntimeBindingTargetAccessProvenance();

  readonly observerSource: readonly ProvenanceHandle[];
  readonly objectObservationAdapters: readonly ProvenanceHandle[];
  readonly controllerObserverSetup: readonly ProvenanceHandle[];
  readonly targetObserverOverride: readonly ProvenanceHandle[];

  constructor(
    observerSource: readonly ProvenanceHandle[] = [],
    objectObservationAdapters: readonly ProvenanceHandle[] = [],
    controllerObserverSetup: readonly ProvenanceHandle[] = [],
    targetObserverOverride: readonly ProvenanceHandle[] = [],
  ) {
    this.observerSource = uniqueProvenanceHandles(observerSource);
    this.objectObservationAdapters = uniqueProvenanceHandles(objectObservationAdapters);
    this.controllerObserverSetup = uniqueProvenanceHandles(controllerObserverSetup);
    this.targetObserverOverride = uniqueProvenanceHandles(targetObserverOverride);
  }

  /** Preserve ordinary selection causes while recording the controller-setup decision separately. */
  withControllerObserverSetup(
    provenanceHandles: readonly ProvenanceHandle[],
  ): RuntimeBindingTargetAccessProvenance {
    return new RuntimeBindingTargetAccessProvenance(
      this.observerSource,
      this.objectObservationAdapters,
      provenanceHandles,
      this.targetObserverOverride,
    );
  }

  /** A renderer or binding behavior replaces the ordinary observer-selection authority. */
  replacedByTargetObserver(
    provenanceHandles: readonly ProvenanceHandle[] = [],
  ): RuntimeBindingTargetAccessProvenance {
    return new RuntimeBindingTargetAccessProvenance([], [], [], provenanceHandles);
  }

  /** Causes that choose strategy/fallback/cache; controller setup only explains its own outcome field. */
  selectionDecisionHandles(): readonly ProvenanceHandle[] {
    return uniqueProvenanceHandles([
      ...this.observerSource,
      ...this.objectObservationAdapters,
      ...this.targetObserverOverride,
    ]);
  }

  /** Complete causal set retained by the final target-access product. */
  allHandles(): readonly ProvenanceHandle[] {
    return uniqueProvenanceHandles([
      ...this.observerSource,
      ...this.objectObservationAdapters,
      ...this.controllerObserverSetup,
      ...this.targetObserverOverride,
    ]);
  }
}

function uniqueProvenanceHandles(
  handles: readonly ProvenanceHandle[],
): readonly ProvenanceHandle[] {
  return [...new Set(handles)].sort();
}

/** Observer constructor selected by one framework NodeObserverLocator configuration. */
export const enum RuntimeNodeObserverKind {
  /** Framework default observer used when a node config omits `type`. */
  ValueAttribute = 'value-attribute',
  /** Framework checked/model observer. */
  Checked = 'checked',
  /** Framework select value observer. */
  Select = 'select',
  /** App-supplied observer constructor whose transport semantics are not framework-owned. */
  Custom = 'custom',
  /** Observer constructor depends on a value static evaluation could not close. */
  Open = 'open',
}

export const RUNTIME_NODE_OBSERVER_CONFIG_FIELDS = [
  'type',
  'events',
  'readonly',
  'default',
] as const;

export type RuntimeNodeObserverConfigField = typeof RUNTIME_NODE_OBSERVER_CONFIG_FIELDS[number];

/** Epistemic state of one NodeObserverLocator configuration field. */
export const enum RuntimeNodeObserverConfigFieldState {
  /** Field is provably absent and framework fallback behavior applies. */
  Absent = 'absent',
  /** Field value is statically closed. */
  Closed = 'closed',
  /** Field may be present or its value could not be reduced without guessing. */
  Open = 'open',
}

/**
 * Effective node-observer configuration selected for one property.
 *
 * Field states keep absence distinct from an explicit `undefined` and from an unclosed object spread. That distinction
 * controls constructor selection, event observation, target-write suppression, and nullish defaulting independently.
 */
export class RuntimeNodeObserverConfig {
  static open(reason: string): RuntimeNodeObserverConfig {
    return new RuntimeNodeObserverConfig(
      RuntimeNodeObserverKind.Open,
      null,
      [],
      null,
      undefined,
      {
        type: RuntimeNodeObserverConfigFieldState.Open,
        events: RuntimeNodeObserverConfigFieldState.Open,
        readonly: RuntimeNodeObserverConfigFieldState.Open,
        default: RuntimeNodeObserverConfigFieldState.Open,
      },
      reason,
    );
  }

  constructor(
    readonly observerKind: RuntimeNodeObserverKind,
    readonly observerConstructorName: string | null,
    readonly eventNames: readonly string[],
    readonly readonlyValue: boolean | null,
    readonly defaultValue: ExpressionPrimitiveLiteralValue,
    readonly fieldStates: Readonly<Record<RuntimeNodeObserverConfigField, RuntimeNodeObserverConfigFieldState>>,
    readonly openReason: string | null,
  ) {}

  fieldState(field: RuntimeNodeObserverConfigField): RuntimeNodeObserverConfigFieldState {
    return this.fieldStates[field];
  }

  withEventNames(
    eventNames: readonly string[],
    state: RuntimeNodeObserverConfigFieldState,
    openReason: string | null,
  ): RuntimeNodeObserverConfig {
    return new RuntimeNodeObserverConfig(
      this.observerKind,
      this.observerConstructorName,
      eventNames,
      this.readonlyValue,
      this.defaultValue,
      { ...this.fieldStates, events: state },
      openReason ?? this.openReason,
    );
  }
}

export const enum RuntimeBindingTargetTypeSource {
  /** Type supplied by the controller/resource model or another already-projected checker reference. */
  Reference = 'reference',
  /** Native node type resolved through HTMLElementTagNameMap or SVGElementTagNameMap for the exact tag. */
  DomTagNameMap = 'dom-tag-name-map',
  /** Native node type fell back to broad HTMLElement/SVGElement because the exact tag was not in the DOM maps. */
  DomGlobalFallback = 'dom-global-fallback',
}

export const enum RuntimeBindingTargetOperationKind {
  PropertySet = 'property-set',
  AttributeSet = 'attribute-set',
  ClassListAdd = 'class-list-add',
  StyleCssTextAppend = 'style-css-text-append',
  TextContentSet = 'text-content-set',
  EventListenerAdd = 'event-listener-add',
  ClassListToggle = 'class-list-toggle',
  StyleSetProperty = 'style-set-property',
  AttributeSetOrRemove = 'attribute-set-or-remove',
  Open = 'open',
}

export const enum RuntimeBindingSourceOperationKind {
  RefAssignTarget = 'ref-assign-target',
  StateDispatchAction = 'state-dispatch-action',
  Open = 'open',
}

export const enum RuntimeTargetOperationOwnerKind {
  RuntimeBinding = 'runtime-binding',
  RuntimeRenderer = 'runtime-renderer',
}

export const enum RuntimeBindingTargetOperationAuthority {
  RuntimeRendererImplementation = 'runtime-renderer-implementation',
  RuntimeBindingImplementation = 'runtime-binding-implementation',
  Open = 'open',
}

export const enum RuntimeBindingSourceOperationAuthority {
  RuntimeBindingImplementation = 'runtime-binding-implementation',
  Open = 'open',
}

export const enum RuntimeBindingTargetKind {
  Node = 'node',
  Host = 'host',
  Controller = 'controller',
  ControllerViewModel = 'controller-view-model',
  BindingContext = 'binding-context',
  OverrideContext = 'override-context',
  StateStore = 'state-store',
  Unknown = 'unknown',
}

export type RuntimeBindingField =
  | 'instruction'
  | 'renderer'
  | 'node'
  | 'attribute'
  | 'expression'
  | 'rawExpression'
  | 'target'
  | 'eventName'
  | 'storeName'
  | 'bindingMode'
  | 'listenerStrategy'
  | 'eventModifier'
  | 'bindingKind'
  | 'rendererTargetObserver'
  | 'isParameterContext'
  | 'scopeEffects'
  | 'source';

export type RuntimeBindingTargetAccessField =
  | 'binding'
  | 'lookup'
  | 'targetKind'
  | 'targetNode'
  | 'targetController'
  | 'targetProperty'
  | 'strategy'
  | 'fallbackStrategy'
  | 'observerCacheDisposition'
  | 'supportsCallback'
  | 'supportsCoercer'
  | 'observerSource'
  | 'objectObservationAdapters'
  | 'controllerObserverSetup'
  | 'bindReachability'
  | 'nodeObserverConfig'
  | 'targetType'
  | 'targetTypeSource'
  | 'propertyType'
  | 'propertyExists'
  | 'isWritable'
  | 'isObservable'
  | 'authority'
  | 'openReason'
  | 'diagnosticReason'
  | 'source';

export type RuntimeBindingTargetOperationField =
  | 'ownerKind'
  | 'binding'
  | 'renderer'
  | 'instruction'
  | 'targetKind'
  | 'targetNode'
  | 'targetController'
  | 'targetAttribute'
  | 'targetProperty'
  | 'value'
  | 'operationKind'
  | 'affectedNames'
  | 'reachability'
  | 'authority'
  | 'openReason'
  | 'source';

export type RuntimeBindingSourceOperationField =
  | 'binding'
  | 'instruction'
  | 'targetKind'
  | 'targetNode'
  | 'targetController'
  | 'targetName'
  | 'targetType'
  | 'operationKind'
  | 'reachability'
  | 'authority'
  | 'openReason'
  | 'source';

export type RuntimeBindingScopeEffectField =
  | 'binding'
  | 'ownerInstruction'
  | 'target'
  | 'value'
  | 'targetContext'
  | 'localNames'
  | 'objectBindingSourceKeys'
  | 'iterable'
  | 'templateController'
  | 'source';

/** Reference to a runtime binding product without expanding the binding detail. */
export class RuntimeBindingReference {
  constructor(
    /** Runtime binding class or lane represented by the target product. */
    readonly bindingKind: RuntimeBindingKind,
    /** Product handle for the runtime binding, when materialized. */
    readonly productHandle: ProductHandle | null,
    /** Identity handle for the runtime binding, when materialized. */
    readonly identityHandle: IdentityHandle | null,
    /** Source or generated address for the binding site. */
    readonly addressHandle: AddressHandle | null,
  ) {}
}

/** Reference to a scope effect produced by a runtime binding. */
export class RuntimeBindingScopeEffectReference {
  constructor(
    /** Scope-effect lane represented by the target product. */
    readonly effectKind: RuntimeBindingScopeEffectKind,
    /** Product handle for the scope effect, when materialized. */
    readonly productHandle: ProductHandle | null,
    /** Identity handle for the scope effect, when materialized. */
    readonly identityHandle: IdentityHandle | null,
    /** Source or generated address for the effect site. */
    readonly addressHandle: AddressHandle | null,
  ) {}
}

/** Reference to a runtime binding target-access product without expanding TypeChecker facts. */
export class RuntimeBindingTargetAccessReference {
  constructor(
    /** ObserverLocator method family used by the target access. */
    readonly lookup: RuntimeBindingTargetAccessLookup,
    /** Runtime target lane selected by renderer/controller emulation. */
    readonly targetKind: RuntimeBindingTargetKind,
    /** Runtime property key passed to ObserverLocator. */
    readonly targetProperty: string,
    /** Product handle for the target-access product, when materialized. */
    readonly productHandle: ProductHandle | null,
    /** Identity handle for the target-access product, when materialized. */
    readonly identityHandle: IdentityHandle | null,
    /** Source or generated address for the binding site. */
    readonly addressHandle: AddressHandle | null,
  ) {}
}

/** Reference to a runtime binding direct target operation product without expanding target detail. */
export class RuntimeBindingTargetOperationReference {
  constructor(
    /** Direct target update represented by the operation product. */
    readonly operationKind: RuntimeBindingTargetOperationKind,
    /** Runtime target lane selected by renderer/controller emulation. */
    readonly targetKind: RuntimeBindingTargetKind,
    /** HTML attribute lane updated by the operation. */
    readonly targetAttribute: string,
    /** Runtime property/token/key passed to AttributeBinding.updateTarget. */
    readonly targetProperty: string,
    /** Product handle for the target-operation product, when materialized. */
    readonly productHandle: ProductHandle | null,
    /** Identity handle for the target-operation product, when materialized. */
    readonly identityHandle: IdentityHandle | null,
    /** Source or generated address for the binding site. */
    readonly addressHandle: AddressHandle | null,
  ) {}
}

/** Reference to a runtime binding source-side operation without expanding source-assignment detail. */
export class RuntimeBindingSourceOperationReference {
  constructor(
    /** Source update represented by the operation product. */
    readonly operationKind: RuntimeBindingSourceOperationKind,
    /** Runtime value lane assigned into the source expression. */
    readonly targetKind: RuntimeBindingTargetKind,
    /** Ref target name passed through RefBindingRenderer getRefTarget(...). */
    readonly targetName: string,
    /** Product handle for the source-operation product, when materialized. */
    readonly productHandle: ProductHandle | null,
    /** Identity handle for the source-operation product, when materialized. */
    readonly identityHandle: IdentityHandle | null,
    /** Source or generated address for the binding site. */
    readonly addressHandle: AddressHandle | null,
  ) {}
}

/** Scope effect caused by runtime LetBinding assigning into bindingContext or overrideContext. */
export class LetBindingScopeEffect {
  readonly effectKind = RuntimeBindingScopeEffectKind.Let;

  constructor(
    readonly productHandle: ProductHandle,
    readonly identityHandle: IdentityHandle,
    readonly binding: RuntimeBindingReference,
    readonly ownerInstructionProductHandle: ProductHandle,
    readonly target: string,
    readonly expressionProductHandle: ProductHandle | null,
    /** Framework-compiled primitive string source when no expression product exists. */
    readonly literalValue: string | null,
    readonly targetContext: LetBindingTargetContext,
    readonly sourceAddressHandle: AddressHandle | null,
    readonly targetSourceAddressHandle: AddressHandle | null = null,
    readonly fieldProvenance: readonly FieldProvenance<RuntimeBindingScopeEffectField>[] = [],
  ) {}

  toReference(): RuntimeBindingScopeEffectReference {
    return new RuntimeBindingScopeEffectReference(
      this.effectKind,
      this.productHandle,
      this.identityHandle,
      this.sourceAddressHandle,
    );
  }
}

/** Scope effect caused by iterator binding into a template controller such as repeat. */
export class IteratorBindingScopeEffect {
  readonly effectKind = RuntimeBindingScopeEffectKind.Iterator;

  constructor(
    readonly productHandle: ProductHandle,
    readonly identityHandle: IdentityHandle,
    readonly binding: RuntimeBindingReference,
    readonly ownerInstructionProductHandle: ProductHandle,
    readonly localNames: readonly string[],
    /** One-way reactive Repeat property projections aligned with `localNames`. */
    readonly objectBindingSourceKeys: readonly (string | number)[],
    readonly iterableExpressionProductHandle: ProductHandle | null,
    readonly templateControllerName: string | null,
    readonly sourceAddressHandle: AddressHandle | null,
    readonly fieldProvenance: readonly FieldProvenance<RuntimeBindingScopeEffectField>[] = [],
  ) {}

  toReference(): RuntimeBindingScopeEffectReference {
    return new RuntimeBindingScopeEffectReference(
      this.effectKind,
      this.productHandle,
      this.identityHandle,
      this.sourceAddressHandle,
    );
  }
}

export type RuntimeBindingScopeEffect =
  | LetBindingScopeEffect
  | IteratorBindingScopeEffect;

/**
 * Runtime target selected before a binding performs its bind-time target setup.
 *
 * This is the semantic counterpart of renderer `getTarget(target)`: controllers and renderers decide what object the
 * binding sees, while the binding decides how it uses that target during `bind(scope)`.
 */
export class RuntimeBindingTarget {
  constructor(
    readonly targetKind: RuntimeBindingTargetKind,
    readonly targetNode: HtmlNodeReference | null,
    readonly targetControllerProductHandle: ProductHandle | null,
    readonly targetType: CheckerTypeReference | null,
    readonly tagName: string | null,
    readonly namespace: HtmlNamespaceKind | null,
  ) {}
}

/** Target-side lookup requested by a framework-shaped binding during its bind lifecycle. */
export class RuntimeBindingTargetAccessRequest {
  constructor(
    readonly localKey: string,
    readonly binding: RuntimeBinding,
    readonly lookup: RuntimeBindingTargetAccessLookup,
    readonly targetProperty: string,
    readonly sourceAddressHandle: AddressHandle | null,
  ) {}
}

/** Direct target operation requested by a framework-shaped binding during its bind/update lifecycle. */
export class RuntimeBindingTargetOperationRequest {
  constructor(
    readonly localKey: string,
    readonly binding: RuntimeBinding,
    readonly targetAttribute: string,
    readonly targetProperty: string,
    readonly operationKind: RuntimeBindingTargetOperationKind,
    readonly affectedNames: readonly string[],
    readonly sourceAddressHandle: AddressHandle | null,
  ) {}
}

/** Source-side assignment requested by a framework-shaped binding during bind/updateSource. */
export class RuntimeBindingSourceOperationRequest {
  constructor(
    readonly localKey: string,
    readonly binding: RuntimeBinding,
    readonly targetName: string,
    readonly operationKind: RuntimeBindingSourceOperationKind,
    readonly sourceAddressHandle: AddressHandle | null,
  ) {}
}

/** Host callback used by binding classes to publish bind-time target products. */
export interface RuntimeBindingBindHost {
  materializeTargetAccess(request: RuntimeBindingTargetAccessRequest): RuntimeBindingTargetAccess | null;

  materializeTargetOperation(request: RuntimeBindingTargetOperationRequest): RuntimeBindingTargetOperation | null;

  materializeSourceOperation(request: RuntimeBindingSourceOperationRequest): RuntimeBindingSourceOperation | null;
}

/** Bind-time context visible to one runtime binding while its owning controller is binding. */
export class RuntimeBindingBindContext {
  constructor(
    readonly localKey: string,
    readonly host: RuntimeBindingBindHost,
    /** Closed bindable candidates for spread-value binding, or null when target resolution stayed open. */
    readonly spreadValueTargetProperties: readonly string[] | null = null,
    readonly propertyBindingMode: (binding: PropertyBinding) => TemplateBindingMode = (binding) => binding.bindingMode,
  ) {}

  effectivePropertyBindingMode(binding: PropertyBinding): TemplateBindingMode {
    return this.propertyBindingMode(binding);
  }

  targetAccess(
    binding: RuntimeBinding,
    lookup: RuntimeBindingTargetAccessLookup,
    targetProperty: string | null,
    localSuffix: string | null = null,
  ): RuntimeBindingBindContribution {
    if (targetProperty == null) {
      return RuntimeBindingBindContribution.none();
    }
    const localKey = localSuffix == null
      ? this.localKey
      : `${this.localKey}:${localSuffix}`;
    const targetAccess = this.host.materializeTargetAccess(new RuntimeBindingTargetAccessRequest(
      localKey,
      binding,
      lookup,
      targetProperty,
      binding.sourceAddressHandle,
    ));
    return targetAccess == null
      ? RuntimeBindingBindContribution.none()
      : RuntimeBindingBindContribution.targetAccess(targetAccess);
  }

  targetOperation(
    binding: RuntimeBinding,
    targetAttribute: string,
    targetProperty: string,
    operationKind: RuntimeBindingTargetOperationKind,
    affectedNames: readonly string[],
    sourceAddressHandle: AddressHandle | null,
  ): RuntimeBindingBindContribution {
    const targetOperation = this.host.materializeTargetOperation(new RuntimeBindingTargetOperationRequest(
      this.localKey,
      binding,
      targetAttribute,
      targetProperty,
      operationKind,
      affectedNames,
      sourceAddressHandle,
    ));
    return targetOperation == null
      ? RuntimeBindingBindContribution.none()
      : RuntimeBindingBindContribution.targetOperation(targetOperation);
  }

  sourceOperation(
    binding: RuntimeBinding,
    targetName: string,
    operationKind: RuntimeBindingSourceOperationKind,
    sourceAddressHandle: AddressHandle | null,
  ): RuntimeBindingBindContribution {
    const sourceOperation = this.host.materializeSourceOperation(new RuntimeBindingSourceOperationRequest(
      this.localKey,
      binding,
      targetName,
      operationKind,
      sourceAddressHandle,
    ));
    return sourceOperation == null
      ? RuntimeBindingBindContribution.none()
      : RuntimeBindingBindContribution.sourceOperation(sourceOperation);
  }
}

/** Products contributed by one binding during controller bind. */
export class RuntimeBindingBindContribution {
  constructor(
    readonly targetAccesses: readonly RuntimeBindingTargetAccess[],
    readonly targetOperations: readonly RuntimeBindingTargetOperation[],
    readonly sourceOperations: readonly RuntimeBindingSourceOperation[],
  ) {}

  static none(): RuntimeBindingBindContribution {
    return new RuntimeBindingBindContribution([], [], []);
  }

  static targetAccess(targetAccess: RuntimeBindingTargetAccess): RuntimeBindingBindContribution {
    return new RuntimeBindingBindContribution([targetAccess], [], []);
  }

  static targetOperation(targetOperation: RuntimeBindingTargetOperation): RuntimeBindingBindContribution {
    return new RuntimeBindingBindContribution([], [targetOperation], []);
  }

  static sourceOperation(sourceOperation: RuntimeBindingSourceOperation): RuntimeBindingBindContribution {
    return new RuntimeBindingBindContribution([], [], [sourceOperation]);
  }
}

/** Target accessor or observer selected by PropertyBinding.bind for its target side. */
export class RuntimeBindingTargetAccess {
  constructor(
    readonly productHandle: ProductHandle,
    readonly identityHandle: IdentityHandle,
    readonly binding: RuntimeBindingReference,
    readonly lookup: RuntimeBindingTargetAccessLookup,
    readonly targetKind: RuntimeBindingTargetKind,
    readonly targetNode: HtmlNodeReference | null,
    readonly targetControllerProductHandle: ProductHandle | null,
    readonly targetProperty: string,
    readonly strategy: RuntimeBindingTargetAccessStrategy,
    /** Framework fallback when ordered app adapters make the actual observer selection runtime-dependent. */
    readonly fallbackStrategy: RuntimeBindingTargetAccessStrategy | null,
    readonly observerCacheDisposition: RuntimeBindingTargetObserverCacheDisposition,
    readonly supportsCallback: boolean | null,
    readonly supportsCoercer: boolean | null,
    /** Source observer product selected for a computed getter, when one was proven. */
    readonly observerSourceProductHandle: ProductHandle | null,
    readonly observerSourceIdentityHandle: IdentityHandle | null,
    readonly observerSourceAddressHandle: AddressHandle | null,
    readonly objectObservationAdapters: readonly RuntimeObjectObservationAdapterReference[],
    /** Outcome of controller hydration setup reused by this access, when the target is a bindable controller member. */
    readonly controllerObserverSetupOutcome: RuntimeControllerObserverSetupOutcome | null,
    readonly bindReachability: RuntimeOperationReachability,
    readonly nodeObserverConfig: RuntimeNodeObserverConfig | null,
    readonly targetType: CheckerTypeReference | null,
    readonly targetTypeSource: RuntimeBindingTargetTypeSource | null,
    readonly propertyType: CheckerTypeReference | null,
    readonly propertyExists: boolean | null,
    readonly isWritable: boolean | null,
    readonly isObservable: boolean | null,
    readonly authority: RuntimeBindingTargetAccessAuthority,
    readonly openReason: string | null,
    readonly frameworkErrorCode: string | null,
    readonly diagnosticReason: string | null,
    readonly sourceAddressHandle: AddressHandle | null,
    /** Typed causal witnesses retained independently from field-specific explanations. */
    readonly selectionProvenance: RuntimeBindingTargetAccessProvenance = RuntimeBindingTargetAccessProvenance.none,
    readonly fieldProvenance: readonly FieldProvenance<RuntimeBindingTargetAccessField>[] = [],
  ) {}

  toReference(): RuntimeBindingTargetAccessReference {
    return new RuntimeBindingTargetAccessReference(
      this.lookup,
      this.targetKind,
      this.targetProperty,
      this.productHandle,
      this.identityHandle,
      this.sourceAddressHandle,
    );
  }
}

/** Direct target update selected by renderer render or binding updateTarget behavior. */
export class RuntimeTargetOperation {
  constructor(
    readonly productHandle: ProductHandle,
    readonly identityHandle: IdentityHandle,
    readonly ownerKind: RuntimeTargetOperationOwnerKind,
    readonly binding: RuntimeBindingReference | null,
    readonly renderer: RuntimeRendererReference | null,
    readonly instructionProductHandle: ProductHandle | null,
    readonly targetKind: RuntimeBindingTargetKind,
    readonly targetNode: HtmlNodeReference | null,
    readonly targetControllerProductHandle: ProductHandle | null,
    readonly targetAttribute: string,
    readonly targetProperty: string,
    readonly value: string | null,
    readonly operationKind: RuntimeBindingTargetOperationKind,
    readonly affectedNames: readonly string[],
    readonly reachability: RuntimeOperationReachability,
    readonly authority: RuntimeBindingTargetOperationAuthority,
    readonly openReason: string | null,
    readonly sourceAddressHandle: AddressHandle | null,
    readonly fieldProvenance: readonly FieldProvenance<RuntimeBindingTargetOperationField>[] = [],
  ) {}

  toReference(): RuntimeBindingTargetOperationReference {
    return new RuntimeBindingTargetOperationReference(
      this.operationKind,
      this.targetKind,
      this.targetAttribute,
      this.targetProperty,
      this.productHandle,
      this.identityHandle,
      this.sourceAddressHandle,
    );
  }
}

export type RuntimeBindingTargetOperation = RuntimeTargetOperation;
export const RuntimeBindingTargetOperation = RuntimeTargetOperation;

/** Source-side update selected by binding updateSource behavior. */
export class RuntimeSourceOperation {
  constructor(
    readonly productHandle: ProductHandle,
    readonly identityHandle: IdentityHandle,
    readonly binding: RuntimeBindingReference,
    readonly instructionProductHandle: ProductHandle,
    readonly targetKind: RuntimeBindingTargetKind,
    readonly targetNode: HtmlNodeReference | null,
    readonly targetControllerProductHandle: ProductHandle | null,
    readonly targetName: string,
    readonly targetType: CheckerTypeReference | null,
    readonly operationKind: RuntimeBindingSourceOperationKind,
    readonly reachability: RuntimeOperationReachability,
    readonly authority: RuntimeBindingSourceOperationAuthority,
    readonly openReason: string | null,
    readonly sourceAddressHandle: AddressHandle | null,
    readonly fieldProvenance: readonly FieldProvenance<RuntimeBindingSourceOperationField>[] = [],
  ) {}

  toReference(): RuntimeBindingSourceOperationReference {
    return new RuntimeBindingSourceOperationReference(
      this.operationKind,
      this.targetKind,
      this.targetName,
      this.productHandle,
      this.identityHandle,
      this.sourceAddressHandle,
    );
  }
}

export type RuntimeBindingSourceOperation = RuntimeSourceOperation;
export const RuntimeBindingSourceOperation = RuntimeSourceOperation;

/** Runtime PropertyBinding model produced by property, iterator, and style-property renderers. */
@auLink('runtime-html:PropertyBinding')
export class PropertyBinding {
  readonly bindingKind = RuntimeBindingKind.Property;

  constructor(
    readonly productHandle: ProductHandle,
    readonly identityHandle: IdentityHandle,
    readonly instructionProductHandle: ProductHandle,
    readonly renderer: RuntimeRendererReference,
    readonly node: HtmlNodeReference,
    readonly attribute: HtmlAttributeReference | null,
    readonly target: string,
    readonly expressionProductHandle: ProductHandle | null,
    readonly bindingMode: TemplateBindingMode,
    /** Target observer supplied by PropertyBindingRenderer before bind, such as the class accessor override. */
    readonly rendererTargetObserverStrategy: RuntimeBindingTargetAccessStrategy | null,
    readonly semanticBindingKindKey: BindingKindKey,
    readonly command: BindingCommandExecutableReference | null,
    readonly scopeEffects: readonly RuntimeBindingScopeEffectReference[],
    readonly sourceAddressHandle: AddressHandle | null,
    readonly fieldProvenance: readonly FieldProvenance<RuntimeBindingField>[] = [],
  ) {}

  toReference(): RuntimeBindingReference {
    return new RuntimeBindingReference(this.bindingKind, this.productHandle, this.identityHandle, this.sourceAddressHandle);
  }

  readScopeEffects(): readonly RuntimeBindingScopeEffectReference[] {
    return this.scopeEffects;
  }

  bind(input: RuntimeBindingBindContext): RuntimeBindingBindContribution {
    return input.targetAccess(
      this,
      targetAccessLookupForBindingMode(input.effectivePropertyBindingMode(this)),
      this.target,
    );
  }
}

/** Native virtualization IterateBinding: iterable source and scope, not a property-observer target. */
@auLink('ui-virtualization:IterateBinding')
export class IterateBinding {
  readonly bindingKind = RuntimeBindingKind.Iterate;

  constructor(
    readonly productHandle: ProductHandle,
    readonly identityHandle: IdentityHandle,
    readonly instructionProductHandle: ProductHandle,
    readonly renderer: RuntimeRendererReference,
    readonly node: HtmlNodeReference,
    readonly attribute: HtmlAttributeReference | null,
    readonly expressionProductHandle: ProductHandle | null,
    readonly scopeEffects: readonly RuntimeBindingScopeEffectReference[],
    readonly sourceAddressHandle: AddressHandle | null,
    readonly fieldProvenance: readonly FieldProvenance<RuntimeBindingField>[] = [],
  ) {}

  toReference(): RuntimeBindingReference {
    return new RuntimeBindingReference(this.bindingKind, this.productHandle, this.identityHandle, this.sourceAddressHandle);
  }

  readScopeEffects(): readonly RuntimeBindingScopeEffectReference[] {
    return this.scopeEffects;
  }
}

/** Runtime AttributeBinding model produced by attr/class/style command lowering. */
@auLink('runtime-html:AttributeBinding')
export class AttributeBinding {
  readonly bindingKind = RuntimeBindingKind.Attribute;

  constructor(
    readonly productHandle: ProductHandle,
    readonly identityHandle: IdentityHandle,
    readonly instructionProductHandle: ProductHandle,
    readonly renderer: RuntimeRendererReference,
    readonly node: HtmlNodeReference,
    readonly attribute: HtmlAttributeReference,
    readonly attr: string,
    readonly target: string,
    readonly expressionProductHandle: ProductHandle | null,
    readonly scopeEffects: readonly RuntimeBindingScopeEffectReference[],
    readonly sourceAddressHandle: AddressHandle | null,
    readonly fieldProvenance: readonly FieldProvenance<RuntimeBindingField>[] = [],
  ) {}

  toReference(): RuntimeBindingReference {
    return new RuntimeBindingReference(this.bindingKind, this.productHandle, this.identityHandle, this.sourceAddressHandle);
  }

  readScopeEffects(): readonly RuntimeBindingScopeEffectReference[] {
    return this.scopeEffects;
  }

  bind(input: RuntimeBindingBindContext): RuntimeBindingBindContribution {
    return this.updateTarget(input);
  }

  updateTarget(input: RuntimeBindingBindContext): RuntimeBindingBindContribution {
    const targetOperation = attributeBindingTargetOperation(this.attr, this.target);
    return input.targetOperation(
      this,
      this.attr,
      this.target,
      targetOperation.kind,
      targetOperation.affectedNames,
      this.sourceAddressHandle,
    );
  }
}

/** Runtime LetBinding model; its bind step is represented by a LetBindingScopeEffect. */
@auLink('runtime-html:LetBinding')
export class LetBinding {
  readonly bindingKind = RuntimeBindingKind.Let;

  constructor(
    readonly productHandle: ProductHandle,
    readonly identityHandle: IdentityHandle,
    readonly instructionProductHandle: ProductHandle,
    readonly renderer: RuntimeRendererReference,
    readonly node: HtmlNodeReference,
    readonly attribute: HtmlAttributeReference,
    readonly target: string,
    readonly expressionProductHandle: ProductHandle | null,
    /** Framework-compiled primitive string source when no expression product exists. */
    readonly literalValue: string | null,
    readonly targetContext: LetBindingTargetContext,
    readonly scopeEffects: readonly RuntimeBindingScopeEffectReference[],
    readonly sourceAddressHandle: AddressHandle | null,
    readonly targetSourceAddressHandle: AddressHandle | null = null,
    readonly fieldProvenance: readonly FieldProvenance<RuntimeBindingField>[] = [],
  ) {}

  toReference(): RuntimeBindingReference {
    return new RuntimeBindingReference(this.bindingKind, this.productHandle, this.identityHandle, this.sourceAddressHandle);
  }

  readScopeEffects(): readonly RuntimeBindingScopeEffectReference[] {
    return this.scopeEffects;
  }

  bind(input: RuntimeBindingBindContext): RuntimeBindingBindContribution {
    return input.targetOperation(
      this,
      this.targetContext === LetBindingTargetContext.BindingContext ? 'bindingContext' : 'overrideContext',
      this.target,
      RuntimeBindingTargetOperationKind.PropertySet,
      [this.target],
      this.targetSourceAddressHandle ?? this.sourceAddressHandle,
    );
  }
}

/** Runtime ListenerBinding model produced by trigger/capture listener renderers. */
@auLink('runtime-html:ListenerBinding')
export class ListenerBinding {
  readonly bindingKind = RuntimeBindingKind.Listener;

  constructor(
    readonly productHandle: ProductHandle,
    readonly identityHandle: IdentityHandle,
    readonly instructionProductHandle: ProductHandle,
    readonly renderer: RuntimeRendererReference,
    readonly node: HtmlNodeReference,
    readonly attribute: HtmlAttributeReference,
    readonly eventName: string,
    readonly eventNameSourceAddressHandle: AddressHandle | null,
    readonly expressionProductHandle: ProductHandle | null,
    readonly strategy: TemplateListenerStrategy,
    readonly eventModifier: string | null,
    readonly eventModifierSourceAddressHandle: AddressHandle | null,
    readonly command: BindingCommandExecutableReference | null,
    readonly scopeEffects: readonly RuntimeBindingScopeEffectReference[],
    readonly sourceAddressHandle: AddressHandle | null,
    readonly fieldProvenance: readonly FieldProvenance<RuntimeBindingField>[] = [],
  ) {}

  get target(): string {
    return this.eventName;
  }

  toReference(): RuntimeBindingReference {
    return new RuntimeBindingReference(this.bindingKind, this.productHandle, this.identityHandle, this.sourceAddressHandle);
  }

  readScopeEffects(): readonly RuntimeBindingScopeEffectReference[] {
    return this.scopeEffects;
  }

  bind(input: RuntimeBindingBindContext): RuntimeBindingBindContribution {
    return input.targetOperation(
      this,
      this.eventName,
      this.eventName,
      RuntimeBindingTargetOperationKind.EventListenerAdd,
      this.eventModifier == null ? [this.eventName] : [this.eventName, this.eventModifier],
      this.eventNameSourceAddressHandle ?? this.sourceAddressHandle,
    );
  }
}

/** Runtime InterpolationBinding model produced by aggregate attribute interpolation renderers. */
@auLink('runtime-html:InterpolationBinding')
export class InterpolationBinding {
  readonly bindingKind = RuntimeBindingKind.Interpolation;

  constructor(
    readonly productHandle: ProductHandle,
    readonly identityHandle: IdentityHandle,
    readonly instructionProductHandle: ProductHandle,
    readonly renderer: RuntimeRendererReference,
    readonly node: HtmlNodeReference,
    readonly attribute: HtmlAttributeReference | null,
    readonly target: string | null,
    readonly expressionProductHandles: readonly ProductHandle[],
    readonly scopeEffects: readonly RuntimeBindingScopeEffectReference[],
    readonly sourceAddressHandle: AddressHandle | null,
    readonly fieldProvenance: readonly FieldProvenance<RuntimeBindingField>[] = [],
  ) {}

  toReference(): RuntimeBindingReference {
    return new RuntimeBindingReference(this.bindingKind, this.productHandle, this.identityHandle, this.sourceAddressHandle);
  }

  readScopeEffects(): readonly RuntimeBindingScopeEffectReference[] {
    return this.scopeEffects;
  }

  bind(input: RuntimeBindingBindContext): RuntimeBindingBindContribution {
    return input.targetAccess(
      this,
      RuntimeBindingTargetAccessLookup.Accessor,
      this.target,
    );
  }
}

/** Runtime RefBinding model produced by ref command lowering. */
@auLink('runtime-html:RefBinding')
export class RefBinding {
  readonly bindingKind = RuntimeBindingKind.Ref;

  constructor(
    readonly productHandle: ProductHandle,
    readonly identityHandle: IdentityHandle,
    readonly instructionProductHandle: ProductHandle,
    readonly renderer: RuntimeRendererReference,
    readonly node: HtmlNodeReference,
    readonly attribute: HtmlAttributeReference,
    readonly target: string,
    readonly targetSourceAddressHandle: AddressHandle | null,
    readonly expressionProductHandle: ProductHandle | null,
    readonly scopeEffects: readonly RuntimeBindingScopeEffectReference[],
    readonly sourceAddressHandle: AddressHandle | null,
    readonly fieldProvenance: readonly FieldProvenance<RuntimeBindingField>[] = [],
  ) {}

  toReference(): RuntimeBindingReference {
    return new RuntimeBindingReference(this.bindingKind, this.productHandle, this.identityHandle, this.sourceAddressHandle);
  }

  readScopeEffects(): readonly RuntimeBindingScopeEffectReference[] {
    return this.scopeEffects;
  }

  bind(input: RuntimeBindingBindContext): RuntimeBindingBindContribution {
    return this.updateSource(input);
  }

  updateSource(input: RuntimeBindingBindContext): RuntimeBindingBindContribution {
    return input.sourceOperation(
      this,
      this.target,
      RuntimeBindingSourceOperationKind.RefAssignTarget,
      this.targetSourceAddressHandle ?? this.sourceAddressHandle,
    );
  }
}

/** Runtime ContentBinding model produced by text-binding renderers. */
@auLink('runtime-html:ContentBinding')
export class ContentBinding {
  readonly bindingKind = RuntimeBindingKind.Content;
  readonly target = 'textContent';

  constructor(
    readonly productHandle: ProductHandle,
    readonly identityHandle: IdentityHandle,
    readonly instructionProductHandle: ProductHandle,
    readonly renderer: RuntimeRendererReference,
    readonly node: HtmlNodeReference,
    readonly expressionProductHandle: ProductHandle | null,
    /** Authored interpolation hole, or null while an open compatibility instruction cannot select one exactly. */
    readonly expressionChainIndex: number | null,
    readonly scopeEffects: readonly RuntimeBindingScopeEffectReference[],
    readonly sourceAddressHandle: AddressHandle | null,
    readonly fieldProvenance: readonly FieldProvenance<RuntimeBindingField>[] = [],
  ) {}

  toReference(): RuntimeBindingReference {
    return new RuntimeBindingReference(this.bindingKind, this.productHandle, this.identityHandle, this.sourceAddressHandle);
  }

  readScopeEffects(): readonly RuntimeBindingScopeEffectReference[] {
    return this.scopeEffects;
  }

  bind(input: RuntimeBindingBindContext): RuntimeBindingBindContribution {
    return input.targetOperation(
      this,
      '#text',
      this.target,
      RuntimeBindingTargetOperationKind.TextContentSet,
      [this.target],
      this.sourceAddressHandle,
    );
  }
}

/** Runtime SpreadBinding model for captured attribute transfer. */
@auLink('runtime-html:SpreadBinding')
export class SpreadBinding {
  readonly bindingKind = RuntimeBindingKind.Spread;
  private readonly innerBindings: RuntimeBinding[] = [];

  constructor(
    readonly productHandle: ProductHandle,
    readonly identityHandle: IdentityHandle,
    readonly instructionProductHandle: ProductHandle,
    readonly renderer: RuntimeRendererReference,
    readonly node: HtmlNodeReference,
    readonly attribute: HtmlAttributeReference,
    readonly scopeEffects: readonly RuntimeBindingScopeEffectReference[],
    readonly sourceAddressHandle: AddressHandle | null,
    readonly fieldProvenance: readonly FieldProvenance<RuntimeBindingField>[] = [],
  ) {}

  toReference(): RuntimeBindingReference {
    return new RuntimeBindingReference(this.bindingKind, this.productHandle, this.identityHandle, this.sourceAddressHandle);
  }

  readScopeEffects(): readonly RuntimeBindingScopeEffectReference[] {
    return this.scopeEffects;
  }

  addInnerBinding(binding: RuntimeBinding): void {
    this.innerBindings.push(binding);
  }

  readInnerBindings(): readonly RuntimeBinding[] {
    return [...this.innerBindings];
  }
}

/** Runtime SpreadValueBinding model produced by spread value instructions. */
@auLink('runtime-html:SpreadValueBinding')
export class SpreadValueBinding {
  readonly bindingKind = RuntimeBindingKind.SpreadValue;

  constructor(
    readonly productHandle: ProductHandle,
    readonly identityHandle: IdentityHandle,
    readonly instructionProductHandle: ProductHandle,
    readonly renderer: RuntimeRendererReference,
    readonly node: HtmlNodeReference,
    readonly attribute: HtmlAttributeReference,
    readonly target: '$bindables' | '$element',
    readonly expressionProductHandle: ProductHandle | null,
    readonly scopeEffects: readonly RuntimeBindingScopeEffectReference[],
    readonly sourceAddressHandle: AddressHandle | null,
    readonly fieldProvenance: readonly FieldProvenance<RuntimeBindingField>[] = [],
  ) {}

  toReference(): RuntimeBindingReference {
    return new RuntimeBindingReference(this.bindingKind, this.productHandle, this.identityHandle, this.sourceAddressHandle);
  }

  readScopeEffects(): readonly RuntimeBindingScopeEffectReference[] {
    return this.scopeEffects;
  }

  bind(input: RuntimeBindingBindContext): RuntimeBindingBindContribution {
    if (this.target === '$bindables' && input.spreadValueTargetProperties != null) {
      const targetAccesses = input.spreadValueTargetProperties.flatMap((targetProperty, index) =>
        input.targetAccess(
          this,
          RuntimeBindingTargetAccessLookup.Accessor,
          targetProperty,
          `spread-bindable:${index}:${targetProperty}`,
        ).targetAccesses
      );
      return new RuntimeBindingBindContribution(targetAccesses, [], []);
    }
    return input.targetAccess(this, RuntimeBindingTargetAccessLookup.Open, this.target);
  }
}

/** Runtime i18n TranslationBinding model produced by translation renderers. */
@auLink('i18n:TranslationBinding')
export class TranslationBinding {
  constructor(
    readonly bindingKind: RuntimeBindingKind.Translation | RuntimeBindingKind.TranslationParameters,
    readonly productHandle: ProductHandle,
    readonly identityHandle: IdentityHandle,
    readonly instructionProductHandle: ProductHandle,
    readonly renderer: RuntimeRendererReference,
    readonly node: HtmlNodeReference,
    readonly attribute: HtmlAttributeReference,
    readonly target: string,
    readonly rawExpression: string | null,
    readonly expressionProductHandle: ProductHandle | null,
    readonly isParameterContext: boolean,
    readonly scopeEffects: readonly RuntimeBindingScopeEffectReference[],
    readonly sourceAddressHandle: AddressHandle | null,
    readonly fieldProvenance: readonly FieldProvenance<RuntimeBindingField>[] = [],
  ) {}

  toReference(): RuntimeBindingReference {
    return new RuntimeBindingReference(this.bindingKind, this.productHandle, this.identityHandle, this.sourceAddressHandle);
  }

  readScopeEffects(): readonly RuntimeBindingScopeEffectReference[] {
    return this.scopeEffects;
  }
}

/** Runtime state plugin StateBinding model produced by the state renderer. */
@auLink('state:StateBinding')
export class StateBinding {
  readonly bindingKind = RuntimeBindingKind.State;

  constructor(
    readonly productHandle: ProductHandle,
    readonly identityHandle: IdentityHandle,
    readonly instructionProductHandle: ProductHandle,
    readonly renderer: RuntimeRendererReference,
    readonly node: HtmlNodeReference,
    readonly attribute: HtmlAttributeReference,
    readonly target: string,
    readonly rawExpression: string,
    readonly storeName: string | null,
    readonly storeNameSourceAddressHandle: AddressHandle | null,
    readonly expressionProductHandle: ProductHandle | null,
    readonly scopeEffects: readonly RuntimeBindingScopeEffectReference[],
    readonly sourceAddressHandle: AddressHandle | null,
    readonly fieldProvenance: readonly FieldProvenance<RuntimeBindingField>[] = [],
  ) {}

  toReference(): RuntimeBindingReference {
    return new RuntimeBindingReference(this.bindingKind, this.productHandle, this.identityHandle, this.sourceAddressHandle);
  }

  readScopeEffects(): readonly RuntimeBindingScopeEffectReference[] {
    return this.scopeEffects;
  }

  bind(input: RuntimeBindingBindContext): RuntimeBindingBindContribution {
    return input.targetAccess(
      this,
      RuntimeBindingTargetAccessLookup.Accessor,
      this.target,
    );
  }
}

/** Runtime state plugin StateDispatchBinding model produced by the dispatch renderer. */
@auLink('state:StateDispatchBinding')
export class StateDispatchBinding {
  readonly bindingKind = RuntimeBindingKind.StateDispatch;

  constructor(
    readonly productHandle: ProductHandle,
    readonly identityHandle: IdentityHandle,
    readonly instructionProductHandle: ProductHandle,
    readonly renderer: RuntimeRendererReference,
    readonly node: HtmlNodeReference,
    readonly attribute: HtmlAttributeReference,
    readonly eventName: string,
    readonly rawExpression: string,
    readonly storeName: string | null,
    readonly storeNameSourceAddressHandle: AddressHandle | null,
    readonly expressionProductHandle: ProductHandle | null,
    readonly scopeEffects: readonly RuntimeBindingScopeEffectReference[],
    readonly sourceAddressHandle: AddressHandle | null,
    readonly fieldProvenance: readonly FieldProvenance<RuntimeBindingField>[] = [],
  ) {}

  get target(): string {
    return this.eventName;
  }

  toReference(): RuntimeBindingReference {
    return new RuntimeBindingReference(this.bindingKind, this.productHandle, this.identityHandle, this.sourceAddressHandle);
  }

  readScopeEffects(): readonly RuntimeBindingScopeEffectReference[] {
    return this.scopeEffects;
  }

  bind(input: RuntimeBindingBindContext): RuntimeBindingBindContribution {
    const eventListener = input.targetOperation(
      this,
      this.eventName,
      this.eventName,
      RuntimeBindingTargetOperationKind.EventListenerAdd,
      [this.eventName],
      this.sourceAddressHandle,
    );
    const dispatchAction = input.sourceOperation(
      this,
      this.storeName ?? 'default',
      RuntimeBindingSourceOperationKind.StateDispatchAction,
      this.sourceAddressHandle,
    );
    return new RuntimeBindingBindContribution(
      [
        ...eventListener.targetAccesses,
        ...dispatchAction.targetAccesses,
      ],
      [
        ...eventListener.targetOperations,
        ...dispatchAction.targetOperations,
      ],
      [
        ...eventListener.sourceOperations,
        ...dispatchAction.sourceOperations,
      ],
    );
  }
}

export type RuntimeBinding =
  | PropertyBinding
  | IterateBinding
  | AttributeBinding
  | LetBinding
  | ListenerBinding
  | InterpolationBinding
  | RefBinding
  | ContentBinding
  | SpreadBinding
  | SpreadValueBinding
  | TranslationBinding
  | StateBinding
  | StateDispatchBinding;

export function bindRuntimeBinding(
  binding: RuntimeBinding,
  input: RuntimeBindingBindContext,
): RuntimeBindingBindContribution {
  if (binding instanceof PropertyBinding
    || binding instanceof AttributeBinding
    || binding instanceof LetBinding
    || binding instanceof InterpolationBinding
    || binding instanceof ContentBinding
    || binding instanceof ListenerBinding
    || binding instanceof RefBinding
    || binding instanceof SpreadValueBinding
    || binding instanceof StateBinding
    || binding instanceof StateDispatchBinding) {
    return binding.bind(input);
  }
  return RuntimeBindingBindContribution.none();
}

export function targetAccessLookupForBindingMode(
  bindingMode: TemplateBindingMode,
): RuntimeBindingTargetAccessLookup {
  switch (bindingMode) {
    case TemplateBindingMode.FromView:
    case TemplateBindingMode.TwoWay:
      return RuntimeBindingTargetAccessLookup.Observer;
    case TemplateBindingMode.OneTime:
    case TemplateBindingMode.ToView:
      return RuntimeBindingTargetAccessLookup.Accessor;
    case TemplateBindingMode.Default:
    case TemplateBindingMode.Open:
      return RuntimeBindingTargetAccessLookup.Open;
  }
}

interface RuntimeBindingAttributeTargetOperation {
  readonly kind: RuntimeBindingTargetOperationKind;
  readonly affectedNames: readonly string[];
}

function attributeBindingTargetOperation(
  targetAttribute: string,
  targetProperty: string,
): RuntimeBindingAttributeTargetOperation {
  switch (targetAttribute) {
    case 'class':
      return {
        kind: RuntimeBindingTargetOperationKind.ClassListToggle,
        affectedNames: runtimeClassNames(targetProperty),
      };
    case 'style':
      return {
        kind: RuntimeBindingTargetOperationKind.StyleSetProperty,
        affectedNames: targetProperty.trim().length === 0
          ? []
          : [targetProperty.trim()],
      };
    default:
      return {
        kind: RuntimeBindingTargetOperationKind.AttributeSetOrRemove,
        affectedNames: [targetAttribute],
      };
  }
}
