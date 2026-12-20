import ts from 'typescript';
import type { SemanticFrameworkSelection } from '../framework/versions.js';
import { observationImportVeto, type ObservationImportVeto } from './trackable-method-dependency-recognition.js';

import type { ProjectBootFrame } from '../boot/frames.js';
import { EvidenceRole } from '../kernel/evidence.js';
import type {
  AddressHandle,
  IdentityHandle,
  ProductHandle,
  ProvenanceHandle,
} from '../kernel/handles.js';
import { localKeyPart } from '../kernel/local-key.js';
import {
  KernelPublicationPlan,
  publishProductDetails,
  type KernelPublicationContext,
} from '../kernel/publication.js';
import {
  KernelStoreBatch,
  type KernelStore,
  type KernelStoreRecord,
} from '../kernel/store.js';
import { KernelVocabulary } from '../kernel/vocabulary.js';
import type { CheckerExpressionTypeWorld } from '../type-system/expression-type-world.js';
import type { TypeSystemProject } from '../type-system/project.js';
import {
  CheckerTypeMemberProjectionPolicy,
} from '../type-system/checker-projector.js';
import {
  CheckerTypeProjectionOrigin,
} from '../type-system/type-shape.js';
import {
  CheckerTypeShapeAccess,
} from '../type-system/checker-type-shape-access.js';
import { readPropertyName } from '../evaluation/ts-syntax.js';
import {
  readSourceImportBindings,
} from '../evaluation/import-bindings.js';
import { ExpressionParser } from '../expression/expression-parser.js';
import type { ExpressionAstNode } from '../expression/ast.js';
import { ExpressionParseResultKind } from '../expression/parse-result-algebra.js';
import {
  SourceFileRef,
  sourceSpanFromBounds,
} from '../expression/source-span.js';
import {
  checkerNullishType,
} from '../type-system/checker-related-types.js';
import {
  checkerArrayMapSetCollectionType,
} from '../type-system/checker-collection-types.js';
import { checkerSymbolHasStringKey } from '../type-system/checker-member-surface.js';
import {
  checkerPropertySymbol,
  checkerSymbolValueType,
  firstSymbolDeclaration,
} from '../type-system/checker-node-helpers.js';
import {
  RuntimeExpressionAccessCoverage,
  RuntimeExpressionAccessForm,
  RuntimeExpressionAccessOrigin,
  RuntimeExpressionAccessOwnerKind,
  RuntimeExpressionAccessPhase,
  RuntimeExpressionAccessRole,
  RuntimeExpressionAccessTargetLink,
  RuntimeExpressionAccessTargetResolution,
  RuntimeExpressionAccessTracking,
  RuntimeExpressionExecutionMaximum,
  RuntimeExpressionExecutionMinimum,
  RuntimeExpressionOperationKind,
  type RuntimeExpressionAccessUse,
} from '../runtime-expression/runtime-expression-access-use.js';
import {
  RuntimeOperationRealization,
  RuntimeOperationReachability,
} from '../runtime-expression/runtime-operation.js';
import {
  publishRuntimeSourceAccessUses,
  type RuntimeSourceAccessUsePublication,
  type RuntimeSourceAccessUseDraft,
} from '../runtime-expression/source-access-use-publication.js';
import {
  collectRuntimeTypeScriptAccessUseCollection,
} from '../runtime-expression/typescript-access-use-collector.js';
import {
  collectRuntimeTemplateAccessUseDrafts,
} from '../runtime-expression/template-access-use-collector.js';
import {
  RuntimeRootExpressionAccessTargetProjector,
} from '../runtime-expression/checker-access-target-projection.js';
import { RuntimeExpressionProductDetails } from '../runtime-expression/product-details.js';
import {
  runtimeConnectableObservedAccessUseDrafts,
} from './connectable-observed-dependency.js';
import {
  AURELIA_COMPUTED_DECORATOR_EXPORTS,
  AURELIA_COMPUTED_DECORATOR_MODULES,
  observationDecorators,
  computedGetterObservation,
} from './computed-observation-recognition.js';
import {
  computedDependencyRead,
  type ComputedDependencyRead,
  type ComputedDependencyKeyRead,
} from './computed-dependency-config.js';
import {
  ComputedObservationDependencyMode,
} from './computed-observation.js';
import {
  ComputedObserverObservedDependency,
  ComputedObserverRuntimeKind,
  ComputedObserverSource,
  ComputedObserverSourceProjectResult,
  ComputedObserverSourceTriggerKind,
} from './computed-observer-source.js';
import { ObservationProductDetails } from './product-details.js';
import { ProxyObservable } from './proxy-observable-dependency.js';
import {
  observedMemberSourceFields,
  observedMemberSourceForCheckerSymbol,
  runtimeObservedDependencyOccurrence,
} from './observed-dependency-member-source.js';
import {
  type RuntimeObservedDependencyAccessUseDraft,
  type RuntimeObservedDependencyAccessDraft,
  type RuntimeObservedDependencyDraft,
} from './runtime-observed-dependency-draft.js';
import {
  observedDependencyAccessUseDrafts,
} from './runtime-observed-dependency-access-use.js';
import { RuntimeObservedDependencyKind } from './runtime-observed-dependency.js';
import { sourceObservationProductRecords } from './source-observation-product-publication.js';
import { sourceObservedDependencyRecords } from './source-observed-dependency-publication.js';

