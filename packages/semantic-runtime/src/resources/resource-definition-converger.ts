import path from 'node:path';
import ts from 'typescript';
import { resolveValueAlias } from '../evaluation/import-bindings.js';
import { aureliaTemplateCompilerHookTargetForRegistryValue } from '../configuration/aurelia-evaluation-runtime.js';
import { hasEvaluationRegisterFunction, registrationKeyPressure } from '../registration/evaluated-registration-value.js';
import { RegistrationValueKind } from '../registration/registration-reference.js';
import { componentNamespaceRegistrations } from './namespace-registration.js';
import type { SourceFileAdmission } from '../boot/frames.js';
import type { AuthoredSourceTextCache } from '../kernel/authored-source-text.js';
import {
  SourceSpanRole,
} from '../kernel/address.js';
import { SemanticClaim } from '../kernel/claim.js';
import {
  EvidenceKind,
  EvidenceRecord,
  EvidenceRole,
} from '../kernel/evidence.js';
import type {
  AddressHandle,
  ClaimHandle,
  EvidenceHandle,
  IdentityHandle,
  OpenSeamHandle,
  ProductHandle,
  ProvenanceHandle,
} from '../kernel/handles.js';
import {
  AureliaResourceIdentity,
} from '../kernel/identity.js';
import {
  MaterializationRecord,
  MaterializedProduct,
} from '../kernel/materialization.js';
import {
  FieldProvenance,
  ProvenanceRecord,
} from '../kernel/provenance.js';
import {
  KernelStoreBatch,
  type KernelStore,
  type KernelStoreRecord,
} from '../kernel/store.js';
import {
  KernelPublicationPlan,
  publishProductDetail,
  type KernelPublicationContext,
} from '../kernel/publication.js';
import {
  OpenSeam,
  OpenSeamReasonKind,
} from '../kernel/open-seam.js';
import {
  recordsForSourceOpenSeam,
} from '../kernel/source-open-seam.js';
import { KernelVocabulary } from '../kernel/vocabulary.js';
import {
  readStaticStringValue,
  EvaluationRead,
} from '../evaluation/expression-reader.js';
import { EvaluationBindingState } from '../evaluation/environment.js';
import { readEvaluationEnumerableOwnEntries } from '../evaluation/enumerable-own-properties.js';
import { evaluationIteratorProjection } from '../evaluation/iterator-projection.js';
import {
  StaticCallableExecutionBinding,
  StaticCallableExecutionBindings,
  StaticCallableSlot,
  StaticCallableTarget,
} from '../evaluation/function-execution.js';
import {
  closedStaticValueMemberValue,
  readStaticOwnProperty,
  readStaticValueProperty,
} from '../evaluation/property-access.js';
import {
  hasStaticModifier,
  readDeclarationLocalName,
  readPropertyName,
  unwrapExpression,
} from '../evaluation/ts-syntax.js';
import {
  EvaluationObjectPropertyPresence,
  EvaluationObjectPropertyState,
  EvaluationValueKind,
  evaluationArrayUncertaintySummaries,
  type EvaluationValue,
  type EvaluationClassValue,
} from '../evaluation/values.js';
import { normalizeModuleKey } from '../evaluation/module-graph.js';
import {
  AttributePatternDefinition,
  AttributePatternDefinitionContribution,
  AttributePatternDefinitionEntry,
} from './attribute-pattern-definition.js';
import {
  readBindables,
  type BindableRead,
  type PriorBindableTargets,
} from './bindable-convergence.js';
import {
  BindingBehaviorDefinition,
  BindingBehaviorDefinitionContribution,
} from './binding-behavior-definition.js';
import {
  BindingCommandDefinition,
  BindingCommandDefinitionContribution,
} from './binding-command-definition.js';
import {
  CustomAttributeContainerStrategy,
  CustomAttributeDefinition,
  CustomAttributeDefinitionContribution,
} from './custom-attribute-definition.js';
import {
  CustomElementCaptureDefinition,
  CustomElementCaptureKind,
  CustomElementDefinition,
  CustomElementDefinitionContribution,
  CustomElementTemplateDefinition,
  CustomElementTemplateKind,
  CustomElementTemplateModuleRole,
  ShadowOptionsDefinition,
  ShadowRootMode,
  customElementRequiresShadowHost,
} from './custom-element-definition.js';
import {
  hasAureliaRegistryShape,
  hasTemplateCompilerHookDecorator,
  templateCompilerHookDecoratorOwner,
  templateCompilerHookDefineTarget,
} from './compiler-hook-registry.js';
import {
  type AttributePatternDefinitionHeader,
  BindingBehaviorDefinitionHeader,
  BindingCommandDefinitionHeader,
  CustomAttributeDefinitionHeader,
  CustomElementDefinitionHeader,
  type FullResourceDefinition,
  type NamedResourceDefinitionHeader,
  type ResourceDefinitionHeader,
  TemplateControllerDefinitionHeader,
  ValueConverterDefinitionHeader,
} from './resource-definition.js';
import { normalizeProjectModulePath, type ResourceRecognitionContext } from './resource-recognition-context.js';
import {
  conventionalResourceNameForFilePath,
  readConventionLocalDependencies,
  readConventionalTemplateAdmission,
} from './resource-convention.js';
import {
  type ResourceRecognitionObservation,
  type ResourceAliasObservation,
  type ResourceTargetObservation,
  resourceTargetClassLikeNode,
} from './resource-observation.js';
import {
  ResourceCarrierKind,
  ResourceDefinitionKind,
  attributePatternContributionKindForCarrier,
  namedResourceContributionKindForCarrier,
  runtimeResourceKeyForKind,
} from './resource-kind.js';
import { toAureliaResourceDeclarationKind } from './named-resource-kind.js';
import {
  readHtmlTemplateMetadata,
  type HtmlTemplateMetadataImport,
} from './html-template-metadata.js';
import {
  mergeResourceAliasObservations,
  readAliasMetadataAnnotations,
  readCustomElementMetadataAnnotations,
  readStaticAliasMetadata,
} from './resource-metadata-annotations.js';
import type { ResourceDefinitionHeaderEmission } from './resource-definition-header-emission.js';
import type { ResourceRecognitionKernelEmission } from './resource-recognition-kernel-emitter.js';
import {
  ResourceAliasDefinition,
  HtmlModuleDependency,
  ResourceCssModulesMappingArgument,
  ResourceCssModulesMappingEntry,
  ResourceCssModulesRegistryInput,
  ResourceDependencyReference,
  ResourceDependencyReferenceKind,
  ResourceRegistryDependencyKind,
  ResourceTargetReference,
} from './resource-reference.js';
import {
  AureliaStyleRegistryCallKind,
  aureliaStyleRegistryCallKind,
  aureliaStyleRegistryKeyName,
} from './style-registry-call.js';
import {
  externalTemplateSourceAddress,
  sourceFileAddressHandleForNode,
  sourceSpanAddressForNode,
  sourceSpanEvidenceForNode,
  sourceSpanRangeForNode,
  templateCarrierExpression,
  templateMarkupSourceAddress,
} from './resource-source-address.js';
import {
  type ConvergenceOpen,
  ConvergenceScalarRead,
  appendConvergenceOpen,
  convergenceOpenForNode,
  convergenceOpenForRead,
  convergenceOpenForRejectedReadShape,
  convergenceOpenForReadPressure,
  decoratorCallNamed,
  dependencyReferenceForFunction,
  memberName,
  memberNameNode,
  openIfPresent,
  readBooleanField,
  readFieldValue,
  readObjectProperty,
  readStaticClassPropertyValue,
  readStringField,
  targetReferenceForFunction,
} from './resource-convergence-support.js';
import { ResourceFrameworkErrorCode } from './framework-error-code.js';
import { readDecoratorCalleeName } from './resource-field-readers.js';
import {
  type ResourceIssue,
  ResourceIssueKind,
  ResourceIssuePhase,
} from './resource-issue.js';
import {
  ResourceIssuePublication,
  ResourceIssuePublisher,
} from './resource-issue-publication.js';
import { ResourceProductDetails, resourceDefinitionComparisonRevisionParts } from './product-details.js';
import { isDeepStrictEqual } from 'node:util';
import {
  ValueConverterDefinition,
  ValueConverterDefinitionContribution,
} from './value-converter-definition.js';
import {
  readWatches,
  WatchDefinitionObjectWatchesPolicy,
  type WatchRead,
} from './watch-convergence.js';

export class ResourceDefinitionConvergenceEmission {
  constructor(
    /** Full resource definitions converged from recognized source headers. */
    readonly definitions: readonly FullResourceDefinition[],
    /** Source-backed resource metadata issues produced by this convergence pass. */
    readonly issues: readonly ResourceIssue[],
    /** Kernel records committed by this convergence pass. */
    readonly records: readonly KernelStoreRecord[],
    /** Candidate-local executable closures addressed by stable slots in converged definitions. */
    readonly callableBindings: StaticCallableExecutionBindings,
  ) {}
}

class ResourceDefinitionConvergenceProduct {
  constructor(
    readonly records: readonly KernelStoreRecord[],
    readonly definition: FullResourceDefinition | null,
    readonly issues: readonly ResourceIssue[] = [],
    readonly callableBindings: readonly StaticCallableExecutionBinding[] = [],
  ) {}
}

class ConvergedResourceDefinition {
  constructor(
    readonly definition: FullResourceDefinition,
    readonly open: readonly ConvergenceOpen[],
    readonly records: readonly KernelStoreRecord[] = [],
    readonly issues: readonly ResourceIssue[] = [],
    readonly callableBindings: readonly StaticCallableExecutionBinding[] = [],
  ) {}
}

class ConvergenceSourceSet {
  constructor(
    readonly records: readonly KernelStoreRecord[],
    readonly provenanceHandle: ProvenanceHandle,
  ) {}
}

class ProcessContentRead {
  constructor(
    readonly target: ResourceTargetReference | null,
    readonly records: readonly KernelStoreRecord[] = [],
    readonly issues: readonly ResourceIssue[] = [],
    readonly open: readonly ConvergenceOpen[] = [],
    readonly callableTarget: StaticCallableTarget | null = null,
  ) {}
}

class ResourceIssueRead {
  constructor(
    readonly records: readonly KernelStoreRecord[] = [],
    readonly issues: readonly ResourceIssue[] = [],
    readonly open: readonly ConvergenceOpen[] = [],
  ) {}
}

class TemplateDefinitionRead {
  constructor(
    readonly template: CustomElementTemplateDefinition,
    readonly records: readonly KernelStoreRecord[] = [],
    readonly dependencies: ResourceDependenciesRead = new ResourceDependenciesRead([], []),
    readonly open: readonly ConvergenceOpen[] = [],
  ) {}
}

class CustomElementCaptureRead {
  constructor(
    readonly capture: CustomElementCaptureDefinition,
    readonly callableBinding: StaticCallableExecutionBinding | null,
    readonly open: readonly ConvergenceOpen[],
  ) {}
}

class ShadowOptionsRead {
  constructor(
    readonly options: ShadowOptionsDefinition | null,
    readonly open: readonly ConvergenceOpen[],
  ) {}
}

class ResourceTargetFieldRead {
  constructor(
    readonly target: ResourceTargetReference | null,
    readonly open: readonly ConvergenceOpen[],
  ) {}
}

class ResourceDependenciesRead {
  constructor(
    readonly dependencies: readonly ResourceDependencyReference[],
    readonly open: readonly ConvergenceOpen[],
  ) {}
}

class ResourceRegistryDependencyRecognition {
  constructor(
    readonly reference: ResourceDependencyReference,
    readonly openSummary: string | null = null,
  ) {}
}

class ResourceAliasClaimsEmission {
  constructor(
    readonly records: readonly KernelStoreRecord[],
    readonly claimHandles: readonly ClaimHandle[],
  ) {}
}

class ResourceAliasClaimEmission {
  constructor(
    readonly records: readonly KernelStoreRecord[],
    readonly claimHandle: ClaimHandle,
  ) {}
}

class ResourceAliasMaterialization {
  constructor(
    readonly definitions: readonly ResourceAliasDefinition[],
    readonly records: readonly KernelStoreRecord[],
  ) {}
}

type AliasableResourceDefinitionHeader =
  | CustomElementDefinitionHeader
  | CustomAttributeDefinitionHeader
  | TemplateControllerDefinitionHeader
  | ValueConverterDefinitionHeader
  | BindingBehaviorDefinitionHeader
  | BindingCommandDefinitionHeader;

interface CustomElementConvergenceFacts {
  readonly target: ResourceTargetReference;
  readonly name: string;
  readonly aliasDefinitions: readonly ResourceAliasDefinition[];
  readonly aliasRecords: readonly KernelStoreRecord[];
  readonly key: string;
  readonly capture: CustomElementCaptureDefinition;
  readonly callableBindings: readonly StaticCallableExecutionBinding[];
  readonly template: TemplateDefinitionRead;
  readonly dependencies: ResourceDependenciesRead;
  readonly bindables: BindableRead;
  readonly watches: WatchRead;
  readonly containerless: boolean;
  readonly shadowOptions: ShadowOptionsDefinition | null;
  readonly hasSlots: boolean;
  readonly enhance: boolean;
  readonly needsCompile: boolean;
  readonly strict: boolean | null;
  readonly processContent: ResourceTargetReference | null;
  readonly processContentSlot: StaticCallableSlot | null;
  readonly issueRecords: readonly KernelStoreRecord[];
  readonly issues: readonly ResourceIssue[];
  readonly open: readonly ConvergenceOpen[];
}

class CustomElementConvergenceFrame {
  private readonly targetClass: ts.ClassLikeDeclarationBase | null;
  private readonly definitionExpression: ts.Expression | null;
  private readonly annotations: ReturnType<typeof readCustomElementMetadataAnnotations>;
  private readonly localPrefix: string;

  constructor(
    private readonly store: KernelStore,
    private readonly context: ResourceRecognitionContext,
    private readonly definition: CustomElementDefinitionHeader,
    private readonly observation: ResourceRecognitionObservation,
    private readonly header: ResourceDefinitionHeaderEmission,
    private readonly conventionLocals: readonly ResourceDependencyReference[],
    private readonly productHandle: ProductHandle,
    private readonly provenanceHandle: ProvenanceHandle,
    private readonly sourceTextCache: AuthoredSourceTextCache,
    private readonly publication: KernelPublicationContext | PriorBindableTargets,
  ) {
    this.targetClass = resourceTargetClassLikeNode(definition.target);
    this.definitionExpression = expressionNode(observation.definitionNode);
    this.annotations = readCustomElementMetadataAnnotations(context, this.targetClass);
    this.localPrefix = `resource-definition-converged:${header.localKey}`;
  }