const computedObserverExpressionParser = new ExpressionParser();
const controlledComputedDeepMaxDepth = 4;
const controlledComputedDeepMaxRows = 64;

interface ComputedObserverSourceSite {
  readonly sourcePath: string;
  readonly sourceFileAddressHandle: AddressHandle;
  readonly sourceFile: ts.SourceFile;
  readonly getter: ts.GetAccessorDeclaration;
  readonly start: number;
  readonly end: number;
  readonly className: string | null;
  readonly memberName: string | null;
  readonly observerKind: ComputedObserverRuntimeKind;
  readonly triggerKind: ComputedObserverSourceTriggerKind;
  readonly dependency: ComputedDependencyRead;
  readonly normalizedSelector: boolean;
}

interface ComputedObserverSourcePublication {
  readonly observer: ComputedObserverSource;
  readonly records: readonly KernelStoreRecord[];
}

interface ComputedDependencyExpressionOperation {
  readonly expression: ExpressionAstNode | null;
}

interface ComputedDependencyAccessOperation {
  readonly drafts: readonly RuntimeSourceAccessUseDraft[];
  readonly observedEffects: readonly RuntimeObservedDependencyAccessDraft<RuntimeSourceAccessUseDraft>[];
}

interface RuntimeControlledComputedDeepObservedDependencyDraft extends RuntimeObservedDependencyDraft {
  readonly dependencyKind: RuntimeObservedDependencyKind.DeepPropertyRead | RuntimeObservedDependencyKind.DeepCollectionRead;
}

/** Materializes getter-side ComputedObserver / ControlledComputedObserver execution sources. */
export class ComputedObserverSourceMaterializer {
  constructor(
    readonly store: KernelStore,
    readonly publication: KernelPublicationContext,
  ) {}

  materialize(
    project: ProjectBootFrame,
    typeSystem: TypeSystemProject,
    expressionWorld: CheckerExpressionTypeWorld,
    framework?: SemanticFrameworkSelection,
  ): ComputedObserverSourceProjectResult {
    const veto = observationImportVeto(framework);
    const publications = readComputedObserverSourceSites(project, typeSystem, framework)
      .map((site, index) => this.publicationForSite(project, typeSystem, expressionWorld, site, index, veto));

    const records = publications.flatMap((publication) => publication.records);
    this.publication.publish(new KernelPublicationPlan(
      new KernelStoreBatch(records, 'computed-observer-sources'),
      [
        ...publishProductDetails(
          ObservationProductDetails.ComputedObserverSource,
          publications.map((publication) => publication.observer),
        ),
        ...publishProductDetails(
          ObservationProductDetails.ComputedObserverObservedDependency,
          publications.flatMap((publication) => publication.observer.observedDependencies),
        ),
        ...publishProductDetails(
          RuntimeExpressionProductDetails.AccessUse,
          publications.flatMap((publication) => publication.observer.accessUses),
        ),
      ],
    ));

    return new ComputedObserverSourceProjectResult(publications.map((publication) => publication.observer), veto);
  }

  private publicationForSite(
    project: ProjectBootFrame,
    typeSystem: TypeSystemProject,
    expressionWorld: CheckerExpressionTypeWorld,
    site: ComputedObserverSourceSite,
    index: number,
    veto: ObservationImportVeto | undefined,
  ): ComputedObserverSourcePublication {
    const local = computedObserverSourceLocalKey(project, site, index);
    const product = sourceObservationProductRecords({
      store: this.store,
      local,
      site,
      productKindKey: KernelVocabulary.Observation.SourceObserver.key,
      evidenceRoles: [EvidenceRole.Declaration],
      evidenceSummary: computedObserverSourceSummary(site),
      identityOwnerHandle: null,
      identityLocalName: `${site.observerKind}:${site.className ?? '<class>'}.${site.memberName ?? '<getter>'}`,
    });
    const observerReference = {
      observerKind: site.observerKind,
      productHandle: product.productHandle,
      identityHandle: product.identityHandle,
      addressHandle: product.sourceAddressHandle,
    };
    const operations = computedObserverOperationsForSite(
      this.store,
      this.publication,
      `${local}:operation`,
      site,
      observerReference,
      typeSystem,
      expressionWorld,
      product.provenanceHandle,
      veto,
    );
    const dependencies = computedObserverObservedDependenciesForDrafts(
      this.store,
      this.publication,
      `${local}:observed-dependency`,
      observerReference,
      operations.observedDependencies,
      product.provenanceHandle,
    );
    const memberDeclarationIdentityHandle = computedObserverMemberDeclarationIdentity(
      this.store,
      expressionWorld,
      typeSystem,
      site,
      `${local}:member`,
      product.sourceAddressHandle,
    );
    const observer = new ComputedObserverSource(
      product.productHandle,
      product.identityHandle,
      project.projectKey,
      site.observerKind,
      site.triggerKind,
      site.className,
      site.memberName,
      memberDeclarationIdentityHandle,
      site.dependency.dependencyMode,
      site.dependency.dependencyKeys,
      site.dependency.dependencyFunctionCount,
      site.dependency.flush,
      site.dependency.deep,
      operations.accessUses,
      dependencies.map((dependency) => dependency.detail),
      product.sourceAddressHandle,
      product.provenanceHandle,
      site.normalizedSelector,
    );
    return {
      observer,
      records: [
        ...product.records,
        ...operations.records,
        ...dependencies.flatMap((dependency) => dependency.records),
      ],
    };
  }
}

function readComputedObserverSourceSites(
  project: ProjectBootFrame,
  typeSystem: TypeSystemProject,
  framework?: SemanticFrameworkSelection,
): readonly ComputedObserverSourceSite[] {
  return project.sourceFiles.flatMap((source) => {
    const sourceFile = typeSystem.readProgramSourceFileByProjectPath(source.path);
    if (sourceFile == null || sourceFile.isDeclarationFile) return [];
    return readSourceFileComputedObserverSourceSites(
      source.path, source.addressHandle, sourceFile, typeSystem.forSourceFile(sourceFile.fileName).checker,
      framework, !project.compilerOptions.optionsForFile(sourceFile.fileName).experimentalDecorators,
    );
  });
}

function readSourceFileComputedObserverSourceSites(
  sourcePath: string,
  sourceFileAddressHandle: AddressHandle,
  sourceFile: ts.SourceFile,
  checker: ts.TypeChecker,
  framework: SemanticFrameworkSelection | undefined,
  standardDecorators: boolean,
): readonly ComputedObserverSourceSite[] {
  const bindings = readSourceImportBindings(
    sourceFile,
    AURELIA_COMPUTED_DECORATOR_MODULES,
    AURELIA_COMPUTED_DECORATOR_EXPORTS,
    checker,
  );
  const sites: ComputedObserverSourceSite[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isGetAccessorDeclaration(node)) {
      const selected = observationDecorators(node, bindings, checker, framework)[0];
      // Omitting the getter altogether would incorrectly close the normal
      // accessor fallback in ObserverLocator. Keep it open without any keys.
      const { dependency, accessor, normalizedSelector = false } = selected?.unverified
        ? { dependency: computedDependencyRead(ComputedObservationDependencyMode.Open), accessor: false }
        : selected?.computed == null ? { dependency: defaultAccessorDescriptorDependency(), accessor: true }
          : computedGetterObservation(selected.computed, checker, standardDecorators ? framework : undefined);
      sites.push({
        sourcePath,
        sourceFileAddressHandle,
        sourceFile,
        getter: node,
        start: node.getStart(sourceFile),
        end: node.end,
        className: classNameForGetter(node),
        memberName: readPropertyName(node.name),
        observerKind: observerKindForDependency(dependency),
        triggerKind: accessor
          ? ComputedObserverSourceTriggerKind.AccessorDescriptor
          : ComputedObserverSourceTriggerKind.GetterOwnedObserver,
        dependency,
        normalizedSelector,
      });
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return sites;
}

function defaultAccessorDescriptorDependency(): ComputedDependencyRead {
  return {
    dependencyMode: ComputedObservationDependencyMode.ProxyAutoTrack,
    dependencyKeys: [],
    dependencyKeyReads: [],
    dependencyFunctionCount: 0,
    dependencyFunctions: [],
    flush: 'async',
    deep: null,
  };
}

function observerKindForDependency(
  dependency: ComputedDependencyRead,
): ComputedObserverRuntimeKind {
  switch (dependency.dependencyMode) {
    case ComputedObservationDependencyMode.ExplicitPropertyKeys:
    case ComputedObservationDependencyMode.DependencyFunction:
    case ComputedObservationDependencyMode.Disabled:
    case ComputedObservationDependencyMode.Open:
      return ComputedObserverRuntimeKind.ControlledComputedObserver;
    case ComputedObservationDependencyMode.ProxyAutoTrack:
      return ComputedObserverRuntimeKind.ComputedObserver;
  }
}

interface ComputedObserverObservedDependencyPublication {
  readonly detail: ComputedObserverObservedDependency;
  readonly records: readonly KernelStoreRecord[];
}

interface ComputedObserverOperationPublication {
  readonly accessUses: readonly RuntimeExpressionAccessUse[];
  readonly observedDependencies: readonly RuntimeObservedDependencyAccessUseDraft[];
  readonly records: readonly KernelStoreRecord[];
}

function computedObserverObservedDependenciesForDrafts(
  store: KernelStore,
  publication: KernelPublicationContext,
  local: string,
  observer: {
    readonly observerKind: ComputedObserverRuntimeKind;
    readonly productHandle: ProductHandle;
    readonly identityHandle: IdentityHandle;
    readonly addressHandle: AddressHandle;
  },
  drafts: readonly RuntimeObservedDependencyAccessUseDraft[],
  provenanceHandle: ProvenanceHandle,
): readonly ComputedObserverObservedDependencyPublication[] {
  return drafts.map((draft, index) =>
    computedObserverObservedDependencyForDraft(
      store,
      publication,
      `${local}:${index}`,
      observer,
      draft,
      index,
      provenanceHandle,
    )
  );
}

function computedObserverOperationsForSite(
  store: KernelStore,
  publication: KernelPublicationContext,
  local: string,
  site: ComputedObserverSourceSite,
  observer: {
    readonly observerKind: ComputedObserverRuntimeKind;
    readonly productHandle: ProductHandle;
    readonly identityHandle: IdentityHandle;
    readonly addressHandle: AddressHandle;
  },
  typeSystem: TypeSystemProject,
  expressionWorld: CheckerExpressionTypeWorld,
  provenanceHandle: ProvenanceHandle,
  veto: ObservationImportVeto | undefined,
): ComputedObserverOperationPublication {
  const accessUses: RuntimeExpressionAccessUse[] = [];
  const records: KernelStoreRecord[] = [];
  const observedDependencies: RuntimeObservedDependencyAccessUseDraft[] = [];
  const typeContext = ProxyObservable.typeContextForTypeSystem(typeSystem, store, publication, veto);
  const getterEffects = site.dependency.dependencyMode === ComputedObservationDependencyMode.ProxyAutoTrack
    ? ProxyObservable.collectObservedAccessEffectDrafts(
        site.getter,
        typeContext,
        { rootNames: ['this'] },
      )
    : [];
  const getterAccesses = collectRuntimeTypeScriptAccessUseCollection({
    declaration: site.getter,
    typeSystem,
    store,
    publication,
    observedEffects: getterEffects,
  });
  const getterPublication = publishRuntimeSourceAccessUses({
    store,
    publication,
    local: `${local}:getter`,
    ownerKind: RuntimeExpressionAccessOwnerKind.ComputedObserver,
    ownerProductHandle: observer.productHandle,
    ownerIdentityHandle: observer.identityHandle,
    ownerSourceAddressHandle: observer.addressHandle,
    operationKind: RuntimeExpressionOperationKind.ComputedGetter,
    operationIndex: null,
    phase: RuntimeExpressionAccessPhase.ComputedEvaluation,
    realization: RuntimeOperationRealization.Direct,
    reachability: RuntimeOperationReachability.Open,
    provenanceHandle,
    claimPredicateKey: KernelVocabulary.RuntimeExpression.SourceObserverUsesAccessUse.key,
    drafts: getterAccesses.accessUses,
  });
  appendComputedAccessOperation(
    accessUses,
    records,
    getterPublication,
  );
  observedDependencies.push(...observedDependencyAccessUseDrafts(
    publication,
    getterAccesses.observedEffects,
    getterPublication.publications,
  ));

  const deepDrafts = site.dependency.deep === true
    ? controlledComputedDeepObservedDependencyDrafts(publication, site, typeSystem)
    : [];
  const targetProjector = RuntimeRootExpressionAccessTargetProjector.forCheckerType({
    store,
    expressionWorld,
    typeSystem,
    rootType: computedObserverOwnerType(site, typeSystem),
    sourceNode: site.getter.parent,
    localKey: `${local}:dependency-target`,
  });
  site.dependency.dependencyKeyReads.forEach((dependency, index) => {
    const operation = computedDependencyExpressionOperation(
      site,
      dependency,
    );
    const generated = deepDrafts.filter((draft) =>
      draft.spanStart === dependency.start && draft.spanEnd === dependency.end
    );
    const authored = computedDependencyKeyAccessOperation(
      site,
      dependency,
      operation,
      targetProjector,
    );
    const drafts: RuntimeSourceAccessUseDraft[] = [
      ...authored.drafts,
      ...generated.map((draft) => computedGeneratedDeepAccessDraft(site, dependency, draft)),
    ];
    const dependencyPublication = publishRuntimeSourceAccessUses({
      store,
      publication,
      local: `${local}:dependency-key:${index}`,
      ownerKind: RuntimeExpressionAccessOwnerKind.ComputedObserver,
      ownerProductHandle: observer.productHandle,
      ownerIdentityHandle: observer.identityHandle,
      ownerSourceAddressHandle: observer.addressHandle,
      operationKind: RuntimeExpressionOperationKind.ComputedDependencyKey,
      operationIndex: index,
      phase: RuntimeExpressionAccessPhase.ComputedEvaluation,
      realization: RuntimeOperationRealization.Direct,
      reachability: RuntimeOperationReachability.Open,
      provenanceHandle,
      claimPredicateKey: KernelVocabulary.RuntimeExpression.SourceObserverUsesAccessUse.key,
      drafts,
    });
    appendComputedAccessOperation(
      accessUses,
      records,
      dependencyPublication,
    );
    observedDependencies.push(...observedDependencyAccessUseDrafts(
      publication,
      authored.observedEffects,
      dependencyPublication.publications.slice(0, authored.drafts.length),
    ));
    generated.forEach((draft, generatedIndex) => {
      const generatedAccess = dependencyPublication.accessUses[authored.drafts.length + generatedIndex] ?? null;
      if (generatedAccess == null) {
        throw new Error(`Computed deep dependency '${draft.sourceName ?? dependency.key}' lost its generated access use.`);
      }
      observedDependencies.push({
        ...draft,
        accessUseProductHandle: generatedAccess.productHandle,
        accessUseSourceAddressHandle: generatedAccess.sourceAddressHandle,
      });
    });
  });

  site.dependency.dependencyFunctions.forEach((dependency, index) => {
    const effects = ProxyObservable.collectObservedAccessEffectDrafts(
      dependency,
      typeContext,
    );
    const dependencyAccesses = collectRuntimeTypeScriptAccessUseCollection({
      declaration: dependency,
      typeSystem,
      store,
      publication,
      observedEffects: effects,
      role: RuntimeExpressionAccessRole.DeclarativeDependency,
    });
    const dependencyPublication = publishRuntimeSourceAccessUses({
      store,
      publication,
      local: `${local}:dependency-function:${index}`,
      ownerKind: RuntimeExpressionAccessOwnerKind.ComputedObserver,
      ownerProductHandle: observer.productHandle,
      ownerIdentityHandle: observer.identityHandle,
      ownerSourceAddressHandle: observer.addressHandle,
      operationKind: RuntimeExpressionOperationKind.ComputedDependencyFunction,
      operationIndex: index,
      phase: RuntimeExpressionAccessPhase.ComputedEvaluation,
      realization: RuntimeOperationRealization.Direct,
      reachability: RuntimeOperationReachability.Open,
      provenanceHandle,
      claimPredicateKey: KernelVocabulary.RuntimeExpression.SourceObserverUsesAccessUse.key,
      drafts: dependencyAccesses.accessUses,
    });
    appendComputedAccessOperation(
      accessUses,
      records,
      dependencyPublication,
    );
    observedDependencies.push(...observedDependencyAccessUseDrafts(
      publication,
      dependencyAccesses.observedEffects,
      dependencyPublication.publications,
    ));
  });

  return {
    accessUses,
    observedDependencies,
    records,
  };
}

function appendComputedAccessOperation(
  accessUses: RuntimeExpressionAccessUse[],
  records: KernelStoreRecord[],
  publication: RuntimeSourceAccessUsePublication,
): void {
  accessUses.push(...publication.accessUses);
  records.push(...publication.records);
}

function computedDependencyKeyAccessOperation(
  site: ComputedObserverSourceSite,
  dependency: ComputedDependencyKeyRead,
  operation: ComputedDependencyExpressionOperation,
  targetProjector: RuntimeRootExpressionAccessTargetProjector | null,
): ComputedDependencyAccessOperation {
  if (operation.expression != null) {
    const rawDrafts = collectRuntimeTemplateAccessUseDrafts({
      expression: operation.expression,
    });
    if (rawDrafts.length > 0) {
      const drafts = rawDrafts.map((draft) => {
        const target = targetProjector?.project(draft.expression) ?? null;
        const open = site.dependency.dependencyMode === ComputedObservationDependencyMode.Open;
        return {
          ...draft,
          role: RuntimeExpressionAccessRole.DeclarativeDependency,
          coverage: open
            ? RuntimeExpressionAccessCoverage.Open
            : draft.coverage,
          coverageReason: open
            ? 'The computed dependency list contains a dynamic value in addition to this closed key.'
            : draft.coverageReason,
          tracking: RuntimeExpressionAccessTracking.Connectable,
          targetResolution: target?.resolution ?? RuntimeExpressionAccessTargetResolution.Open,
          targetLinks: target?.links ?? [],
        };
      });
      const draftByRaw = new Map(rawDrafts.map((draft, index) => [draft, drafts[index]!] as const));
      return {
        drafts,
        observedEffects: runtimeConnectableObservedAccessUseDrafts(
          rawDrafts,
          null,
          operation.expression,
        ).map((effect) => ({
          accessUse: draftByRaw.get(effect.accessUse)!,
          dependency: {
            ...effect.dependency,
            sourceFileAddressHandle: site.sourceFileAddressHandle,
          },
        })),
      };
    }
  }

  const span = sourceSpanFromBounds(
    dependency.start ?? site.start,
    dependency.end ?? site.end,
    new SourceFileRef(site.sourceFileAddressHandle, site.sourcePath),
  );
  return { drafts: [{
    origin: RuntimeExpressionAccessOrigin.Authored,
    accessForm: RuntimeExpressionAccessForm.Declarative,
    role: RuntimeExpressionAccessRole.DeclarativeDependency,
    scopeLookupAncestor: null,
    authoredScopeAncestor: null,
    callbackScopeDepth: null,
    lexicalLocal: false,
    executionQualifiers: [],
    minimumExecutions: RuntimeExpressionExecutionMinimum.One,
    maximumExecutions: RuntimeExpressionExecutionMaximum.One,
    coverage: site.dependency.dependencyMode === ComputedObservationDependencyMode.Open
      ? RuntimeExpressionAccessCoverage.Open
      : RuntimeExpressionAccessCoverage.Complete,
    coverageReason: site.dependency.dependencyMode === ComputedObservationDependencyMode.Open
      ? 'The computed dependency list contains a dynamic value in addition to this closed key.'
      : null,
    sourceSpan: span,
    nameSourceSpan: null,
    tracking: RuntimeExpressionAccessTracking.Connectable,
    targetResolution: RuntimeExpressionAccessTargetResolution.Open,
    targetLinks: [],
  }], observedEffects: [] };
}

function computedGeneratedDeepAccessDraft(
  site: ComputedObserverSourceSite,
  dependency: ComputedDependencyKeyRead,
  draft: RuntimeControlledComputedDeepObservedDependencyDraft,
): RuntimeSourceAccessUseDraft {
  const span = sourceSpanFromBounds(
    dependency.start ?? site.start,
    dependency.end ?? site.end,
    new SourceFileRef(site.sourceFileAddressHandle, site.sourcePath),
  );
  const targetSource = draft.observedMemberSourceAddressHandle ?? null;
  return {
    origin: RuntimeExpressionAccessOrigin.Generated,
    accessForm: RuntimeExpressionAccessForm.Declarative,
    role: RuntimeExpressionAccessRole.DeclarativeDependency,
    scopeLookupAncestor: null,
    authoredScopeAncestor: null,
    callbackScopeDepth: null,
    lexicalLocal: false,
    executionQualifiers: [],
    minimumExecutions: RuntimeExpressionExecutionMinimum.Zero,
    maximumExecutions: RuntimeExpressionExecutionMaximum.Many,
    coverage: RuntimeExpressionAccessCoverage.Open,
    coverageReason: 'Deep observation expands a bounded generated candidate graph from the authored dependency key.',
    sourceSpan: span,
    nameSourceSpan: null,
    tracking: RuntimeExpressionAccessTracking.Connectable,
    targetResolution: targetSource == null
      ? RuntimeExpressionAccessTargetResolution.Open
      : RuntimeExpressionAccessTargetResolution.Exact,
    targetLinks: targetSource == null
      ? []
      : [new RuntimeExpressionAccessTargetLink(null, null, null, null, targetSource)],
  };
}

function computedDependencyExpressionOperation(
  site: ComputedObserverSourceSite,
  dependency: ComputedDependencyKeyRead,
): ComputedDependencyExpressionOperation {
  const sourceText = dependency.start == null || dependency.end == null
    ? null
    : site.sourceFile.text.slice(dependency.start, dependency.end);
  const quoted = sourceText?.startsWith("'") === true
    || sourceText?.startsWith('"') === true
    || sourceText?.startsWith('`') === true;
  const contentStart = (dependency.start ?? site.start) + (quoted ? 1 : 0);
  const contentEnd = (dependency.end ?? site.end) - (quoted ? 1 : 0);
  const result = computedObserverExpressionParser.parse(
    dependency.key,
    'IsProperty',
    {
      baseSpan: sourceSpanFromBounds(
        contentStart,
        contentEnd,
        new SourceFileRef(site.sourceFileAddressHandle, site.sourcePath),
      ),
    },
  );
  if (
    result.kind !== ExpressionParseResultKind.ExpressionSuccess
    && result.kind !== ExpressionParseResultKind.EmptyExpressionSuccess
  ) {
    return {
      expression: null,
    };
  }
  return {
    expression: result.ast,
  };
}

function computedObserverOwnerType(
  site: ComputedObserverSourceSite,
  typeSystem: TypeSystemProject,
): ts.Type | null {
  const getter = typeSystem.readProgramNode(site.getter);
  const owner = getter?.parent ?? null;
  if (owner == null) return null;
  const type = typeSystem.readProgramTypeAtLocation(owner);
  // A class expression is a constructor value. Its instance getter must
  // join the same declaration identity as a read on new (class {...})().
  const symbol = type?.getSymbol();
  if (symbol && ts.isClassExpression(owner)
    && !site.getter.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.StaticKeyword)) {
    return typeSystem.checker.getDeclaredTypeOfSymbol(symbol);
  }
  return type;
}