  read(): CustomElementConvergenceFacts | null {
    const target = this.header.targetReference;
    const name = this.definition.name;
    const key = name == null ? null : runtimeResourceKeyForKind(this.definition.type, name);
    if (target == null || name == null || key == null) {
      return null;
    }

    const bindables = this.readBindables(target);
    const watches = this.readWatches();
    const staticAliases = readStaticAliasMetadata(this.context, this.targetClass);
    const aliases = mergeResourceAliasObservations(
      this.annotations.aliases,
      this.definition.aliases,
      staticAliases.aliases,
    );
    const captureRead = this.readCapture();
    const capture = captureRead.capture;
    const template = this.readTemplate();
    const dependencies = this.readDependencies(template);
    const containerlessRead = this.annotations.containerless == null
      ? readBooleanField(
          this.context,
          this.definitionExpression,
          this.targetClass,
          'containerless',
          'Custom element containerless metadata did not close to a boolean.',
        )
      : new ConvergenceScalarRead<boolean>(null, [], null);
    const containerless = this.annotations.containerless
      ?? containerlessRead.value
      ?? false;
    const shadowOptionsRead = this.annotations.shadowOptions == null
      ? readShadowOptions(this.context, this.definitionExpression, this.targetClass)
      : new ShadowOptionsRead(this.annotations.shadowOptions, []);
    const shadowOptions = shadowOptionsRead.options;
    const hasSlotsRead = readBooleanField(
      this.context,
      this.definitionExpression,
      this.targetClass,
      'hasSlots',
      'Custom element hasSlots metadata did not close to a boolean.',
    );
    const enhanceRead = readBooleanField(
      this.context,
      this.definitionExpression,
      this.targetClass,
      'enhance',
      'Custom element enhance metadata did not close to a boolean.',
    );
    const needsCompileRead = readBooleanField(
      this.context,
      this.definitionExpression,
      this.targetClass,
      'needsCompile',
      'Custom element needsCompile metadata did not close to a boolean.',
    );
    const strictRead = readBooleanField(
      this.context,
      this.definitionExpression,
      this.targetClass,
      'strict',
      'Custom element strict metadata did not close to a boolean.',
    );
    const strict = strictRead.value ?? (strictRead.open.length === 0 ? false : null);
    const hasSlots = hasSlotsRead.value ?? false;
    const controllerIssue = this.readControllerIssue(containerless, shadowOptions, hasSlots);
    const processContent = this.readProcessContent();
    const processContentSlot = processContent.target == null
      ? null
      : new StaticCallableSlot(`resource-definition:${this.productHandle}:process-content`);
    const decoratorIssues = this.readDecoratorIssues();
    const aliasMaterialization = materializeResourceAliases(
      this.store,
      this.context,
      `${this.localPrefix}:alias`,
      aliases,
    );

    return {
      target,
      name,
      aliasDefinitions: aliasMaterialization.definitions,
      aliasRecords: aliasMaterialization.records,
      key,
      capture,
      callableBindings: [
        ...(captureRead.callableBinding == null ? [] : [captureRead.callableBinding]),
        ...(processContentSlot == null || processContent.callableTarget == null ? [] : [
          new StaticCallableExecutionBinding(processContentSlot, processContent.callableTarget),
        ]),
      ],
      template,
      dependencies,
      bindables,
      watches,
      containerless,
      shadowOptions,
      hasSlots,
      enhance: enhanceRead.value ?? false,
      needsCompile: needsCompileRead.value ?? true,
      strict,
      processContent: processContent.target,
      processContentSlot,
      issueRecords: [
        ...(controllerIssue?.records ?? []),
        ...processContent.records,
        ...decoratorIssues.records,
      ],
      issues: [
        ...bindables.issues,
        ...watches.issues,
        ...processContent.issues,
        ...decoratorIssues.issues,
        ...(controllerIssue == null ? [] : [controllerIssue.issue]),
      ],
      open: this.readOpen(
        bindables,
        watches,
        dependencies,
        staticAliases.open,
        [
          ...captureRead.open,
          ...template.open,
          ...shadowOptionsRead.open,
          ...processContent.open,
          ...decoratorIssues.open,
          ...[containerlessRead, hasSlotsRead, enhanceRead, needsCompileRead, strictRead].flatMap((read) => read.open),
        ],
      ),
    };
  }

  private readBindables(target: ResourceTargetReference): BindableRead {
    return readBindables(
      this.store,
      this.context,
      this.local('bindable'),
      this.definitionExpression,
      this.targetClass,
      target,
      this.header.primaryIdentityHandle,
      this.provenanceHandle,
      this.publication,
    );
  }

  private readWatches(): WatchRead {
    return readWatches(
      this.store,
      this.context,
      this.local('watch'),
      this.definitionExpression,
      this.targetClass,
      this.header.primaryIdentityHandle,
      this.provenanceHandle,
      WatchDefinitionObjectWatchesPolicy.Include,
    );
  }

  private readCapture(): CustomElementCaptureRead {
    const slot = new StaticCallableSlot(`resource-definition:${this.productHandle}:capture`);
    return this.annotations.capture == null
      ? readCustomElementCapture(this.context, this.definitionExpression, this.targetClass, slot)
      : captureReadForAnnotation(this.annotations.capture, this.annotations.captureCallableTarget, slot);
  }

  /** Reacquire the closure and receiver, never the old executable target.
   * Other metadata and carrier identity require a separate renewal proof. */
  readCurrentBindings(definition: CustomElementDefinition): readonly StaticCallableExecutionBinding[] | null {
    const capture = this.readCapture();
    const content = this.readProcessContent();
    if (capture.open.length || content.open.length || content.issues.length
      || capture.capture.kind !== definition.capture.kind
      || capture.capture.predicateSlot?.key !== definition.capture.predicateSlot?.key
      || content.target?.addressHandle !== definition.processContent?.addressHandle
      || content.target?.localName !== definition.processContent?.localName) return null;
    const result: StaticCallableExecutionBinding[] = [];
    if (capture.callableBinding) result.push(capture.callableBinding);
    if (content.callableTarget) {
      if (!definition.processContentSlot) return null;
      result.push(new StaticCallableExecutionBinding(definition.processContentSlot, content.callableTarget));
    }
    return result;
  }

  private readTemplate(): TemplateDefinitionRead {
    return readCustomElementTemplate(
      this.store,
      this.context,
      this.definitionExpression,
      this.targetClass,
      this.observation,
      this.local('template'),
      this.sourceTextCache,
    );
  }

  private readDependencies(
    template: TemplateDefinitionRead,
  ): ResourceDependenciesRead {
    return mergeResourceDependencies(
      new ResourceDependenciesRead(this.annotations.dependencies, []),
      readResourceDependencies(this.context, this.definitionExpression, this.targetClass),
      template.dependencies,
      new ResourceDependenciesRead(
        template.template.moduleRole === CustomElementTemplateModuleRole.DefinitionModule
          && (this.observation.carrierKind === ResourceCarrierKind.Convention
            || this.observation.carrierKind === ResourceCarrierKind.Decorator)
          ? this.conventionLocals : [],
        [],
      ),
    );
  }

  private readControllerIssue(
    containerless: boolean,
    shadowOptions: ShadowOptionsDefinition | null,
    hasSlots: boolean,
  ): ResourceIssuePublication | null {
    return readCustomElementControllerNoShadowOnContainerlessIssue(
      this.store,
      this.context,
      this.local('controller'),
      this.definitionExpression,
      this.targetClass,
      this.header.primaryIdentityHandle,
      this.provenanceHandle,
      containerless,
      shadowOptions,
      hasSlots,
      this.annotations.shadowOptionsSourceNode,
    );
  }

  private readProcessContent(): ProcessContentRead {
    const receiver = readProcessContentType(this.context, this.definition.target);
    const definitionRead = readObjectProperty(this.context.expressionReader, this.definitionExpression, 'processContent');
    const read = definitionRead != null && definitionRead.value?.kind !== EvaluationValueKind.Undefined
      ? definitionRead
      : readProcessContentStaticMember(receiver, 'processContent')
        ?? readStaticClassPropertyValue(this.context, this.targetClass, 'processContent');
    const callableDeclaration = read?.value?.kind === EvaluationValueKind.Function ? read.value.declaration : null;
    const source = callableDeclaration == null ? null : sourceSpanAddressForNode(
      this.store,
      this.context,
      callableDeclaration.name ?? callableDeclaration,
      this.local('callable-source'),
      callableDeclaration.name == null ? SourceSpanRole.Value : SourceSpanRole.Name,
    );
    const target = readTargetFieldValue(read, 'processContent', source?.addressHandle ?? null);
    const initial = new ProcessContentRead(
      target.target, source?.records ?? [], [], target.open, processContentCallableTarget(this.context, read, receiver),
    );
    if (this.targetClass == null) {
      return initial;
    }
    // Static member initializers run before class decorators. A class annotation replaces any member annotation.
    const memberDecorators = this.readMemberProcessContentDecorators(initial, receiver);
    const classDecorators = this.readClassProcessContentDecorators(memberDecorators, receiver);
    return new ProcessContentRead(
      classDecorators.target,
      [...initial.records, ...memberDecorators.records, ...classDecorators.records],
      [...memberDecorators.issues, ...classDecorators.issues],
      [...target.open, ...memberDecorators.open, ...classDecorators.open],
      classDecorators.callableTarget,
    );
  }

  private readClassProcessContentDecorators(
    initial: ProcessContentRead,
    receiver: EvaluationRead<EvaluationClassValue> | null,
  ): ProcessContentRead {
    if (this.targetClass == null) {
      return initial;
    }
    const records: KernelStoreRecord[] = [];
    const issues: ResourceIssue[] = [];
    const open: ConvergenceOpen[] = [];
    let target = initial.target;
    let callableTarget = initial.callableTarget;
    const decorators = ts.canHaveDecorators(this.targetClass) ? ts.getDecorators(this.targetClass) ?? [] : [];
    for (let index = decorators.length - 1; index >= 0; index--) {
      const decorator = decorators[index]!;
      const call = decoratorCallNamed(decorator, 'processContent');
      if (call == null) {
        continue;
      }
      const argument = call.arguments[0] ?? null;
      if (argument == null) {
        const issue = this.publishInvalidProcessContentHook(
          `class:${index}`,
          'Class-level @processContent must provide a static function hook.',
          decorator,
          SourceSpanRole.Name,
        );
        records.push(...issue.records);
        issues.push(issue.issue);
        continue;
      }
      const hook = readProcessContentHookArgument(
        this.store,
        this.context,
        this.local(`class:${index}:hook`),
        this.targetClass,
        argument,
        receiver,
      );
      if (hook.target != null) {
        target = hook.target;
        callableTarget = hook.callableTarget;
        records.push(...hook.records);
        open.push(...hook.open);
        continue;
      }
      open.push(...hook.open);
      if (hook.issueNode != null) {
        const issue = this.publishInvalidProcessContentHook(
          `class:${index}`,
          'Class-level @processContent did not resolve to a static function hook.',
          hook.issueNode,
          SourceSpanRole.Value,
        );
        records.push(...issue.records);
        issues.push(issue.issue);
      }
    }
    return new ProcessContentRead(target, records, issues, open, callableTarget);
  }

  private readMemberProcessContentDecorators(
    initial: ProcessContentRead,
    receiver: EvaluationRead<EvaluationClassValue> | null,
  ): ProcessContentRead {
    if (this.targetClass == null) {
      return initial;
    }
    const records: KernelStoreRecord[] = [];
    const issues: ResourceIssue[] = [];
    let target = initial.target;
    let callableTarget = initial.callableTarget;
    for (const [memberIndex, member] of this.targetClass.members.entries()) {
      if (!ts.canHaveDecorators(member)) {
        continue;
      }
      for (const [decoratorIndex, decorator] of (ts.getDecorators(member) ?? []).entries()) {
        const call = decoratorCallNamed(decorator, 'processContent');
        if (call == null) {
          continue;
        }
        const localKey = `member:${memberIndex}:${decoratorIndex}`;
        if (call.arguments.length === 0 && ts.isMethodDeclaration(member) && hasStaticModifier(member)) {
          const source = sourceSpanAddressForNode(
            this.store,
            this.context,
            memberNameNode(member) ?? member,
            `${this.local(localKey)}:source`,
            SourceSpanRole.Name,
          );
          records.push(...source?.records ?? []);
          target = new ResourceTargetReference(null, source?.addressHandle ?? null, memberName(member));
          const name = memberName(member);
          callableTarget = processContentCallableTarget(
            this.context, name == null ? null : readProcessContentStaticMember(receiver, name), receiver,
          );
          continue;
        }
        const issue = this.publishInvalidProcessContentHook(
          localKey,
          '@processContent() must decorate a static method when used as a method decorator.',
          memberNameNode(member) ?? decorator,
          SourceSpanRole.Name,
        );
        records.push(...issue.records);
        issues.push(issue.issue);
      }
    }
    return new ProcessContentRead(target, records, issues, [], callableTarget);
  }

  private publishInvalidProcessContentHook(
    localSuffix: string,
    summary: string,
    node: ts.Node,
    sourceRole: SourceSpanRole,
  ): ResourceIssuePublication {
    return publishResourceIssue(
      this.store,
      this.context,
      this.local(localSuffix),
      ResourceIssuePhase.ProcessContentDecorator,
      ResourceIssueKind.InvalidProcessContentHook,
      summary,
      ResourceFrameworkErrorCode.InvalidProcessContentHook,
      node,
      sourceRole,
      this.header.primaryIdentityHandle,
      this.provenanceHandle,
    );
  }

  private readDecoratorIssues(): ResourceIssueRead {
    return readCustomElementDecoratorIssues(
      this.store,
      this.context,
      this.local('decorator'),
      this.targetClass,
      this.annotations.children,
      this.header.primaryIdentityHandle,
      this.provenanceHandle,
    );
  }

  private readOpen(
    bindables: BindableRead,
    watches: WatchRead,
    dependencies: ResourceDependenciesRead,
    aliasOpen: readonly ConvergenceOpen[],
    scalarOpen: readonly ConvergenceOpen[],
  ): readonly ConvergenceOpen[] {
    return [
      ...this.annotations.open,
      ...aliasOpen,
      ...scalarOpen,
      ...bindables.open,
      ...watches.open,
      ...dependencies.open,
      ...openIfPresent(this.context, this.definitionExpression, this.targetClass, 'instructions', 'Custom element instructions are present before template lowering is modeled.', [OpenSeamReasonKind.FeatureNotYetModeled]),
      ...openIfPresent(this.context, this.definitionExpression, this.targetClass, 'surrogates', 'Custom element surrogates are present before surrogate lowering is modeled.', [OpenSeamReasonKind.FeatureNotYetModeled]),
    ];
  }