function computedObserverMemberDeclarationIdentity(
  store: KernelStore,
  expressionWorld: CheckerExpressionTypeWorld,
  typeSystem: TypeSystemProject,
  site: ComputedObserverSourceSite,
  localKey: string,
  sourceAddressHandle: AddressHandle | null,
): IdentityHandle | null {
  if (site.memberName == null) {
    return null;
  }
  const ownerType = computedObserverOwnerType(site, typeSystem);
  const getter = typeSystem.readProgramNode(site.getter);
  if (ownerType == null || getter == null) {
    return null;
  }
  const ownerShape = expressionWorld.projector.ensureProjection({
    localKey: `${localKey}:owner`,
    checker: typeSystem.checker,
    type: ownerType,
    origin: CheckerTypeProjectionOrigin.TypeChecker,
    sourceNode: getter.parent,
    sourceAddressHandle,
    display: typeSystem.checker.typeToString(ownerType),
    memberProjection: CheckerTypeMemberProjectionPolicy.Lazy,
  });
  return new CheckerTypeShapeAccess(store, expressionWorld.projector)
    .memberValueAccess(ownerShape, site.memberName, `${localKey}:value`)
    .member
    ?.declarationIdentityHandle ?? null;
}

/*
 * Generated deep dependencies remain in the observation lane below. They are surfaced above as generated access uses,
 * never as authored source occurrences.
 */

function controlledComputedDeepObservedDependencyDrafts(
  publication: KernelPublicationContext,
  site: ComputedObserverSourceSite,
  typeSystem: TypeSystemProject,
): readonly RuntimeControlledComputedDeepObservedDependencyDraft[] {
  if (site.dependency.dependencyKeys.length === 0) {
    return [];
  }
  const getter = typeSystem.readProgramNode(site.getter);
  if (getter == null || !ts.isGetAccessorDeclaration(getter)) {
    return [];
  }
  const classNode = getter.parent;
  if (classNode == null || !(ts.isClassDeclaration(classNode) || ts.isClassExpression(classNode))) {
    return [];
  }
  const checker = typeSystem.checker;
  const classType = typeSystem.readProgramTypeAtLocation(classNode);
  if (classType == null) {
    return [];
  }
  const rows: RuntimeControlledComputedDeepObservedDependencyDraft[] = [];
  for (const dependency of site.dependency.dependencyKeyReads) {
    const path = simpleComputedDependencyPath(dependency.key);
    if (path.length === 0 || rows.length >= controlledComputedDeepMaxRows) {
      continue;
    }
    const dependencyType = typeForComputedDependencyPath(checker, classType, path, classNode);
    if (dependencyType == null) {
      continue;
    }
    collectControlledComputedDeepTypeDrafts(
      publication,
      checker,
      dependencyType,
      {
        sourceName: path.join('.'),
        sourceRootName: path[0] ?? null,
        sourceFileAddressHandle: site.sourceFileAddressHandle,
        spanStart: dependency.start,
        spanEnd: dependency.end,
      },
      rows,
      new Set<string>(),
      0,
    );
  }
  return rows;
}