  private local(segment: string): string {
    return `${this.localPrefix}:${segment}`;
  }
}

function materializeResourceAliases(
  store: KernelStore,
  context: ResourceRecognitionContext,
  local: string,
  aliases: readonly ResourceAliasObservation[],
): ResourceAliasMaterialization {
  const definitions: ResourceAliasDefinition[] = [];
  const records: KernelStoreRecord[] = [];
  aliases.forEach((alias, index) => {
    const source = sourceSpanEvidenceForNode(
      store,
      context,
      alias.node,
      `${local}:${index}`,
      SourceSpanRole.Name,
    );
    definitions.push(new ResourceAliasDefinition(
      alias.name,
      source?.addressHandle ?? null,
      source?.provenanceHandle ?? null,
    ));
    records.push(...(source?.records ?? []));
  });
  return new ResourceAliasMaterialization(definitions, records);
}

function emptyResourceAliasClaims(): ResourceAliasClaimsEmission {
  return new ResourceAliasClaimsEmission([], []);
}

function aliasableResourceHeader(
  headerDefinition: ResourceDefinitionHeader,
): AliasableResourceDefinitionHeader | null {
  if (
    headerDefinition instanceof CustomElementDefinitionHeader
    || headerDefinition instanceof CustomAttributeDefinitionHeader
    || headerDefinition instanceof TemplateControllerDefinitionHeader
    || headerDefinition instanceof ValueConverterDefinitionHeader
    || headerDefinition instanceof BindingBehaviorDefinitionHeader
    || headerDefinition instanceof BindingCommandDefinitionHeader
  ) {
    return headerDefinition;
  }
  return null;
}

function aliasesForDefinition(
  definition: FullResourceDefinition,
): readonly ResourceAliasDefinition[] | null {
  return 'aliases' in definition ? definition.aliases : null;
}

function newAliasNames(
  headerAliases: readonly ResourceAliasObservation[],
  aliases: readonly ResourceAliasDefinition[],
): readonly string[] {
  const seenHeaderAliases = new Set(headerAliases.map((alias) => alias.name));
  return aliases
    .map((alias) => alias.name)
    .filter((alias) => !seenHeaderAliases.has(alias));
}

/** Turns recognized resource headers and source metadata into compiler-consumable definition products. */
export class ResourceDefinitionConverger {
  constructor(
    /** Store that owns stable handles and committed upstream records. */
    readonly store: KernelStore,
    private readonly sourceTextCache: AuthoredSourceTextCache,
    /** Immediate or staged owner of the complete convergence publication. */
    private readonly publication: KernelPublicationContext,
  ) {}

  converge(
    context: ResourceRecognitionContext,
    observations: readonly ResourceRecognitionObservation[],
    headerEmission: ResourceRecognitionKernelEmission,
  ): ResourceDefinitionConvergenceEmission {
    const records: KernelStoreRecord[] = [];
    const definitions: FullResourceDefinition[] = [];
    const issues: ResourceIssue[] = [];
    const callableBindings: StaticCallableExecutionBinding[] = [];

    const conventionLocals = readConventionLocalDependencies(context, observations, headerEmission.definitions);
    for (const header of headerEmission.definitions) {
      const observation = observations[header.observationIndex] ?? null;
      if (observation?.definition == null) {
        continue;
      }
      const product = this.recordsForDefinition(context, observation, header, conventionLocals);
      records.push(...product.records);
      issues.push(...product.issues);
      callableBindings.push(...product.callableBindings);
      if (product.definition != null) {
        definitions.push(product.definition);
      }
    }

    this.publication.publish(new KernelPublicationPlan(
      new KernelStoreBatch(records, `resource-definition-convergence:${context.moduleKey}`),
      [
        ...definitions.flatMap((definition) => definition.productHandle == null
          ? []
          : [publishProductDetail(ResourceProductDetails.Definition, definition.productHandle, definition)]),
        ...issues.map((issue) => publishProductDetail(ResourceProductDetails.Issue, issue.productHandle, issue)),
      ],
    ));

    return new ResourceDefinitionConvergenceEmission(
      definitions,
      issues,
      records,
      new StaticCallableExecutionBindings(callableBindings),
    );
  }

  /** Resolve only executable slots for a previously converged carrier.
   * Does not read or publish a kernel detail or re-run bindable projection. */
  readCurrentBindings(
    context: ResourceRecognitionContext,
    observation: ResourceRecognitionObservation,
    header: ResourceDefinitionHeaderEmission,
    definition: CustomElementDefinition,
  ): readonly StaticCallableExecutionBinding[] | null {
    if (!(observation.definition instanceof CustomElementDefinitionHeader)
      || !definition.productHandle || observation.sourceNode.getSourceFile() !== context.sourceFile) return null;
    return new CustomElementConvergenceFrame(
      this.store, context, observation.definition, observation, header, [], definition.productHandle,
      this.store.handles.provenance(`resource-definition-convergence:${header.localKey}`),
      this.sourceTextCache, this.publication,
    ).readCurrentBindings(definition);
  }

  /** Re-run metadata on the current reader in the ordinary header order.
   * Bindables keep exact type projections only after identical target recognition.
   * Do not consult a committed kernel in place of current child inputs. */
  verifyActiveDefinitions(
    context: ResourceRecognitionContext,
    observations: readonly ResourceRecognitionObservation[],
    emission: ResourceRecognitionKernelEmission,
    prior: ResourceDefinitionConvergenceEmission,
  ): boolean {
    if (prior.issues.length || prior.definitions.length !== emission.definitions.length) return false;
    const locals = readConventionLocalDependencies(context, observations, emission.definitions);
    const records: KernelStoreRecord[] = [];
    for (const [index, header] of emission.definitions.entries()) {
      const observation = observations[header.observationIndex];
      const expected = prior.definitions[index]!;
      if (!observation?.definition || expected.productHandle !== this.store.handles.product(
        `resource-definition-converged:${header.localKey}`,
      )) return false;
      const provenance = emission.records.find(record => record.handle === header.provenanceHandle);
      if (!(provenance instanceof ProvenanceRecord)) return false;
      const source = this.recordsForConvergenceSource(observation, header, provenance.evidenceHandles);
      const result = this.convergeDefinition(context, observation, header, expected.productHandle,
        source.provenanceHandle, locals, { bindables: 'bindables' in expected ? expected.bindables : [] });
      if (!result || result.callableBindings.length || result.issues.length
        || !isDeepStrictEqual(resourceDefinitionComparisonRevisionParts(result.definition),
          resourceDefinitionComparisonRevisionParts(expected))) return false;
      records.push(...this.convergenceProductForDefinition(context, observation.definition, header, source, result).records);
    }
    return isDeepStrictEqual(records, prior.records);
  }

  private recordsForDefinition(
    context: ResourceRecognitionContext,
    observation: ResourceRecognitionObservation,
    header: ResourceDefinitionHeaderEmission,
    conventionLocals: readonly ResourceDependencyReference[],
  ): ResourceDefinitionConvergenceProduct {
    if (observation.definition == null) {
      return new ResourceDefinitionConvergenceProduct([], null);
    }
    const definitionProductHandle = this.store.handles.product(`resource-definition-converged:${header.localKey}`);
    if (this.publication.read(definitionProductHandle) != null) {
      return new ResourceDefinitionConvergenceProduct([], null);
    }

    const source = this.recordsForConvergenceSource(observation, header);
    const converged = this.convergeDefinition(context, observation, header, definitionProductHandle, source.provenanceHandle, conventionLocals);
    if (converged == null) {
      return new ResourceDefinitionConvergenceProduct([], null);
    }
    return this.convergenceProductForDefinition(context, observation.definition, header, source, converged);
  }

  private convergenceProductForDefinition(
    context: ResourceRecognitionContext,
    sourceDefinition: ResourceDefinitionHeader,
    header: ResourceDefinitionHeaderEmission,
    source: ConvergenceSourceSet,
    converged: ConvergedResourceDefinition,
  ): ResourceDefinitionConvergenceProduct {
    const definition = converged.definition;
    const aliasClaims = this.recordsForNewAliasClaims(sourceDefinition, definition, header, source.provenanceHandle);
    const convergenceClaim = this.convergenceClaimForDefinition(header, definition, source);
    const openSeams = this.recordsForOpenSeams(context, header, converged.open);
    const records = [
      ...source.records,
      ...converged.records,
      ...aliasClaims.records,
      convergenceClaim,
      ...openSeams.records,
      ...this.recordsForDefinitionEnvelope(header, definition, source, [
        convergenceClaim.handle,
        ...aliasClaims.claimHandles,
      ], openSeams.handles),
    ];
    return new ResourceDefinitionConvergenceProduct(
      records,
      definition,
      converged.issues,
      converged.callableBindings,
    );
  }

  private convergenceClaimForDefinition(
    header: ResourceDefinitionHeaderEmission,
    definition: FullResourceDefinition,
    source: ConvergenceSourceSet,
  ): SemanticClaim {
    return new SemanticClaim(
      this.store.handles.claim(`resource-definition-convergence:${header.localKey}:converges`),
      header.productHandle,
      KernelVocabulary.Resource.ConvergesToDefinition.key,
      definition.productHandle!,
      source.provenanceHandle,
    );
  }

  private recordsForDefinitionEnvelope(
    header: ResourceDefinitionHeaderEmission,
    definition: FullResourceDefinition,
    source: ConvergenceSourceSet,
    claimHandles: readonly ClaimHandle[],
    openSeamHandles: readonly OpenSeamHandle[],
  ): readonly KernelStoreRecord[] {
    return [
      new MaterializedProduct(
        definition.productHandle!,
        KernelVocabulary.Resource.Definition.key,
        header.primaryIdentityHandle,
        header.sourceAddressHandle,
        source.provenanceHandle,
      ),
      new MaterializationRecord(
        this.store.handles.materialization(`resource-definition-convergence:${header.localKey}`),
        header.primaryIdentityHandle ?? header.sourceAddressHandle,
        [definition.productHandle!],
        claimHandles,
        openSeamHandles,
      ),
    ];
  }

  private recordsForConvergenceSource(
    observation: ResourceRecognitionObservation,
    header: ResourceDefinitionHeaderEmission,
    previousEvidence?: readonly EvidenceHandle[],
  ): ConvergenceSourceSet {
    const local = `resource-definition-convergence:${header.localKey}`;
    const evidenceHandle = this.store.handles.evidence(local);
    const provenanceHandle = this.store.handles.provenance(local);
    const records: KernelStoreRecord[] = [
      new EvidenceRecord(
        evidenceHandle,
        EvidenceKind.SemanticObservation,
        [EvidenceRole.Declaration, EvidenceRole.TransformInput],
        `Resource definition convergence for ${observation.definition?.type ?? 'unknown resource'}.`,
        header.sourceAddressHandle,
      ),
      new ProvenanceRecord(
        provenanceHandle,
        [evidenceHandle, ...(previousEvidence ?? this.evidenceHandlesForProvenance(header.provenanceHandle))],
      ),
    ];
    return new ConvergenceSourceSet(records, provenanceHandle);
  }

  private evidenceHandlesForProvenance(provenanceHandle: ProvenanceHandle): readonly EvidenceHandle[] {
    const provenance = this.publication.read(provenanceHandle);
    return provenance instanceof ProvenanceRecord ? provenance.evidenceHandles : [];
  }

  private convergeDefinition(
    context: ResourceRecognitionContext,
    observation: ResourceRecognitionObservation,
    header: ResourceDefinitionHeaderEmission,
    productHandle: ProductHandle,
    provenanceHandle: ProvenanceHandle,
    conventionLocals: readonly ResourceDependencyReference[],
    targets?: PriorBindableTargets,
  ): ConvergedResourceDefinition | null {
    const definition = observation.definition;
    if (definition == null) {
      return null;
    }
    switch (definition.type) {
      case ResourceDefinitionKind.CustomElement:
        return this.convergeCustomElement(context, definition, observation, header, productHandle, provenanceHandle, conventionLocals, targets);
      case ResourceDefinitionKind.CustomAttribute:
      case ResourceDefinitionKind.TemplateController:
        return this.convergeCustomAttribute(context, definition, observation, header, productHandle, provenanceHandle, targets);
      case ResourceDefinitionKind.ValueConverter:
      case ResourceDefinitionKind.BindingBehavior:
      case ResourceDefinitionKind.BindingCommand:
        return this.convergeThinNamedResource(context, definition, observation, header, productHandle, provenanceHandle);
      case ResourceDefinitionKind.AttributePattern:
        return this.convergeAttributePattern(definition, observation, header, productHandle, provenanceHandle);
    }
  }

  private convergeCustomElement(
    context: ResourceRecognitionContext,
    definition: CustomElementDefinitionHeader,
    observation: ResourceRecognitionObservation,
    header: ResourceDefinitionHeaderEmission,
    productHandle: ProductHandle,
    provenanceHandle: ProvenanceHandle,
    conventionLocals: readonly ResourceDependencyReference[],
    targets?: PriorBindableTargets,
  ): ConvergedResourceDefinition | null {
    const facts = new CustomElementConvergenceFrame(
      this.store,
      context,
      definition,
      observation,
      header,
      conventionLocals,
      productHandle,
      provenanceHandle,
      this.sourceTextCache,
      targets ?? this.publication,
    ).read();
    if (facts == null) {
      return null;
    }

    const nameSource = this.nameSourceForDefinition(context, definition, header);
    return new ConvergedResourceDefinition(
      this.createCustomElementDefinition(productHandle, header, observation, facts, nameSource?.addressHandle ?? null),
      facts.open,
      [
        ...(nameSource?.records ?? []),
        ...facts.aliasRecords,
        ...facts.template.records,
        ...facts.bindables.records,
        ...facts.watches.records,
        ...facts.issueRecords,
      ],
      facts.issues,
      facts.callableBindings,
    );
  }

  private createCustomElementDefinition(
    productHandle: ProductHandle,
    header: ResourceDefinitionHeaderEmission,
    observation: ResourceRecognitionObservation,
    facts: CustomElementConvergenceFacts,
    nameSourceAddressHandle: AddressHandle | null,
  ): CustomElementDefinition {
    return new CustomElementDefinition(
      productHandle,
      header.primaryIdentityHandle,
      header.sourceAddressHandle,
      facts.target,
      facts.name,
      facts.aliasDefinitions,
      facts.key,
      facts.capture,
      facts.template.template,
      [],
      facts.dependencies.dependencies,
      null,
      facts.needsCompile,
      [],
      facts.bindables.bindables,
      facts.containerless,
      facts.shadowOptions,
      facts.hasSlots,
      facts.enhance,
      facts.watches.watches,
      facts.strict,
      facts.processContent,
      [this.customElementContribution(observation, facts)],
      [],
      nameSourceAddressHandle,
      facts.processContentSlot,
    );
  }