function simpleComputedDependencyPath(key: string): readonly string[] {
  return /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/u.test(key)
    ? key.split('.')
    : [];
}

function typeForComputedDependencyPath(
  checker: ts.TypeChecker,
  rootType: ts.Type,
  path: readonly string[],
  location: ts.Node,
): ts.Type | null {
  let current: ts.Type | null = rootType;
  for (const segment of path) {
    if (current == null) {
      return null;
    }
    const property = checkerPropertySymbol(checker, current, segment);
    if (property == null) {
      return null;
    }
    current = checkerSymbolValueType(checker, property, location);
  }
  return current;
}

function collectControlledComputedDeepTypeDrafts(
  publication: KernelPublicationContext,
  checker: ts.TypeChecker,
  type: ts.Type,
  base: {
    readonly sourceName: string;
    readonly sourceRootName: string | null;
    readonly sourceFileAddressHandle: AddressHandle;
    readonly spanStart: number | null;
    readonly spanEnd: number | null;
  },
  rows: RuntimeControlledComputedDeepObservedDependencyDraft[],
  seen: Set<string>,
  depth: number,
): void {
  if (rows.length >= controlledComputedDeepMaxRows || depth >= controlledComputedDeepMaxDepth) {
    return;
  }
  for (const part of nonNullishTypeParts(checker, type)) {
    const seenKey = `${base.sourceName}:${checker.typeToString(part)}`;
    if (seen.has(seenKey)) {
      continue;
    }
    seen.add(seenKey);
    if (checkerDeepObservableCollectionType(checker, part)) {
      rows.push({
        dependencyKind: RuntimeObservedDependencyKind.DeepCollectionRead,
        expressionKind: 'ControlledComputedDeepObserver',
        sourceName: base.sourceName,
        sourceRootName: base.sourceRootName,
        memberName: null,
        keyExpression: null,
        methodName: 'observeCollection',
        sourceFileAddressHandle: base.sourceFileAddressHandle,
        spanStart: base.spanStart,
        spanEnd: base.spanEnd,
      });
      continue;
    }
    if (!checkerDeepObservableObjectType(part)) {
      continue;
    }
    for (const property of checker.getPropertiesOfType(part)) {
      if (rows.length >= controlledComputedDeepMaxRows) {
        return;
      }
      // ControlledComputedObserver walks Object.keys, not every checker symbol.
      if (!checkerSymbolHasStringKey(property) || !checkerDeepObservableProperty(property)) {
        continue;
      }
      const propertyName = property.getName();
      const propertyType = checkerSymbolValueType(checker, property);
      const sourceName = `${base.sourceName}.${propertyName}`;
      rows.push({
        dependencyKind: RuntimeObservedDependencyKind.DeepPropertyRead,
        expressionKind: 'ControlledComputedDeepObserver',
        sourceName,
        sourceRootName: base.sourceRootName,
        memberName: propertyName,
        keyExpression: null,
        methodName: null,
        ...observedMemberSourceFields(observedMemberSourceForCheckerSymbol(
          publication,
          checker,
          property,
        )),
        sourceFileAddressHandle: base.sourceFileAddressHandle,
        spanStart: base.spanStart,
        spanEnd: base.spanEnd,
      });
      if (propertyType != null) {
        collectControlledComputedDeepTypeDrafts(
          publication,
          checker,
          propertyType,
          {
            ...base,
            sourceName,
          },
          rows,
          seen,
          depth + 1,
        );
      }
    }
  }
}