  private customElementContribution(
    observation: ResourceRecognitionObservation,
    facts: CustomElementConvergenceFacts,
  ): CustomElementDefinitionContribution {
    return new CustomElementDefinitionContribution(
      namedResourceContributionKindForCarrier(observation.carrierKind),
      facts.target,
      facts.name,
      facts.aliasDefinitions,
      facts.key,
      facts.capture,
      facts.template.template,
      [],
      facts.dependencies.dependencies,
      null,
      facts.needsCompile,
      [],
      facts.bindables.contributions,
      facts.containerless,
      facts.shadowOptions,
      facts.hasSlots,
      facts.enhance,
      facts.watches.contributions,
      facts.strict,
      facts.processContent,
      [],
      facts.processContentSlot,
    );
  }

  private convergeCustomAttribute(
    context: ResourceRecognitionContext,
    definition: CustomAttributeDefinitionHeader | TemplateControllerDefinitionHeader,
    observation: ResourceRecognitionObservation,
    header: ResourceDefinitionHeaderEmission,
    productHandle: ProductHandle,
    provenanceHandle: ProvenanceHandle,
    targets?: PriorBindableTargets,
  ): ConvergedResourceDefinition | null {
    const target = header.targetReference;
    const name = definition.name;
    const key = name == null ? null : runtimeResourceKeyForKind(definition.type, name);
    if (target == null || name == null || key == null) {
      return null;
    }

    const targetClass = resourceTargetClassLikeNode(definition.target);
    const definitionExpression = expressionNode(observation.definitionNode);
    const annotations = readAliasMetadataAnnotations(context, targetClass);
    const staticAliases = readStaticAliasMetadata(context, targetClass);
    const bindables = readBindables(
      this.store,
      context,
      `resource-definition-converged:${header.localKey}:bindable`,
      definitionExpression,
      targetClass,
      target,
      header.primaryIdentityHandle,
      provenanceHandle,
      targets ?? this.publication,
    );
    const watches = readWatches(
      this.store,
      context,
      `resource-definition-converged:${header.localKey}:watch`,
      definitionExpression,
      targetClass,
      header.primaryIdentityHandle,
      provenanceHandle,
      WatchDefinitionObjectWatchesPolicy.Ignore,
    );
    const aliases = materializeResourceAliases(
      this.store,
      context,
      `resource-definition-converged:${header.localKey}:alias`,
      mergeResourceAliasObservations(
        annotations.aliases,
        definition.aliases,
        staticAliases.aliases,
      ),
    );
    const isTemplateControllerRead = definition.type === ResourceDefinitionKind.TemplateController
      ? new ConvergenceScalarRead<boolean>(true, [], null)
      : readBooleanField(
          context,
          definitionExpression,
          targetClass,
          'isTemplateController',
          'Custom attribute isTemplateController metadata did not close to a boolean.',
        );
    const noMultiBindingsRead = readBooleanField(
      context,
      definitionExpression,
      targetClass,
      'noMultiBindings',
      'Custom attribute noMultiBindings metadata did not close to a boolean.',
    );
    const defaultPropertyRead = readStringField(
      context,
      definitionExpression,
      targetClass,
      'defaultProperty',
      'Custom attribute defaultProperty metadata did not close to a string.',
    );
    const containerStrategyRead = readContainerStrategy(context, definitionExpression, targetClass);
    const isTemplateController = definition.type === ResourceDefinitionKind.TemplateController
      || isTemplateControllerRead.value === true;
    const linkTargetRead = isTemplateController
      ? readTemplateControllerLinkTarget(context, definitionExpression, targetClass, observation.sourceNode)
      : null;
    const noMultiBindings = noMultiBindingsRead.value ?? false;
    const defaultProperty = defaultPropertyRead.value ?? 'value';
    // A computed option can identify the primary binding without supplying a
    // locally editable token. Never rewrite a shared config, spread or branch.
    const option = defaultPropertyRead.sourceNode;
    const literal = defaultPropertyRead.open.length === 0 && definitionExpression != null && option != null
      && ts.isPropertyAssignment(option) && option.parent === unwrapExpression(definitionExpression)
      ? unwrapExpression(option.initializer) : null;
    const primarySource = literal != null && ts.isStringLiteralLike(literal) && literal.text === defaultPropertyRead.value
      ? sourceSpanEvidenceForNode(this.store, context, literal,
          `resource-definition-converged:${header.localKey}:defaultProperty`, SourceSpanRole.Name)
      : null;
    const primaryProvenance = primarySource == null ? [] : [new FieldProvenance('defaultProperty', primarySource.provenanceHandle)];
    const containerStrategy = containerStrategyRead.value ?? CustomAttributeContainerStrategy.Reuse;
    const dependencies = readResourceDependencies(context, definitionExpression, targetClass);
    const open = [
      ...annotations.open,
      ...staticAliases.open,
      ...bindables.open,
      ...watches.open,
      ...dependencies.open,
      ...isTemplateControllerRead.open,
      ...noMultiBindingsRead.open,
      ...defaultPropertyRead.open,
      ...containerStrategyRead.open,
    ];
    const nameSource = this.nameSourceForDefinition(context, definition, header);
    return new ConvergedResourceDefinition(
      new CustomAttributeDefinition(
        productHandle,
        header.primaryIdentityHandle,
        header.sourceAddressHandle,
        target,
        name,
        aliases.definitions,
        key,
        isTemplateController,
        bindables.bindables,
        noMultiBindings,
        watches.watches,
        dependencies.dependencies,
        containerStrategy,
        defaultProperty,
        [
          new CustomAttributeDefinitionContribution(
            namedResourceContributionKindForCarrier(observation.carrierKind),
            target,
            name,
            aliases.definitions,
            key,
            isTemplateController,
            bindables.contributions,
            noMultiBindings,
            watches.contributions,
            dependencies.dependencies,
            containerStrategy,
            defaultProperty,
            primaryProvenance,
            linkTargetRead?.value ?? null,
          ),
        ],
        primaryProvenance,
        nameSource?.addressHandle ?? null,
        linkTargetRead?.value ?? null,
        (linkTargetRead?.open.length ?? 0) > 0,
        primarySource?.addressHandle ?? null,
        defaultPropertyRead.open.length > 0,
      ),
      open,
      [...(nameSource?.records ?? []), ...(primarySource?.records ?? []), ...aliases.records, ...bindables.records, ...watches.records],
      [...bindables.issues, ...watches.issues],
    );
  }

  private convergeThinNamedResource(
    context: ResourceRecognitionContext,
    definition: NamedResourceDefinitionHeader,
    observation: ResourceRecognitionObservation,
    header: ResourceDefinitionHeaderEmission,
    productHandle: ProductHandle,
    _provenanceHandle: ProvenanceHandle,
  ): ConvergedResourceDefinition | null {
    if (
      !(definition instanceof ValueConverterDefinitionHeader)
      && !(definition instanceof BindingBehaviorDefinitionHeader)
      && !(definition instanceof BindingCommandDefinitionHeader)
    ) {
      return null;
    }

    const target = header.targetReference;
    const name = definition.name;
    const key = name == null ? null : runtimeResourceKeyForKind(definition.type, name);
    if (target == null || name == null || key == null) {
      return null;
    }

    const targetClass = resourceTargetClassLikeNode(definition.target);
    const annotations = readAliasMetadataAnnotations(context, targetClass);
    const staticAliases = readStaticAliasMetadata(context, targetClass);
    const aliases = materializeResourceAliases(
      this.store,
      context,
      `resource-definition-converged:${header.localKey}:alias`,
      mergeResourceAliasObservations(
        annotations.aliases,
        definition.aliases,
        staticAliases.aliases,
      ),
    );
    const nameSource = this.nameSourceForDefinition(context, definition, header);
    switch (definition.type) {
      case ResourceDefinitionKind.ValueConverter: {
        return new ConvergedResourceDefinition(
          new ValueConverterDefinition(
            productHandle,
            header.primaryIdentityHandle,
            header.sourceAddressHandle,
            target,
            name,
            aliases.definitions,
            key,
            [new ValueConverterDefinitionContribution(namedResourceContributionKindForCarrier(observation.carrierKind), target, name, aliases.definitions, key)],
            [],
            nameSource?.addressHandle ?? null,
          ),
          [...annotations.open, ...staticAliases.open],
          [...(nameSource?.records ?? []), ...aliases.records],
        );
      }
      case ResourceDefinitionKind.BindingBehavior: {
        return new ConvergedResourceDefinition(
          new BindingBehaviorDefinition(
            productHandle,
            header.primaryIdentityHandle,
            header.sourceAddressHandle,
            target,
            name,
            aliases.definitions,
            key,
            [new BindingBehaviorDefinitionContribution(namedResourceContributionKindForCarrier(observation.carrierKind), target, name, aliases.definitions, key)],
            [],
            nameSource?.addressHandle ?? null,
          ),
          [...annotations.open, ...staticAliases.open],
          [...(nameSource?.records ?? []), ...aliases.records],
        );
      }
      case ResourceDefinitionKind.BindingCommand: {
        return new ConvergedResourceDefinition(
          new BindingCommandDefinition(
            productHandle,
            header.primaryIdentityHandle,
            header.sourceAddressHandle,
            target,
            name,
            aliases.definitions,
            key,
            [new BindingCommandDefinitionContribution(namedResourceContributionKindForCarrier(observation.carrierKind), target, name, aliases.definitions, key)],
            [],
            nameSource?.addressHandle ?? null,
            sourceBindingCommandIgnoreAttr(targetClass),
          ),
          [...annotations.open, ...staticAliases.open],
          [...(nameSource?.records ?? []), ...aliases.records],
        );
      }
      default:
        return null;
    }
  }

  private convergeAttributePattern(
    definition: AttributePatternDefinitionHeader,
    observation: ResourceRecognitionObservation,
    header: ResourceDefinitionHeaderEmission,
    productHandle: ProductHandle,
    provenanceHandle: ProvenanceHandle,
  ): ConvergedResourceDefinition | null {
    const target = header.targetReference;
    if (target == null) {
      return null;
    }

    const entries = definition.patterns.map((pattern, index) => new AttributePatternDefinitionEntry(
      pattern.pattern,
      pattern.symbols,
      header.lookupNameSourceAddressHandles[index] ?? null,
      provenanceHandle,
    ));
    return new ConvergedResourceDefinition(
      new AttributePatternDefinition(
        productHandle,
        header.primaryIdentityHandle,
        header.sourceAddressHandle,
        target,
        entries,
        [new AttributePatternDefinitionContribution(
          attributePatternContributionKindForCarrier(observation.carrierKind),
          target,
          entries,
        )],
      ),
      [],
    );
  }

  private recordsForNewAliasClaims(
    headerDefinition: ResourceDefinitionHeader,
    definition: FullResourceDefinition,
    header: ResourceDefinitionHeaderEmission,
    provenanceHandle: ProvenanceHandle,
  ): ResourceAliasClaimsEmission {
    const aliasHeader = aliasableResourceHeader(headerDefinition);
    const aliases = aliasesForDefinition(definition);
    const primaryIdentityHandle = header.primaryIdentityHandle;
    if (aliasHeader == null || aliases == null || primaryIdentityHandle == null) {
      return emptyResourceAliasClaims();
    }

    const emissions = newAliasNames(aliasHeader.aliases, aliases).map((alias, index) =>
      this.recordsForNewAliasClaim(alias, index, aliasHeader, header, primaryIdentityHandle, provenanceHandle)
    );
    return new ResourceAliasClaimsEmission(
      emissions.flatMap((emission) => emission.records),
      emissions.map((emission) => emission.claimHandle),
    );
  }

  private nameSourceForDefinition(
    context: ResourceRecognitionContext,
    definition: NamedResourceDefinitionHeader,
    header: ResourceDefinitionHeaderEmission,
  ): ReturnType<typeof sourceSpanAddressForNode> {
    return sourceSpanAddressForNode(
      this.store,
      context,
      definition.nameSourceNode,
      `resource-definition-converged:${header.localKey}:name`,
      SourceSpanRole.Name,
    );
  }

  private recordsForNewAliasClaim(
    alias: string,
    index: number,
    headerDefinition: AliasableResourceDefinitionHeader,
    header: ResourceDefinitionHeaderEmission,
    primaryIdentityHandle: IdentityHandle,
    provenanceHandle: ProvenanceHandle,
  ): ResourceAliasClaimEmission {
    const aliasIdentityHandle = this.store.handles.identity(`resource-definition-converged:${header.localKey}:alias:${alias}:${index}`);
    const aliasClaimHandle = this.store.handles.claim(`resource-definition-converged:${header.localKey}:alias:${index}`);
    return new ResourceAliasClaimEmission(
      [
        new AureliaResourceIdentity(
          aliasIdentityHandle,
          toAureliaResourceDeclarationKind(headerDefinition.type),
          alias,
          header.targetReference?.identityHandle ?? null,
        ),
        new SemanticClaim(
          aliasClaimHandle,
          aliasIdentityHandle,
          KernelVocabulary.Resource.AliasOf.key,
          primaryIdentityHandle,
          provenanceHandle,
        ),
      ],
      aliasClaimHandle,
    );
  }

  private recordsForOpenSeams(
    context: ResourceRecognitionContext,
    header: ResourceDefinitionHeaderEmission,
    opens: readonly ConvergenceOpen[],
  ): {
    readonly records: readonly KernelStoreRecord[];
    readonly handles: readonly OpenSeamHandle[];
  } {
    const records: KernelStoreRecord[] = [];
    const handles: OpenSeamHandle[] = [];
    opens.forEach((open, index) => {
      const emission = this.recordsForOpenSeam(context, header, open, index);
      if (emission == null) {
        return;
      }
      records.push(...emission.records);
      handles.push(emission.handle);
    });
    return { records, handles };
  }