function nonNullishTypeParts(
  checker: ts.TypeChecker,
  type: ts.Type,
): readonly ts.Type[] {
  return type.isUnion()
    ? type.types.filter((part) => !checkerNullishType(checker, part))
    : checkerNullishType(checker, type) ? [] : [type];
}

function checkerDeepObservableCollectionType(
  checker: ts.TypeChecker,
  type: ts.Type,
): boolean {
  return checkerArrayMapSetCollectionType(checker, type);
}

function checkerDeepObservableObjectType(
  type: ts.Type,
): boolean {
  return (type.flags & ts.TypeFlags.Object) !== 0;
}

function checkerDeepObservableProperty(
  property: ts.Symbol,
): boolean {
  const declaration = firstSymbolDeclaration(property);
  if (declaration == null) {
    return false;
  }
  return ts.isPropertyDeclaration(declaration)
    || ts.isPropertySignature(declaration)
    || ts.isPropertyAssignment(declaration)
    || ts.isShorthandPropertyAssignment(declaration);
}

function computedObserverObservedDependencyForDraft(
  store: KernelStore,
  publicationContext: KernelPublicationContext,
  local: string,
  observer: {
    readonly observerKind: ComputedObserverRuntimeKind;
    readonly productHandle: ProductHandle;
    readonly identityHandle: IdentityHandle;
    readonly addressHandle: AddressHandle;
  },
  draft: RuntimeObservedDependencyAccessUseDraft,
  index: number,
  provenanceHandle: ProvenanceHandle,
): ComputedObserverObservedDependencyPublication {
  const occurrence = runtimeObservedDependencyOccurrence({
    dependency: draft,
    scope: null,
  });
  const dependencyPublication = sourceObservedDependencyRecords({
    store,
    local,
    owner: observer,
    occurrence,
    index,
    provenanceHandle,
    claimPredicateKey: KernelVocabulary.Observation.SourceObserverUsesObservedDependency.key,
    claimLocalName: 'source-observer-uses-observed-dependency',
  });
  const detail = new ComputedObserverObservedDependency(
    dependencyPublication.productHandle,
    dependencyPublication.identityHandle,
    observer,
    occurrence,
  );
  return {
    detail,
    records: dependencyPublication.records,
  };
}

function computedObserverSourceSummary(
  site: ComputedObserverSourceSite,
): string {
  return `${site.observerKind} source for ${site.className ?? '<class>'}.${site.memberName ?? '<getter>'} uses ${site.dependency.dependencyMode}.`;
}

function computedObserverSourceLocalKey(
  project: ProjectBootFrame,
  site: ComputedObserverSourceSite,
  index: number,
): string {
  return [
    'computed-observer-source',
    localKeyPart(project.projectKey),
    localKeyPart(site.sourcePath),
    site.start,
    site.end,
    index,
  ].join(':');
}

function classNameForGetter(
  getter: ts.GetAccessorDeclaration,
): string | null {
  const parent = getter.parent;
  return parent != null && (ts.isClassDeclaration(parent) || ts.isClassExpression(parent))
    ? parent.name?.text ?? null
    : null;
}