  private recordsForOpenSeam(
    context: ResourceRecognitionContext,
    header: ResourceDefinitionHeaderEmission,
    open: ConvergenceOpen,
    index: number,
  ): {
    readonly records: readonly KernelStoreRecord[];
    readonly handle: OpenSeamHandle;
  } | null {
    const sourceFileAddressHandle = sourceFileAddressHandleForNode(context, open.node);
    const sourceFile = open.node.getSourceFile();
    const span = sourceFileAddressHandle == null
      ? null
      : sourceSpanRangeForNode(sourceFile, open.node);
    const local = `resource-definition-converged:${header.localKey}:open:${index}`;
    if (sourceFileAddressHandle == null || span == null) {
      return this.recordsForUnlocatedOpenSeam(local, open);
    }
    return recordsForSourceOpenSeam(this.store, {
      localKey: local,
      openKind: KernelVocabulary.Resource.OpenDefinitionField.key,
      summary: open.summary,
      sourceFileAddressHandle,
      start: span.start,
      end: span.end,
      evidenceRoles: [EvidenceRole.Diagnostic],
      reasonKinds: open.reasonKinds,
    });
  }

  private recordsForUnlocatedOpenSeam(
    local: string,
    open: ConvergenceOpen,
  ): {
    readonly records: readonly KernelStoreRecord[];
    readonly handle: OpenSeamHandle;
  } {
    const evidenceHandle = this.store.handles.evidence(local);
    const openSeamHandle = this.store.handles.openSeam(local);
    return {
      records: [
        new EvidenceRecord(
          evidenceHandle,
          EvidenceKind.SemanticObservation,
          [EvidenceRole.Diagnostic],
          open.summary,
          null,
        ),
        new OpenSeam(
          openSeamHandle,
          KernelVocabulary.Resource.OpenDefinitionField.key,
          open.summary,
          null,
          evidenceHandle,
          open.reasonKinds,
        ),
      ],
      handle: openSeamHandle,
    };
  }
}

function expressionNode(node: ts.Node | null): ts.Expression | null {
  return node != null && ts.isExpression(node) ? node : null;
}

function readCustomElementCapture(
  context: ResourceRecognitionContext,
  definitionExpression: ts.Expression | null,
  targetClass: ts.ClassLikeDeclarationBase | null,
  predicateSlot: StaticCallableSlot,
): CustomElementCaptureRead {
  const read = readFieldValue(context, definitionExpression, targetClass, 'capture');
  if (read == null) {
    return new CustomElementCaptureRead(
      new CustomElementCaptureDefinition(CustomElementCaptureKind.None),
      null,
      [],
    );
  }
  const value = read?.value;
  if (value == null) {
    return new CustomElementCaptureRead(
      new CustomElementCaptureDefinition(CustomElementCaptureKind.Open),
      null,
      convergenceOpenForRejectedReadShape(
        'Custom element capture metadata evaluation did not produce a value.',
        read,
        [OpenSeamReasonKind.ResourceDefinitionFieldOpen],
      ),
    );
  }
  if (value.kind === EvaluationValueKind.Undefined
    || value.kind === EvaluationValueKind.Null
    || (value.kind === EvaluationValueKind.Boolean && !value.value)) {
    return new CustomElementCaptureRead(
      new CustomElementCaptureDefinition(CustomElementCaptureKind.None),
      null,
      convergenceOpenForReadPressure('Custom element capture metadata evaluation remained open.', read),
    );
  }
  if (value.kind === EvaluationValueKind.Boolean && value.value) {
    return new CustomElementCaptureRead(
      new CustomElementCaptureDefinition(CustomElementCaptureKind.All),
      null,
      convergenceOpenForReadPressure('Custom element capture metadata evaluation remained open.', read),
    );
  }
  if (value.kind === EvaluationValueKind.Function) {
    return new CustomElementCaptureRead(
      new CustomElementCaptureDefinition(
        CustomElementCaptureKind.Predicate,
        targetReferenceForFunction(value, null),
        predicateSlot,
      ),
      new StaticCallableExecutionBinding(
        predicateSlot,
        new StaticCallableTarget(
          value,
          context.evaluation.policy,
          context.evaluation.runtimeHost,
          read.openSeams,
        ),
      ),
      convergenceOpenForReadPressure('Custom element capture metadata evaluation remained open.', read),
    );
  }
  return new CustomElementCaptureRead(
    new CustomElementCaptureDefinition(CustomElementCaptureKind.Open),
    null,
    convergenceOpenForRejectedReadShape(
      'Custom element capture metadata did not close to a boolean or predicate.',
      read,
      [OpenSeamReasonKind.ResourceDefinitionFieldOpen],
    ),
  );
}

function captureReadForAnnotation(
  capture: CustomElementCaptureDefinition,
  callableTarget: StaticCallableTarget | null,
  predicateSlot: StaticCallableSlot,
): CustomElementCaptureRead {
  if (capture.kind !== CustomElementCaptureKind.Predicate) {
    return new CustomElementCaptureRead(capture, null, []);
  }
  return new CustomElementCaptureRead(
    new CustomElementCaptureDefinition(
      CustomElementCaptureKind.Predicate,
      capture.predicateTarget,
      predicateSlot,
    ),
    callableTarget == null
      ? null
      : new StaticCallableExecutionBinding(predicateSlot, callableTarget),
    [],
  );
}

function readCustomElementTemplate(
  store: KernelStore,
  context: ResourceRecognitionContext,
  definitionExpression: ts.Expression | null,
  targetClass: ts.ClassLikeDeclarationBase | null,
  observation: ResourceRecognitionObservation,
  local: string,
  sourceTextCache: AuthoredSourceTextCache,
): TemplateDefinitionRead {
  const definitionRead = readObjectProperty(context.expressionReader, definitionExpression, 'template');
  if (definitionRead != null && definitionRead.value?.kind !== EvaluationValueKind.Undefined) {
    return readTemplateField(
      store,
      context,
      definitionRead,
      CustomElementTemplateModuleRole.TemplateValue,
      local,
      sourceTextCache,
    );
  }

  if (
    definitionRead == null
    && conventionalTemplateIsEligible(observation, definitionExpression)
  ) {
    const conventional = readConventionalHtmlTemplate(
      store,
      context,
      targetClass,
      observation,
      local,
      sourceTextCache,
    );
    if (conventional != null) return conventional;
  }

  const staticRead = readStaticClassPropertyValue(context, targetClass, 'template');
  if (staticRead != null && staticRead.value?.kind !== EvaluationValueKind.Undefined) {
    return readTemplateField(
      store,
      context,
      staticRead,
      CustomElementTemplateModuleRole.TemplateValue,
      local,
      sourceTextCache,
    );
  }
  return new TemplateDefinitionRead(
    new CustomElementTemplateDefinition(
      CustomElementTemplateKind.None,
      CustomElementTemplateModuleRole.None,
    ),
  );
}

function readTemplateField(
  store: KernelStore,
  context: ResourceRecognitionContext,
  read: EvaluationRead<EvaluationValue>,
  importedRole: CustomElementTemplateModuleRole,
  local: string,
  sourceTextCache: AuthoredSourceTextCache,
): TemplateDefinitionRead {
  const admission = importedHtmlTemplateAdmission(context, read);
  const imported = admission == null
    ? null
    : readAdmittedHtmlTemplate(store, context, admission, importedRole, local, sourceTextCache);
  const pressure = convergenceOpenForReadPressure('Custom element template metadata evaluation remained open.', read);
  if (imported != null) {
    return new TemplateDefinitionRead(
      imported.template,
      imported.records,
      imported.dependencies,
      [...imported.open, ...pressure],
    );
  }

  const value = read.value;
  if (value == null) {
    return new TemplateDefinitionRead(
      new CustomElementTemplateDefinition(
        CustomElementTemplateKind.Open,
        CustomElementTemplateModuleRole.Open,
      ),
      [],
      new ResourceDependenciesRead([], []),
      convergenceOpenForRejectedReadShape(
        'Custom element template metadata evaluation did not produce a value.',
        read,
        [OpenSeamReasonKind.ResourceDefinitionFieldOpen],
      ),
    );
  }
  if (value.kind === EvaluationValueKind.Null) {
    return new TemplateDefinitionRead(
      new CustomElementTemplateDefinition(
        CustomElementTemplateKind.None,
        CustomElementTemplateModuleRole.None,
      ),
      [],
      new ResourceDependenciesRead([], []),
      pressure,
    );
  }
  if (value.kind === EvaluationValueKind.String) {
    // Identifier, import, and property reads retain the value's producing literal. The
    // field-read node identifies the consumer, not necessarily the authored markup.
    const sourceNode = value.node;
    const sourceContext = sourceNode == null ? null : context.readAdmittedNodeContext(sourceNode);
    const authoredSource = sourceContext == null ? null : sourceTextCache.read(sourceContext.sourceFile.fileName);
    const source = sourceContext == null
      || authoredSource?.text !== sourceContext.sourceFile.text
      || sourceNode == null
      || !ts.isStringLiteralLike(sourceNode)
      || sourceNode.text !== value.value
      ? null
      : templateMarkupSourceAddress(store, sourceContext, sourceNode, value.value, local);
    return new TemplateDefinitionRead(
      new CustomElementTemplateDefinition(
        source == null ? CustomElementTemplateKind.Open : CustomElementTemplateKind.Markup,
        source == null ? CustomElementTemplateModuleRole.Open : CustomElementTemplateModuleRole.InlineValue,
        source == null ? null : value.value,
        source?.addressHandle ?? null,
        source?.sourceMap ?? null,
        source == null ? null : authoredSource!.contentRevision,
      ),
      source?.records ?? [],
      new ResourceDependenciesRead([], []),
      source == null
        ? [
            ...pressure,
            ...convergenceOpenForRejectedReadShape(
              'Custom element template string has no exact authored inline source.',
              read,
              [OpenSeamReasonKind.ResourceDefinitionFieldOpen],
            ),
          ]
        : pressure,
    );
  }
  return new TemplateDefinitionRead(
    new CustomElementTemplateDefinition(
      CustomElementTemplateKind.Open,
      CustomElementTemplateModuleRole.Open,
    ),
    [],
    new ResourceDependenciesRead([], []),
    convergenceOpenForRejectedReadShape(
      'Custom element template metadata did not close to markup or an imported template.',
      read,
      [OpenSeamReasonKind.ResourceDefinitionFieldOpen],
    ),
  );
}

function conventionalTemplateIsEligible(
  observation: ResourceRecognitionObservation,
  definitionExpression: ts.Expression | null,
): boolean {
  if (observation.carrierKind === ResourceCarrierKind.Convention) return true;
  if (observation.carrierKind === ResourceCarrierKind.StaticAu) {
    return definitionExpression != null && ts.isObjectLiteralExpression(definitionExpression);
  }
  return observation.carrierKind === ResourceCarrierKind.Decorator
    && definitionExpression != null
    && ts.isStringLiteral(definitionExpression);
}
function readConventionalHtmlTemplate(
  store: KernelStore,
  context: ResourceRecognitionContext,
  targetClass: ts.ClassLikeDeclarationBase | null,
  observation: ResourceRecognitionObservation,
  local: string,
  sourceTextCache: AuthoredSourceTextCache,
): TemplateDefinitionRead | null {
  if (
    targetClass == null
    || (
      observation.carrierKind !== ResourceCarrierKind.Convention
      && observation.carrierKind !== ResourceCarrierKind.Decorator
      && observation.carrierKind !== ResourceCarrierKind.StaticAu
    )
  ) {
    return null;
  }
  const admission = readConventionalTemplateAdmission(context, targetClass);
  // A name-only decorator or static definition registers a class, but only an active
  // convention transform connects the separately authored template to that class.
  if (admission == null || context.pairedConventionEvidence(admission).length === 0) return null;
  return readAdmittedHtmlTemplate(
    store, context, admission, CustomElementTemplateModuleRole.DefinitionModule, local, sourceTextCache,
  );
}

function importedHtmlTemplateAdmission(
  context: ResourceRecognitionContext,
  read: EvaluationRead<EvaluationValue>,
): SourceFileAdmission | null {
  const value = read.value;
  if (value?.kind === EvaluationValueKind.String) {
    if (value.node == null || !ts.isStringLiteralLike(value.node) || value.node.text !== value.value) return null;
    // The evaluator preserves the producing literal through aliases, barrels and property reads.
    // An HTML module supplies its physical file name even though its default export is synthetic TypeScript.
    const fileName = value.node.getSourceFile().fileName;
    return path.extname(fileName).toLowerCase() === '.html'
      ? findTemplateAdmissionForAbsolutePath(context, fileName)
      : null;
  }

  // A direct import can still identify an admitted asset when evaluation has no closed string witness.
  const carrier = read.node == null ? null : templateCarrierExpression(read.node);
  if (carrier == null) return null;
  const specifier = htmlImportSpecifierForCarrier(context.sourceFile, carrier);
  const templatePath = specifier == null ? null : htmlPathFromModuleSpecifier(specifier);
  return templatePath == null ? null : findTemplateAdmissionForAbsolutePath(
    context, path.resolve(path.dirname(context.sourceFile.fileName), templatePath),
  );
}

function readAdmittedHtmlTemplate(
  store: KernelStore,
  context: ResourceRecognitionContext,
  admission: SourceFileAdmission,
  moduleRole: CustomElementTemplateModuleRole,
  local: string,
  sourceTextCache: AuthoredSourceTextCache,
): TemplateDefinitionRead {
  const absolutePath = path.resolve(context.projectRootDir ?? path.dirname(context.sourceFile.fileName), admission.path);
  const authoredSource = sourceTextCache.read(absolutePath);
  if (authoredSource == null) {
    const source = externalTemplateSourceAddress(store, admission.addressHandle, 0, local);
    return new TemplateDefinitionRead(
      new CustomElementTemplateDefinition(
        CustomElementTemplateKind.Open,
        moduleRole,
        null,
        source.addressHandle,
      ),
      source.records,
    );
  }
  const rawMarkup = authoredSource.text;
  const metadata = readHtmlTemplateMetadata(rawMarkup);
  const source = externalTemplateSourceAddress(store, admission.addressHandle, rawMarkup.length, local, metadata.sourceMap);
  return new TemplateDefinitionRead(
    new CustomElementTemplateDefinition(
      CustomElementTemplateKind.Markup,
      moduleRole,
      metadata.markup,
      source.addressHandle,
      source.sourceMap,
      authoredSource.contentRevision,
      moduleRole === CustomElementTemplateModuleRole.DefinitionModule ? metadata.firstDefinitionDeclaration : null,
    ),
    source.records,
    // The preprocessor exports markup as the default value, but exposes
    // dependencies separately. Only the definition consumes both; an
    // explicit template value still needs the carrier's own dependencies.
    moduleRole === CustomElementTemplateModuleRole.DefinitionModule
      ? readHtmlTemplateDependencies(context, admission, metadata.imports)
      : new ResourceDependenciesRead([], []),
  );
}

function htmlImportSpecifierForCarrier(
  sourceFile: ts.SourceFile,
  carrier: ts.Expression,
): string | null {
  const current = unwrapExpression(carrier);
  if (!ts.isIdentifier(current)) {
    return null;
  }
  for (const statement of sourceFile.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) {
      continue;
    }
    const clause = statement.importClause;
    if (clause == null) {
      continue;
    }
    if (clause.name?.text === current.text) {
      return statement.moduleSpecifier.text;
    }
    const named = clause.namedBindings;
    if (named == null || !ts.isNamedImports(named)) {
      continue;
    }
    for (const element of named.elements) {
      if (
        element.name.text === current.text
        && (element.propertyName?.text ?? element.name.text) === 'default'
      ) {
        return statement.moduleSpecifier.text;
      }
    }
  }
  return null;
}

function htmlPathFromModuleSpecifier(moduleSpecifier: string): string | null {
  const pathOnly = moduleSpecifier.split(/[?#]/, 1)[0] ?? '';
  return path.extname(pathOnly).toLowerCase() === '.html' ? pathOnly : null;
}

function findTemplateAdmissionForAbsolutePath(
  context: ResourceRecognitionContext,
  absolutePath: string,
): SourceFileAdmission | null {
  return context.sourceIndex.imported(absolutePath, context.sourceFile.fileName);
}

function readShadowOptions(
  context: ResourceRecognitionContext,
  definitionExpression: ts.Expression | null,
  targetClass: ts.ClassLikeDeclarationBase | null,
): ShadowOptionsRead {
  const read = readFieldValue(context, definitionExpression, targetClass, 'shadowOptions');
  if (read == null) {
    return new ShadowOptionsRead(null, []);
  }
  const value = read.value;
  if (value == null) {
    return new ShadowOptionsRead(
      null,
      convergenceOpenForRejectedReadShape(
        'Custom element shadowOptions evaluation did not produce a value.',
        read,
        [OpenSeamReasonKind.ResourceDefinitionFieldOpen],
      ),
    );
  }
  if (value.kind === EvaluationValueKind.Undefined || value.kind === EvaluationValueKind.Null) {
    return new ShadowOptionsRead(
      null,
      convergenceOpenForReadPressure('Custom element shadowOptions evaluation remained open.', read),
    );
  }
  if (value?.kind !== EvaluationValueKind.Object) {
    return new ShadowOptionsRead(
      null,
      convergenceOpenForRejectedReadShape(
        'Custom element shadowOptions did not close to an object.',
        read,
        [OpenSeamReasonKind.ResourceDefinitionFieldOpen],
      ),
    );
  }
  const mode = readStaticValueProperty(value, 'mode', read.node);
  const modeValue = closedStaticValueMemberValue(mode);
  const modeText = modeValue == null ? null : readStaticStringValue(modeValue);
  switch (modeText) {
    case 'open':
      return new ShadowOptionsRead(
        new ShadowOptionsDefinition(ShadowRootMode.Open),
        convergenceOpenForReadPressure('Custom element shadowOptions evaluation remained open.', read),
      );
    case 'closed':
      return new ShadowOptionsRead(
        new ShadowOptionsDefinition(ShadowRootMode.Closed),
        convergenceOpenForReadPressure('Custom element shadowOptions evaluation remained open.', read),
      );
    default:
      return new ShadowOptionsRead(
        null,
        convergenceOpenForRejectedReadShape(
          'Custom element shadowOptions mode did not close to open or closed.',
          read,
          [OpenSeamReasonKind.ResourceDefinitionFieldOpen],
        ),
      );
  }
}

function readCustomElementControllerNoShadowOnContainerlessIssue(
  store: KernelStore,
  context: ResourceRecognitionContext,
  local: string,
  definitionExpression: ts.Expression | null,
  targetClass: ts.ClassLikeDeclarationBase | null,
  ownerIdentityHandle: IdentityHandle | null,
  provenanceHandle: ProvenanceHandle,
  containerless: boolean,
  shadowOptions: ShadowOptionsDefinition | null,
  hasSlots: boolean,
  shadowOptionsSourceNode: ts.Node | null = null,
): ResourceIssuePublication | null {
  if (!containerless || !customElementRequiresShadowHost(shadowOptions, hasSlots)) {
    return null;
  }
  const sourceNode = shadowOptions != null
    ? shadowOptionsSourceNode ?? readFieldValue(context, definitionExpression, targetClass, 'shadowOptions')?.node ?? null
    : readFieldValue(context, definitionExpression, targetClass, 'hasSlots')?.node ?? null;
  const source = sourceSpanAddressForNode(
    store,
    context,
    sourceNode ?? definitionExpression ?? targetClass,
    `${local}:source`,
    SourceSpanRole.Value,
  );
  const publisher = new ResourceIssuePublisher(store);
  const publication = publisher.publish(
    `${local}:issue`,
    context.projectKey,
    ownerIdentityHandle,
    provenanceHandle,
    ResourceIssuePhase.CustomElementDefinition,
    ResourceIssueKind.ControllerNoShadowOnContainerless,
    'Containerless custom elements cannot request Shadow DOM or slot projection.',
    ResourceFrameworkErrorCode.ControllerNoShadowOnContainerless,
    source?.addressHandle ?? null,
    [],
  );
  return new ResourceIssuePublication(
    publication.issue,
    [...source?.records ?? [], ...publication.records],
  );
}

function readCustomElementDecoratorIssues(
  store: KernelStore,
  context: ResourceRecognitionContext,
  local: string,
  targetClass: ts.ClassLikeDeclarationBase | null,
  children: readonly ts.Decorator[],
  ownerIdentityHandle: IdentityHandle | null,
  provenanceHandle: ProvenanceHandle,
): ResourceIssueRead {
  if (targetClass == null) {
    return new ResourceIssueRead();
  }
  const records: KernelStoreRecord[] = [];
  const issues: ResourceIssue[] = [];
  const open: ConvergenceOpen[] = [];

  for (const [decoratorIndex, decorator] of (ts.canHaveDecorators(targetClass) ? ts.getDecorators(targetClass) ?? [] : []).entries()) {
    if (readDecoratorCalleeName(decorator, context) !== 'slotted') {
      continue;
    }
    const publication = publishResourceIssue(
      store,
      context,
      `${local}:class-slotted:${decoratorIndex}`,
      ResourceIssuePhase.SlottedDecorator,
      ResourceIssueKind.SlottedDecoratorInvalidUsage,
      '@slotted can only decorate a class field.',
      ResourceFrameworkErrorCode.SlottedDecoratorInvalidUsage,
      decorator,
      SourceSpanRole.Name,
      ownerIdentityHandle,
      provenanceHandle,
    );
    records.push(...publication.records);
    issues.push(publication.issue);
  }

  for (const [index, decorator] of children.entries()) {
    const source = context.readNodeContext(decorator);
    const read = readChildrenDecoratorQuery(source, decorator);
    if (!read) continue;
    open.push(...read.open);
    if (read.query == null || !/[\s>]/.test(read.query)) continue;
    const publication = publishResourceIssue(
      store,
      source,
      `${local}:children:${index}`,
      ResourceIssuePhase.ChildrenDecorator,
      ResourceIssueKind.ChildrenInvalidQuery,
      `@children query '${read.query}' is rejected by Aurelia because it contains whitespace or '>'.`,
      ResourceFrameworkErrorCode.ChildrenInvalidQuery,
      read.sourceNode,
      SourceSpanRole.Value,
      ownerIdentityHandle,
      provenanceHandle,
    );
    records.push(...publication.records);
    issues.push(publication.issue);
  }

  for (const [memberIndex, member] of targetClass.members.entries()) {
    const decorators = ts.canHaveDecorators(member) ? ts.getDecorators(member) ?? [] : [];
    for (const [decoratorIndex, decorator] of decorators.entries()) {
      if (readDecoratorCalleeName(decorator, context) === 'slotted' && !ts.isPropertyDeclaration(member)) {
        const publication = publishResourceIssue(
          store,
          context,
          `${local}:slotted:${memberIndex}:${decoratorIndex}`,
          ResourceIssuePhase.SlottedDecorator,
          ResourceIssueKind.SlottedDecoratorInvalidUsage,
          '@slotted can only decorate a class field.',
          ResourceFrameworkErrorCode.SlottedDecoratorInvalidUsage,
          decorator,
          SourceSpanRole.Name,
          ownerIdentityHandle,
          provenanceHandle,
        );
        records.push(...publication.records);
        issues.push(publication.issue);
      }
    }
  }

  return new ResourceIssueRead(records, issues, open);
}

class ChildrenDecoratorQueryRead {
  constructor(
    readonly query: string | null,
    readonly sourceNode: ts.Node,
    readonly open: readonly ConvergenceOpen[],
  ) {}
}

function readChildrenDecoratorQuery(
  context: ResourceRecognitionContext,
  decorator: ts.Decorator,
): ChildrenDecoratorQueryRead | null {
  const call = decorator.expression;
  if (!ts.isCallExpression(call)) {
    return null;
  }
  const argument = call.arguments[0] ?? null;
  if (argument == null) {
    return null;
  }
  const queryRead = readObjectProperty(context.expressionReader, argument, 'query')
    ?? context.expressionReader.evaluateExpression(argument);
  const query = queryRead.value == null ? null : readStaticStringValue(queryRead.value);
  const sourceNode = queryRead.node ?? argument;
  return query == null
    ? new ChildrenDecoratorQueryRead(
        null,
        sourceNode,
        convergenceOpenForRejectedReadShape(
          'Children query metadata did not close to a string.',
          queryRead,
          [OpenSeamReasonKind.ResourceDefinitionFieldOpen],
        ),
      )
    : new ChildrenDecoratorQueryRead(
        query,
        sourceNode,
        convergenceOpenForReadPressure('Children query metadata evaluation remained open.', queryRead),
      );
}

function readProcessContentHookArgument(
  store: KernelStore,
  context: ResourceRecognitionContext,
  local: string,
  targetClass: ts.ClassLikeDeclarationBase,
  argument: ts.Expression,
  receiver: EvaluationRead<EvaluationClassValue> | null,
): {
  readonly target: ResourceTargetReference | null;
  readonly records: readonly KernelStoreRecord[];
  readonly issueNode: ts.Node | null;
  readonly open: readonly ConvergenceOpen[];
  readonly callableTarget: StaticCallableTarget | null;
} {
  const read = context.expressionReader.evaluateExpression(argument);
  const value = read.value;
  if (value?.kind === EvaluationValueKind.Function) {
    const source = sourceSpanAddressForNode(store, context, argument, `${local}:source`, SourceSpanRole.Value);
    return {
      target: targetReferenceForFunction(value, source?.addressHandle ?? null),
      records: source?.records ?? [],
      issueNode: null,
      open: convergenceOpenForReadPressure('Process-content hook evaluation remained open.', read),
      callableTarget: processContentCallableTarget(context, read, receiver),
    };
  }
  if (value?.kind === EvaluationValueKind.String) {
    const callableRead = readProcessContentStaticMember(receiver, value.value);
    const member = readStaticMethod(targetClass, value.value);
    if (member == null && callableRead?.value?.kind !== EvaluationValueKind.Function) {
      return { target: null, records: [], issueNode: argument, open: [], callableTarget: null };
    }
    const source = sourceSpanAddressForNode(
      store, context, member == null ? callableRead?.node ?? argument : memberNameNode(member) ?? member,
      `${local}:source`, SourceSpanRole.Name,
    );
    return {
      target: new ResourceTargetReference(null, source?.addressHandle ?? null, value.value),
      records: source?.records ?? [],
      issueNode: null,
      open: convergenceOpenForReadPressure('Process-content hook evaluation remained open.', read),
      callableTarget: processContentCallableTarget(context, callableRead == null ? null : new EvaluationRead(
        callableRead.value, callableRead.node, [...read.openSeams, ...callableRead.openSeams], callableRead.abruptCompletion,
      ), receiver),
    };
  }
  if (value == null || value.kind === EvaluationValueKind.Unknown || value.kind === EvaluationValueKind.BoundaryValue) {
    return {
      target: null,
      records: [],
      issueNode: null,
      open: convergenceOpenForRejectedReadShape(
        'Process-content hook did not close to a function or method name.',
        read,
        [OpenSeamReasonKind.ResourceDefinitionFieldOpen],
      ),
      callableTarget: null,
    };
  }
  return { target: null, records: [], issueNode: argument, open: [], callableTarget: null };
}

/** Read the already-evaluated resource Type, without replaying a class expression or define call. */
function readProcessContentType(
  context: ResourceRecognitionContext,
  target: ResourceTargetObservation | null,
): EvaluationRead<EvaluationClassValue> | null {
  if (target?.localName == null) return null;
  const owner = context.readAdmittedNodeContext(target.node);
  const binding = owner?.evaluation.environment.readBinding(target.localName);
  if (binding?.state !== EvaluationBindingState.Initialized || binding.value.kind !== EvaluationValueKind.Class) {
    return null;
  }
  return new EvaluationRead(binding.value, target.node, [...binding.openSeams, ...binding.value.shapeOpenSeams]);
}

/** Use the evaluator's own/static lookup, including inheritance; syntax is only a source-address fallback. */
function readProcessContentStaticMember(
  receiver: EvaluationRead<EvaluationClassValue> | null,
  name: string,
): EvaluationRead<EvaluationValue> | null {
  if (receiver == null || receiver.value == null) return null;
  const value = receiver.value;
  let owner: EvaluationClassValue | null = value;
  while (owner != null && readStaticOwnProperty(owner, name) == null && !owner.mayHaveUnknownProperties) {
    owner = owner.baseClass;
  }
  if (owner == null) return null;
  const member = readStaticValueProperty(value, name, receiver.node);
  return new EvaluationRead(
    closedStaticValueMemberValue(member),
    readStaticOwnProperty(owner, name)?.node ?? receiver.node,
    [...receiver.openSeams, ...member.openSeams],
  );
}

function processContentCallableTarget(
  context: ResourceRecognitionContext,
  read: EvaluationRead<EvaluationValue> | null,
  receiver: EvaluationRead<EvaluationClassValue> | null,
): StaticCallableTarget | null {
  if (read?.value?.kind !== EvaluationValueKind.Function || read.abruptCompletion != null || receiver?.value == null) {
    return null;
  }
  return new StaticCallableTarget(
    read.value,
    context.evaluation.policy,
    context.evaluation.runtimeHost,
    [...read.openSeams, ...receiver.openSeams],
    receiver.value,
  );
}

function readStaticMethod(
  targetClass: ts.ClassLikeDeclarationBase,
  propertyName: string,
): ts.MethodDeclaration | null {
  for (const member of targetClass.members) {
    if (ts.isMethodDeclaration(member) && hasStaticModifier(member) && readPropertyName(member.name) === propertyName) {
      return member;
    }
  }
  return null;
}

function readTargetFieldValue(
  read: EvaluationRead<EvaluationValue> | null,
  fieldName: string,
  sourceAddressHandle: AddressHandle | null,
): ResourceTargetFieldRead {
  if (read == null) {
    return new ResourceTargetFieldRead(null, []);
  }
  const value = read.value;
  if (value?.kind !== EvaluationValueKind.Function && value?.kind !== EvaluationValueKind.Class) {
    return value?.kind === EvaluationValueKind.Undefined || value?.kind === EvaluationValueKind.Null
      ? new ResourceTargetFieldRead(
          null,
          convergenceOpenForReadPressure(`Resource ${fieldName} evaluation remained open.`, read),
        )
      : new ResourceTargetFieldRead(
          null,
          convergenceOpenForRejectedReadShape(
            `Resource ${fieldName} did not close to a function or class.`,
            read,
            [OpenSeamReasonKind.ResourceDefinitionTargetOpen],
          ),
        );
  }
  return new ResourceTargetFieldRead(
    targetReferenceForFunction(value, sourceAddressHandle),
    convergenceOpenForReadPressure(`Resource ${fieldName} evaluation remained open.`, read),
  );
}

function readResourceDependencies(
  context: ResourceRecognitionContext,
  definitionExpression: ts.Expression | null,
  targetClass: ts.ClassLikeDeclarationBase | null,
): ResourceDependenciesRead {
  const read = readFieldValue(context, definitionExpression, targetClass, 'dependencies');
  if (read == null) {
    return new ResourceDependenciesRead([], []);
  }
  if (read.value == null) {
    return new ResourceDependenciesRead(
      [],
      convergenceOpenForRead(
        'Resource dependencies evaluation did not produce a value.',
        read,
        [OpenSeamReasonKind.ResourceDefinitionDependenciesOpen],
      ),
    );
  }
  if (read.value.kind === EvaluationValueKind.Undefined
    || read.value.kind === EvaluationValueKind.Null) {
    return new ResourceDependenciesRead(
      [],
      convergenceOpenForReadPressure('Resource dependencies evaluation remained open.', read),
    );
  }
  const value = read.value;
  if (value.kind !== EvaluationValueKind.Array) {
    return new ResourceDependenciesRead(
      [],
      convergenceOpenForRead(
        'Resource dependencies did not close to a static array.',
        read,
        [OpenSeamReasonKind.ResourceDefinitionDependenciesOpen],
      ),
    );
  }

  const dependencies: ResourceDependencyReference[] = [];
  const open: ConvergenceOpen[] = [
    ...convergenceOpenForReadPressure('Resource dependencies evaluation remained open.', read),
  ];
  const keyRemainsOpen = (value: EvaluationValue | null, expression: ts.Expression | null) => {
    const pressure = registrationKeyPressure(value);
    if (pressure.length === 0) return false;
    appendConvergenceOpen(
      open,
      'A conditional write leaves this dependency’s registration keys open.',
      expression ?? value?.node,
      [OpenSeamReasonKind.ResourceDefinitionDependencyEntryOpen, ...pressure.flatMap(seam => seam.reasonKinds)],
    );
    return true;
  };
  for (const element of value.elements) {
    if (element.openSeams.some(seam => seam.reasonKinds.includes(OpenSeamReasonKind.StaticEvaluationDynamicMutation))) {
      appendConvergenceOpen(open, 'A possible write leaves this dependency open.',
        element.expression ?? element.openSeams[0]?.node ?? read.node,
        [OpenSeamReasonKind.ResourceDefinitionDependencyEntryOpen, OpenSeamReasonKind.StaticEvaluationDynamicMutation]);
      continue;
    }
    if (keyRemainsOpen(element.value, element.expression)) continue;
    if (element.value.kind === EvaluationValueKind.ModuleNamespace && element.expression != null) {
      const admissions = componentNamespaceRegistrations(
        context, element.expression, element.value, element.openSeams,
      );
      // The module itself remains a compilation input, even when register()
      // contributes nothing or only a subset. This operand grants no lookup.
      dependencies.push(new ResourceDependencyReference(
        null, ts.isIdentifier(element.expression) ? element.expression.text : null, element.value.moduleKey, null,
        ResourceDependencyReferenceKind.Registry,
      ));
      if (!admissions) {
        appendConvergenceOpen(
          open,
          'Module namespace registration effects remain opaque.',
          element.expression,
          [OpenSeamReasonKind.ResourceDefinitionDependencyEntryOpen],
        );
        continue;
      }
      for (const admission of admissions) {
        const registered = admission.registeredValue;
        const target = registered?.evaluatedValue;
        if (keyRemainsOpen(target ?? null, element.expression)) continue;
        if (registered?.valueKind === RegistrationValueKind.PlainClass
          && (target?.kind === EvaluationValueKind.Class || target?.kind === EvaluationValueKind.Function)
          && admission.openSeams.length === 0) {
          // Use the original declaration, not its exported name, the namespace
          // binding, or a declaration file standing beside the runtime source.
          const reference = dependencyReferenceForFunction(target);
          if (reference.localName != null) {
            dependencies.push(reference);
            continue;
          }
        }
        const hook = aureliaTemplateCompilerHookTargetForRegistryValue(target ?? null);
        if (hook != null && admission.openSeams.length === 0) {
          dependencies.push(compilerHookRegistryReference(dependencyReferenceForFunction(hook)));
          continue;
        }
        appendConvergenceOpen(
          open,
          admission.openSeams[0]?.summary ?? 'A module dependency has registration effects that remain opaque.',
          element.expression,
          [OpenSeamReasonKind.ResourceDefinitionDependencyEntryOpen],
        );
      }
      continue;
    }
    const compilerHookRegistry = readTemplateCompilerHookRegistryDependency(
      context,
      element.expression,
      element.value,
    );
    if (compilerHookRegistry != null) {
      dependencies.push(compilerHookRegistry.reference);
      if (compilerHookRegistry.openSummary != null) {
        appendConvergenceOpen(
          open,
          compilerHookRegistry.openSummary,
          element.expression,
          [OpenSeamReasonKind.ResourceDefinitionDependencyEntryOpen],
        );
      }
      continue;
    }
    const styleRegistryTarget = readStyleRegistryDependencyReference(context, element.expression);
    if (styleRegistryTarget != null) {
      dependencies.push(styleRegistryTarget);
      continue;
    }
    const opaqueRegistry = readOpaqueRegistryDependencyReference(context, element.expression, element.value);
    if (opaqueRegistry != null) {
      dependencies.push(opaqueRegistry);
      appendConvergenceOpen(
        open,
        'Resource dependency is a registry whose registration effects remain opaque.',
        element.expression,
        [OpenSeamReasonKind.ResourceOpaqueRegistryEffectsOpen],
      );
      continue;
    }
    if (
      element.value.kind !== EvaluationValueKind.Class
      && element.value.kind !== EvaluationValueKind.Function
    ) {
      const checkerTarget = readCheckerDependencyReference(context, element.expression);
      if (checkerTarget != null) {
        dependencies.push(checkerTarget);
        continue;
      }
      appendConvergenceOpen(
        open,
        'Resource dependency entry did not close to a static class or function.',
        element.expression,
        [OpenSeamReasonKind.ResourceDefinitionDependencyEntryOpen],
      );
      continue;
    }
    const target = dependencyReferenceForFunction(element.value);
    if (target.identityHandle == null && target.localName == null) {
      appendConvergenceOpen(
        open,
        'Resource dependency entry did not expose a usable target name.',
        element.expression,
        [OpenSeamReasonKind.ResourceDefinitionDependencyEntryOpen],
      );
      continue;
    }
    dependencies.push(target);
  }
  if (!value.isDense) {
    const summaries = evaluationArrayUncertaintySummaries(value);
    appendConvergenceOpen(
      open,
      summaries.length === 0
        ? 'Resource dependencies include open spread, hole, or unknown-order entries.'
        : `Resource dependencies include open entries: ${summaries.join('; ')}.`,
      value.node,
      [OpenSeamReasonKind.ResourceDefinitionDependenciesOpen],
    );
  }
  return new ResourceDependenciesRead(dependencies, open);
}

function mergeResourceDependencies(
  ...reads: readonly ResourceDependenciesRead[]
): ResourceDependenciesRead {
  const dependencies: ResourceDependencyReference[] = [];
  const seen = new Set<string>();
  const open: ConvergenceOpen[] = [];
  for (const read of reads) {
    open.push(...read.open);
    for (const dependency of read.dependencies) {
      if (dependency.dependencyKind === ResourceDependencyReferenceKind.Registry) {
        // Registry entries are ordered effects. Repeated cssModules/hook registries must execute repeatedly just as
        // CustomElementDefinition merges and registers the authored dependency arrays.
        dependencies.push(dependency);
        continue;
      }
      const key = resourceDependencyReferenceKey(dependency);
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      dependencies.push(dependency);
    }
  }
  return new ResourceDependenciesRead(dependencies, open);
}

function readHtmlTemplateDependencies(
  context: ResourceRecognitionContext,
  template: SourceFileAdmission,
  imports: readonly HtmlTemplateMetadataImport[],
): ResourceDependenciesRead {
  const mergedAliases = new Map<string, Map<string, string>>();
  for (const item of imports) {
    if (item.aliases.size === 0) continue;
    const aliases = mergedAliases.get(item.specifier) ?? new Map<string, string>();
    // Each aliased import sets the main alias (named-only aliases clear an earlier main alias).
    aliases.delete('__MAIN__');
    for (const [name, alias] of item.aliases) aliases.set(name, alias);
    mergedAliases.set(item.specifier, aliases);
  }
  return new ResourceDependenciesRead(
    imports.map((htmlImport) => {
      const moduleKey = resolveTemplateImportModuleKey(context, template.path, htmlImport.specifier);
      const aliases = mergedAliases.get(htmlImport.specifier) ?? htmlImport.aliases;
      const external = moduleKey == null
        ? context.templatePackageExports?.(template, htmlImport.specifier, aliases.size > 0)
        : null;
      return new ResourceDependencyReference(
        null,
        moduleKey == null ? null : conventionalResourceNameForFilePath(moduleKey),
        moduleKey,
        null,
        ResourceDependencyReferenceKind.Resource,
        null,
        null,
        new HtmlModuleDependency(
          htmlImport.specifier,
          moduleKey == null ? external?.targets ?? [] : htmlModuleExportTargets(context, moduleKey),
          aliases,
          external?.closedSourcePath ?? null,
        ),
      );
    }),
    [],
  );
}

function resolveTemplateImportModuleKey(
  context: ResourceRecognitionContext,
  templatePath: string,
  specifier: string,
): string | null {
  const pathOnly = specifier.split(/[?#]/, 1)[0] ?? '';
  if (!pathOnly.startsWith('.')) {
    return null;
  }

  const importerDir = path.posix.dirname(normalizeProjectModulePath(templatePath));
  const resolved = normalizeProjectModulePath(path.posix.normalize(path.posix.join(importerDir, pathOnly)));
  const candidates = templateImportModuleKeyCandidates(resolved);
  return context.sourceIndex.moduleKey(candidates);
}

function templateImportModuleKeyCandidates(
  resolved: string,
): ReadonlySet<string> {
  const extension = path.posix.extname(resolved);
  if (extension.length > 0) {
    return new Set([resolved]);
  }
  return new Set([
    `${resolved}.ts`,
    `${resolved}.tsx`,
    `${resolved}.js`,
    `${resolved}.jsx`,
    `${resolved}.mjs`,
    `${resolved}.cjs`,
    path.posix.join(resolved, 'index.ts'),
    path.posix.join(resolved, 'index.tsx'),
    path.posix.join(resolved, 'index.js'),
    path.posix.join(resolved, 'index.jsx'),
  ]);
}

function htmlModuleExportTargets(context: ResourceRecognitionContext, moduleKey: string): HtmlModuleDependency['exportTargets'] {
  const project = context.typeSystem;
  const source = project?.readProgramSourceFileByModuleKey(moduleKey);
  if (project == null || source == null) return [];
  const moduleSymbol = project.readProgramSymbolAtLocation(source);
  if (moduleSymbol == null) return [];
  const exports = [...project.checker.getExportsOfModule(moduleSymbol)]
    .sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  return exports.flatMap(symbol => {
    const target = resolveValueAlias(project.checker, symbol);
    const declaration = target?.valueDeclaration;
    if (declaration == null) return [];
    const localName = readDeclarationLocalName(declaration);
    const owner = project.readModuleKeyForSourceFile(declaration.getSourceFile());
    return localName == null || owner == null ? [] : [{ moduleKey: owner, localName }];
  });
}

function resourceDependencyReferenceKey(
  reference: ResourceDependencyReference,
): string {
  return [
    reference.dependencyKind,
    reference.identityHandle ?? '',
    reference.keyName ?? '',
    reference.moduleKey ?? '',
    reference.localName ?? '',
    reference.registryKind ?? '',
    reference.htmlModule?.specifier ?? '',
  ].join('\0');
}

function readStyleRegistryDependencyReference(
  context: ResourceRecognitionContext,
  expression: ts.Expression | null,
): ResourceDependencyReference | null {
  if (expression == null || !ts.isCallExpression(expression)) {
    return null;
  }
  const callKind = aureliaStyleRegistryCallKind(
    expression.getSourceFile(),
    expression.expression,
    context.typeSystem,
  );
  if (callKind == null) {
    return null;
  }
  const keyName = aureliaStyleRegistryKeyName(callKind);
  return new ResourceDependencyReference(
    null,
    keyName,
    null,
    keyName,
    ResourceDependencyReferenceKind.Registry,
    callKind === AureliaStyleRegistryCallKind.CssModules
      ? ResourceRegistryDependencyKind.CssModules
      : ResourceRegistryDependencyKind.ShadowCss,
    callKind === AureliaStyleRegistryCallKind.CssModules
      ? readCssModulesRegistryInput(context, expression)
      : null,
  );
}

function readCssModulesRegistryInput(
  context: ResourceRecognitionContext,
  call: ts.CallExpression,
): ResourceCssModulesRegistryInput {
  const invocations = context.evaluation.invocationEvaluations.filter((invocation) => invocation.node === call);
  if (invocations.length === 1) {
    const argumentList = invocations[0]!.argumentList;
    return new ResourceCssModulesRegistryInput(
      argumentList.elements.map((element) => cssModulesMappingArgument(
        context,
        element.value,
        element.openSeams.length > 0,
      )),
      !argumentList.shape.hasExactElements,
      !argumentList.shape.hasExactOrder,
    );
  }
  if (invocations.length > 1) {
    return new ResourceCssModulesRegistryInput([], true, true);
  }

  const arguments_: ResourceCssModulesMappingArgument[] = [];
  let mayHaveUnknownArguments = false;
  let mayHaveUnknownArgumentOrder = false;
  for (const argument of call.arguments) {
    if (ts.isSpreadElement(argument)) {
      const read = context.expressionReader.evaluateExpression(argument.expression);
      const projection = read.value == null
        ? null
        : evaluationIteratorProjection(read.value, argument, context.evaluation.policy.guardrails.maxLoopIterations);
      if (
        projection == null
        || (projection.shape.exactLength ?? projection.elements.length)
          > context.evaluation.policy.guardrails.maxLoopIterations
      ) {
        mayHaveUnknownArguments = true;
        mayHaveUnknownArgumentOrder ||= projection?.shape.hasExactOrder === false;
        continue;
      }
      arguments_.push(...projection.elements.map((element) => cssModulesMappingArgument(
        context,
        element.value,
        read.openSeams.length > 0 || element.openSeams.length > 0 || read.abruptCompletion != null,
      )));
      mayHaveUnknownArguments ||= projection.shape.exactLength == null || !projection.shape.hasExactElements;
      mayHaveUnknownArgumentOrder ||= !projection.shape.hasExactOrder;
      continue;
    }
    const read = context.expressionReader.evaluateExpression(argument);
    arguments_.push(cssModulesMappingArgument(
      context,
      read.value,
      read.openSeams.length > 0 || read.abruptCompletion != null,
    ));
  }
  return new ResourceCssModulesRegistryInput(
    arguments_,
    mayHaveUnknownArguments,
    mayHaveUnknownArgumentOrder,
  );
}

function cssModulesMappingArgument(
  context: ResourceRecognitionContext,
  value: EvaluationValue | null,
  hasEvaluationPressure: boolean,
): ResourceCssModulesMappingArgument {
  const sourceModuleKey = cssAssetModuleKey(context, value);
  if (sourceModuleKey != null) {
    return new ResourceCssModulesMappingArgument([], true, sourceModuleKey);
  }
  const enumerable = readEvaluationEnumerableOwnEntries(value);
  if (enumerable == null) {
    return new ResourceCssModulesMappingArgument([], true);
  }

  const entries: ResourceCssModulesMappingEntry[] = [];
  let mayHaveUnknownMappings = hasEvaluationPressure || enumerable.mayHaveUnknownEntries;
  for (const entry of enumerable.entries) {
    if (
      entry.value.kind !== EvaluationValueKind.String
      || entry.openSeams.length > 0
      || entry.property?.state === EvaluationObjectPropertyState.Open
      || entry.property?.presence === EvaluationObjectPropertyPresence.Conditional
    ) {
      mayHaveUnknownMappings = true;
      continue;
    }
    entries.push(new ResourceCssModulesMappingEntry(entry.name, entry.value.value));
  }
  return new ResourceCssModulesMappingArgument(entries, mayHaveUnknownMappings);
}

function cssAssetModuleKey(
  context: ResourceRecognitionContext,
  value: EvaluationValue | null,
): string | null {
  const node = value?.node ?? null;
  if (node == null) return null;
  const sourceFile = node.getSourceFile();
  if (!/\.css$/iu.test(sourceFile.fileName)) return null;
  return context.readAdmittedNodeContext(node)?.moduleKey ?? normalizeModuleKey(sourceFile.fileName);
}

function readTemplateCompilerHookRegistryDependency(
  context: ResourceRecognitionContext,
  expression: ts.Expression | null,
  value: EvaluationValue,
): ResourceRegistryDependencyRecognition | null {
  if (expression == null) return null;
  const defineTarget = templateCompilerHookDefineTarget(expression, context.typeSystem);
  if (defineTarget != null) {
    const target = readCheckerDependencyReference(context, defineTarget)
      ?? dependencyReferenceForSourceExpression(context, defineTarget);
    return new ResourceRegistryDependencyRecognition(
      compilerHookRegistryReference(target),
      target.localName == null
        ? 'TemplateCompilerHooks.define(...) has an exact registry effect, but its hook target remains open.'
        : null,
    );
  }
  const evaluatorClass = value.kind === EvaluationValueKind.Class ? value : null;
  const decoratorOwner = evaluatorClass == null
    ? null
    : templateCompilerHookDecoratorOwner(evaluatorClass, context.typeSystem);
  if (decoratorOwner != null) {
    return new ResourceRegistryDependencyRecognition(
      compilerHookRegistryReference(dependencyReferenceForFunction(decoratorOwner)),
    );
  }
  if (context.typeSystem == null) return null;
  const symbol = context.typeSystem.readProgramAliasedSymbolAtLocation(expression);
  const declaration = symbol?.valueDeclaration ?? symbol?.declarations?.[0] ?? null;
  if (
    declaration == null
    || (!ts.isClassDeclaration(declaration) && !ts.isClassExpression(declaration))
    || !hasTemplateCompilerHookDecorator(declaration, context.typeSystem)
  ) return null;
  const target = readCheckerDependencyReference(context, expression)
    ?? dependencyReferenceForSourceExpression(context, expression);
  return new ResourceRegistryDependencyRecognition(compilerHookRegistryReference(target));
}

function compilerHookRegistryReference(
  target: ResourceDependencyReference,
): ResourceDependencyReference {
  return new ResourceDependencyReference(
    target.identityHandle,
    'TemplateCompilerHooks',
    target.moduleKey,
    target.localName,
    ResourceDependencyReferenceKind.Registry,
    ResourceRegistryDependencyKind.TemplateCompilerHook,
  );
}

function readOpaqueRegistryDependencyReference(
  context: ResourceRecognitionContext,
  expression: ts.Expression | null,
  value: EvaluationValue,
): ResourceDependencyReference | null {
  if (expression == null) return null;
  const closedClass = value.kind === EvaluationValueKind.Class
    && !value.mayHaveUnknownProperties && value.shapeOpenSeams.length === 0;
  if (!hasEvaluationRegisterFunction(value) && (closedClass
    || !hasAureliaRegistryShape(context.typeSystem, expression))) return null;
  const target = readCheckerDependencyReference(context, expression)
    ?? dependencyReferenceForSourceExpression(context, expression);
  return new ResourceDependencyReference(
    target.identityHandle,
    target.keyName,
    target.moduleKey,
    target.localName,
    ResourceDependencyReferenceKind.Registry,
    ResourceRegistryDependencyKind.OpaqueRegistry,
  );
}

function dependencyReferenceForSourceExpression(
  context: ResourceRecognitionContext,
  expression: ts.Expression,
): ResourceDependencyReference {
  const target = unwrapExpression(expression);
  const localName = ts.isIdentifier(target)
    ? target.text
    : ts.isClassExpression(target) && target.name != null
      ? target.name.text
      : null;
  return new ResourceDependencyReference(
    null,
    localName,
    context.readAdmittedNodeContext(target)?.moduleKey ?? context.moduleKey,
    localName,
  );
}

function readCheckerDependencyReference(
  context: ResourceRecognitionContext,
  expression: ts.Expression | null,
): ResourceDependencyReference | null {
  if (expression == null || context.typeSystem == null) {
    return null;
  }
  const symbol = context.typeSystem.readProgramAliasedSymbolAtLocation(expression);
  const declaration = symbol?.valueDeclaration ?? symbol?.declarations?.[0] ?? null;
  const type = context.typeSystem.readProgramTypeAtLocation(expression);
  if (type == null) {
    return null;
  }
  const moduleKey = declaration == null
    ? null
    : context.typeSystem.readModuleKeyForSourceFile(declaration.getSourceFile());
  if (moduleKey == null && declaration?.getSourceFile().isDeclarationFile) return null;
  if (
    moduleKey == null
    && !isCheckerConstructableOrCallable(type)
    && !isClassOrFunctionDeclaration(declaration)
  ) {
    return null;
  }
  const localName = readDeclarationLocalName(declaration) ?? symbol?.getName() ?? null;
  return localName == null ? null : new ResourceDependencyReference(null, localName, moduleKey, localName);
}

function isCheckerConstructableOrCallable(type: ts.Type): boolean {
  return type.getConstructSignatures().length > 0 || type.getCallSignatures().length > 0;
}

function isClassOrFunctionDeclaration(
  declaration: ts.Declaration | null,
): boolean {
  return declaration != null
    && (
      ts.isClassDeclaration(declaration)
      || ts.isClassExpression(declaration)
      || ts.isFunctionDeclaration(declaration)
      || ts.isFunctionExpression(declaration)
      || ts.isArrowFunction(declaration)
    );
}

function sourceBindingCommandIgnoreAttr(target: ts.ClassLikeDeclarationBase | null): boolean | null {
  if (target == null || target.heritageClauses?.some(clause => clause.token === ts.SyntaxKind.ExtendsKeyword)
    || target.members.some(member => !hasStaticModifier(member) &&
      (ts.isConstructorDeclaration(member) || member.name != null && ts.isComputedPropertyName(member.name)))) {
    return null;
  }
  const member = target.members.find(member => !hasStaticModifier(member) && member.name != null && readPropertyName(member.name) === 'ignoreAttr');
  if (member == null) return false;
  if (ts.canHaveDecorators(member) && ts.getDecorators(member)?.length) return null;
  let flag: ts.Expression | undefined;
  if (ts.isPropertyDeclaration(member)) {
    flag = member.initializer;
  } else if (ts.isGetAccessorDeclaration(member) && member.body?.statements.length === 1) {
    const statement = member.body.statements[0]!;
    flag = ts.isReturnStatement(statement) ? statement.expression : undefined;
  }
  if (flag == null) return null;
  const value = unwrapExpression(flag);
  return value.kind === ts.SyntaxKind.TrueKeyword ? true : value.kind === ts.SyntaxKind.FalseKeyword ? false : null;
}

/** CustomAttributeDefinition.create reads def.linkTarget ?? Type.linkTarget, not just own field initializers. */
function readTemplateControllerLinkTarget(
  context: ResourceRecognitionContext,
  definitionExpression: ts.Expression | null,
  targetClass: ts.ClassLikeDeclarationBase | null,
  source: ts.Node,
): ConvergenceScalarRead<string> {
  const summary = 'Template controller linkTarget metadata did not close to a string.';
  const declared = readStringField(context, definitionExpression, null, 'linkTarget', summary);
  if (declared.value != null || declared.open.length !== 0) return declared;
  const open = (node: ts.Node) => new ConvergenceScalarRead<string>(
    null, convergenceOpenForNode(summary, node, [OpenSeamReasonKind.ResourceDefinitionFieldOpen]), node,
  );
  if (targetClass == null) return open(source);
  const chain = context.typeSystem?.readClassPrototypeChain(targetClass) ?? [targetClass];
  for (const owner of chain) {
    const ownerContext = context.readAdmittedNodeContext(owner);
    if (ownerContext == null) return open(owner);
    let selected: ts.ClassElement | undefined;
    for (const member of owner.members) {
      if (ts.isClassStaticBlockDeclaration(member)) return open(member);
      if (!hasStaticModifier(member)) continue;
      if (member.name != null && ts.isComputedPropertyName(member.name)) return open(member);
      if (memberName(member) !== 'linkTarget') continue;
      if (selected != null || (ts.canHaveDecorators(member) && ts.getDecorators(member)?.length)) return open(member);
      selected = member;
    }
    if (selected == null) continue;
    if (ts.isPropertyDeclaration(selected) && selected.initializer != null) {
      return readStringField(ownerContext, null, owner, 'linkTarget', summary);
    }
    // Never invoke an accessor speculatively. A single literal return needs neither an environment nor a receiver.
    if (ts.isGetAccessorDeclaration(selected) && selected.body?.statements.length === 1) {
      const statement = selected.body.statements[0]!;
      const value = ts.isReturnStatement(statement) && statement.expression != null
        ? unwrapExpression(statement.expression) : null;
      if (value != null && ts.isStringLiteralLike(value)) return new ConvergenceScalarRead(value.text, [], value);
    }
    return open(selected);
  }
  const unresolvedBase = chain.at(-1)?.heritageClauses?.find(clause => clause.token === ts.SyntaxKind.ExtendsKeyword);
  return unresolvedBase == null ? declared : open(unresolvedBase);
}

function readContainerStrategy(
  context: ResourceRecognitionContext,
  definitionExpression: ts.Expression | null,
  targetClass: ts.ClassLikeDeclarationBase | null,
): ConvergenceScalarRead<CustomAttributeContainerStrategy> {
  const read = readStringField(
    context,
    definitionExpression,
    targetClass,
    'containerStrategy',
    'Custom attribute containerStrategy metadata did not close to a string.',
  );
  switch (read.value) {
    case 'new':
      return new ConvergenceScalarRead(CustomAttributeContainerStrategy.New, read.open, read.sourceNode);
    case 'reuse':
      return new ConvergenceScalarRead(CustomAttributeContainerStrategy.Reuse, read.open, read.sourceNode);
    case null:
      return new ConvergenceScalarRead(CustomAttributeContainerStrategy.Reuse, read.open, read.sourceNode);
    default:
      return new ConvergenceScalarRead(
        CustomAttributeContainerStrategy.Reuse,
        [
          ...read.open,
          ...convergenceOpenForNode(
            `Custom attribute containerStrategy '${read.value}' is not recognized.`,
            read.sourceNode,
            [],
          ),
        ],
        read.sourceNode,
      );
  }
}

function publishResourceIssue(
  store: KernelStore,
  context: ResourceRecognitionContext,
  local: string,
  phase: ResourceIssuePhase,
  issueKind: ResourceIssueKind,
  message: string,
  frameworkErrorCode: string,
  sourceNode: ts.Node,
  sourceRole: SourceSpanRole,
  ownerIdentityHandle: IdentityHandle | null,
  provenanceHandle: ProvenanceHandle,
): ResourceIssuePublication {
  const source = sourceSpanAddressForNode(store, context, sourceNode, `${local}:source`, sourceRole);
  const publisher = new ResourceIssuePublisher(store);
  const publication = publisher.publish(
    `${local}:issue`,
    context.projectKey,
    ownerIdentityHandle,
    provenanceHandle,
    phase,
    issueKind,
    message,
    frameworkErrorCode,
    source?.addressHandle ?? null,
    [],
  );
  return new ResourceIssuePublication(
    publication.issue,
    [...source?.records ?? [], ...publication.records],
  );
}
