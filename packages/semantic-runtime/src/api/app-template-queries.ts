import path from 'node:path';
import { templateBindingCounts } from './binding-projections.js';
import type { PeerRenameLimit, PeerTemplateMember } from './template-rename-workspace.js';
import { templateReceiverRenameRisk, templateRenameDestinationConflict } from './template-rename-destination.js';
import { declarationSourcesForSymbol, sharedMemberOutsideRename } from './template-rename-member.js';
import { attributeRenameUseConflict, resourceRenameDestinationConflict } from './resource-rename-destination.js';
import { incompleteExpressionReads } from './incomplete-expression-reads.js';
import { templateStructuralKeys } from './template-structural-keys.js';
import { notificationRename } from './notification-rename.js';
import { dependencyRefusal, dependencyRename } from './dependency-rename.js';
import { watcherRenameEvidence } from './watcher-rename.js';
import { controllerRenameConflict } from './controller-rename-conflict.js';
import { letAccessMayParticipate, letDeclarationRename, uncertainLetMembers } from './let-authority.js';
import { conditionalListenerReceiver, uncertainListenerMember } from './listener-authority.js';
import { bindingUncertainty, uncertainBindingAtCursor } from './template-binding-uncertainty.js';
import { uncertainLetAccess, uncertainLetTargets, type UncertainLetTarget } from '../template/let-target-authority.js';
import { CheckerTypeShapeAccess, exclusivelyNumericKey } from '../type-system/checker-type-shape-access.js';
import ts from 'typescript';
import type { ProjectBootFrame } from '../boot/frames.js';
import { bindingContextSlotTargetTypeSourceMember } from '../configuration/binding-scope-slot-projector.js';
import { ConfigurationProductDetails } from '../configuration/product-details.js';
import {
  projectSourceAdmissionForHostPath,
  semanticSourceReferenceHostPath,
} from '../boot/source-ownership.js';
import type { KernelStore } from '../kernel/store.js';
import { SourceFileRole, SourceSpanRole } from '../kernel/address.js';
import { sourceSpanAddressForAddress } from '../kernel/source-address.js';
import {
  AuthoredSourceTextCache,
  authoredSourcePositionForOffset,
} from '../kernel/authored-source-text.js';
import type {
  AddressHandle,
  HotDetailHandle,
  IdentityHandle,
  ProductHandle,
} from '../kernel/handles.js';
import { TypeScriptDeclarationIdentity } from '../kernel/identity.js';
import type { AureliaAppWorldProjectEmission } from '../configuration/app-world-project-pass.js';
import {
  diagnosticRepairAffordanceForSuggestion,
} from '../diagnostic-action/action.js';
import {
  ConfigurationStepKind,
  type ConfigurationStep,
} from '../configuration/configuration-sequence.js';
import {
  FrameworkCapabilityAdmissionState,
  FrameworkCapabilityAvailabilityState,
  type FrameworkCapabilityDemand,
} from '../framework/capability-demand.js';
import { isFrameworkRegistrationCapability } from '../registration/framework-registration-manifest.js';
import {
  aureliaEntrypointRegistrationExpressionText,
} from '../source-plan/aurelia-entrypoint-source-plan.js';
import {
  aureliaFrameworkRegistrationAdmissionSource,
  type AureliaFrameworkRegistrationAdmissionSource,
} from '../source-plan/aurelia-framework-registration-admission-source.js';
import {
  planFrameworkRegistrationSourceOperations,
  type TypeScriptSourceOperationEdit,
} from '../source-plan/typescript-source-operation.js';
import {
  templateResourceCursorSelections,
  readSemanticTemplateCursorInfo,
  readSemanticTemplateCompletions,
  readSemanticTemplateDiagnostics,
  readTemplateDiagnosticProjection,
  readTemplateCursorOwnerContext,
  scanTemplateDiagnostics,
  sharedTemplateSources,
} from './template-completion.js';
import { SourceTextCursor } from '../inquiry/locus.js';
import { canonicalTypeSystemSourcePath } from '../type-system/source-file-path.js';
import { resolveSemanticSourceCursor } from './source-cursor.js';
import { navigationContextAt } from '../router/navigation-context.js';
import { navigationContextOpen } from './navigation-context.js';
import { routeParameterKey } from './route-parameter-key.js';
import { templateParameterRead } from './template-parameter-read.js';
import {
  compilerWorldLabel,
  describeAddress,
  semanticExactSourceReference,
  semanticSourceReferenceMatchesFilePath,
  semanticSourceReferenceContainsFileOffset,
  sourceReferenceForParserSpan,
  sourceReferenceForProjectTsNode,
  sourceReferenceForProjectTypeScriptSpan,
} from './source-reference.js';
import {
  answer,
  COMPLETE_COLLECTION_ANSWER_OPTIONS,
  includeHandles,
  NON_APPLICABLE_ANSWER_OPTIONS,
  pageRows,
} from './answer-helpers.js';
import {
  SemanticRuntimeAnswerCoverage,
  SemanticRuntimeAnswerSelection,
  SemanticRuntimeDetail,
  SemanticRuntimeAnswerResult,
  type SemanticAppQuery,
  type SemanticRuntimeAnswer,
  type SemanticRuntimePageInput,
  type SemanticTemplateCompilationResult,
  type SemanticTemplateCompilationRow,
  type SemanticTemplateCompletionResult,
  SemanticTemplateCodeActionEditKind,
  type SemanticTemplateCodeActionEdits,
  type SemanticTemplateCodeActionEditRow,
  type SemanticTemplateCodeActionRow,
  type SemanticTemplateCodeActionsResult,
  type SemanticTemplateCursorInfoResult,
  type SemanticTemplateCursorOwnerContext,
  type SemanticTemplateDiagnosticRow,
  type SemanticTemplateDiagnosticsResult,
  type SemanticTemplateFoldingRangesResult,
  SemanticTemplateInlayHintKind,
  type SemanticTemplateInlayHintRow,
  type SemanticTemplateInlayHintsResult,
  SemanticTemplateBindableDeclarationKind,
  SemanticTemplateBindableAttributeSourceKind,
  SemanticTemplateReferenceKind,
  SemanticTemplateReferenceCandidateReason,
  SemanticTemplateResourceDeclarationKind,
  SemanticTemplateResourceUsageKind,
  type SemanticTemplateReferenceRow,
  type SemanticTemplateReferencesResult,
  SemanticTemplateRenameEditKind,
  type SemanticTemplateRenameEditRow,
  SemanticTemplateRenameStatus,
  type SemanticTemplateRenameResult,
  SemanticTemplateRenameUnavailableReason,
  type SemanticTemplateSemanticTokensResult,
} from './contracts.js';
import {
  readTemplateSemanticTokenRows,
} from './template-semantic-tokens.js';
import {
  readTemplateFoldingRangeRows,
} from './template-folding-ranges.js';
import type {
  SemanticSourceReference,
} from './source-reference.js';
import {
  capturedAttributeSyntaxForDynamicInstruction,
  ResourceLocalBindings,
  resourceLocalBindingSourceOperations,
  resourceLocalRuntimeBindings,
  resourceLocalDynamicTemplateInstructions,
  resourceLocalCompilerReachableHtmlAttributeProductHandles,
  resourceLocalAuthoredTemplateValueSites,
} from '../template/runtime-resource-ownership.js';
import {
  resourceLocalEffectiveTemplateExpressionParses,
} from '../template/template-expression-selection.js';
import {
  HydrateAttributeInstruction,
  HydrateElementInstruction,
  TemplateBindingMode,
} from '../template/instruction-ir.js';
import {
  HtmlElement,
  htmlElementAttributeOwnersByElementProduct,
} from '../template/html-ir.js';
import {
  BuiltInBindingCommandName,
} from '../template/built-in-syntax.js';
import {
  PropertyBinding,
  SpreadValueBinding,
} from '../template/runtime-binding.js';
import { htmlAsciiLowercase } from '../template/html-ascii.js';
import { TemplateProductDetails } from '../template/product-details.js';
import { AttributeClassificationKind } from '../template/attribute-syntax.js';
import type { BindingCommandExecutable } from '../template/binding-command-execution.js';
import { isAureliaExpressionIdentifier } from '../expression/expression-scanner.js';
import type { ExpressionAstNode } from '../expression/ast.js';
import { bindableAttributeNameForProperty } from '../resources/bindable-attribute.js';
import { CustomAttributeDefinition } from '../resources/custom-attribute-definition.js';
import type { BindableDefinitionReference } from '../resources/bindable-definition.js';
import type { TemplateBindableReference } from '../template/compiler-world-reference.js';
import {
  NamedResourceDefinitionContributionKind,
  ResourceDefinitionKind,
  resourceKindsShareRegistrationIdentity,
} from '../resources/resource-kind.js';
import {
  resourceDefinitionNameNavigationAddressHandle,
  resourceDefinitionNameSourceAddressHandle,
  taxonomyResourceKindForDefinition,
  type FullResourceDefinition,
} from '../resources/resource-definition.js';
import { ResourceProductDetails } from '../resources/product-details.js';
import { TypeSystemHotDetails, TypeSystemProductDetails } from '../type-system/product-details.js';
import { CheckerIndexedAccessKeyKind } from '../type-system/type-shape.js';
import { checkerClassHasUnresolvedBase } from '../type-system/checker-related-types.js';
import { checkerPropertySymbol } from '../type-system/checker-node-helpers.js';
import { checkerTypeMemberValueSourceAddressHandle } from '../type-system/checker-type-member-source.js';
import {
  relatedMemberReferenceCount,
  TypeSystemRelatedMemberFamilyReadState,
  TypeSystemRelatedMemberRenameState,
  type TypeSystemRelatedMemberFamily,
  type TypeSystemRelatedMemberFamilyRead,
} from '../type-system/related-member-symbols.js';
import {
  findVisibleTemplateResource,
  readVisibleTemplateResourceDefinition,
} from '../template/compiler-resource-lookup.js';
import { TemplateSpecialAttributeName } from '../template/special-attribute-source.js';
import { runtimeAttributeName } from '../template/runtime-dom-name.js';
import { exactTemplateSourceTextForSourceSpan } from '../resources/template-source-text.js';
import { namedRefTargetController } from '../template/runtime-ref-target.js';
import { runtimeAcceptedBindingExpressionAstForParse } from '../template/expression-parse-projection.js';
import { readTemplateExpressionParse } from '../template/expression-parse-product.js';
import { visitExpressionAstNodes } from '../expression/parse-result-inspection.js';
import {
  expressionResourceOccurrences,
  isBindingBehaviorOccurrence,
  isValueConverterOccurrence,
} from '../template/expression-resource-occurrence.js';
import type { RuntimeBindingObservedDependency } from '../observation/runtime-binding-observation.js';
import {
  RuntimeExpressionAccessForm,
  RuntimeExpressionAccessTargetResolution,
  type RuntimeExpressionAccessTargetLink,
  type RuntimeExpressionAccessUse,
} from '../runtime-expression/runtime-expression-access-use.js';
import type {
  RuntimeBindingExpressionAccessResolution,
} from '../runtime-expression/runtime-binding-expression-access-resolution.js';

type TemplateResourceEmission = AureliaAppWorldProjectEmission['templates']['resources'][number];
type TemplateCompilationLane = SemanticTemplateCompilationRow['compilationLane'];

export class SemanticAppTemplateQueries {
  private readonly sourceTextCache: AuthoredSourceTextCache;

  constructor(
    private readonly emission: AureliaAppWorldProjectEmission,
    private readonly requireGenerationCurrent: () => void,
    private readonly store: KernelStore,
    private readonly workspaceRootDir: string,
    private readonly projectRootDir: string,
    private readonly peerRenameLimit?: (
      sources: readonly (SemanticSourceReference | null)[], member?: PeerTemplateMember,
    ) => PeerRenameLimit | null,
  ) {
    this.sourceTextCache = new AuthoredSourceTextCache('', emission.project.inputGeneration.host);
  }

  templateCompilations(
    page?: SemanticRuntimePageInput,
    detail: SemanticRuntimeDetail | `${SemanticRuntimeDetail}` = SemanticRuntimeDetail.Compact,
  ): SemanticRuntimeAnswer<SemanticTemplateCompilationResult> {
    this.requireCurrentGeneration();
    const handles = includeHandles(detail);
    const rows = [
      ...templateCompilationRows(this.store, this.emission.templates.resources, 'app-runtime', handles),
      ...templateCompilationRows(this.store, this.emission.templates.authoringResources, 'authoring', handles),
    ]
      .sort((left, right) =>
        left.definitionName.localeCompare(right.definitionName)
        || left.compilationLane.localeCompare(right.compilationLane)
      );
    const paged = pageRows(rows, page);
    return answer(
      SemanticRuntimeAnswerResult.Answered,
      `Returned ${paged.rows.length} of ${rows.length} compiled template row(s).`,
      { rows: paged.rows },
      { ...COMPLETE_COLLECTION_ANSWER_OPTIONS, page: paged.page },
    );
  }

  templateCompletions(
    query: SemanticAppQuery,
  ): SemanticRuntimeAnswer<SemanticTemplateCompletionResult> {
    this.requireCurrentGeneration();
    return readSemanticTemplateCompletions(
      this.store,
      this.workspaceRootDir,
      this.projectRootDir,
      this.emission,
      query.cursor,
      query.page,
      query.detail ?? SemanticRuntimeDetail.Compact,
    );
  }

  templateCursorInfo(
    query: SemanticAppQuery,
  ): SemanticRuntimeAnswer<SemanticTemplateCursorInfoResult> {
    this.requireCurrentGeneration();
    return readSemanticTemplateCursorInfo(
      this.store,
      this.workspaceRootDir,
      this.projectRootDir,
      this.emission,
      query.cursor,
      query.detail ?? SemanticRuntimeDetail.Compact,
      query.diagnosticProjection,
      query,
    ).answer;
  }

  templateReferences(
    input: SemanticAppQuery,
  ): SemanticRuntimeAnswer<SemanticTemplateReferencesResult> {
    this.requireCurrentGeneration();
    const query = this.queryWithResolvedCursor(input);
    const read = query.cursor == null ? null : this.templateReferenceContexts(
      query, includeHandles(query.detail ?? SemanticRuntimeDetail.Compact),
    );
    if (read?.uncertain) {
      const { name, summary, coverage, editBlocker } = read.uncertain;
      return answer(SemanticRuntimeAnswerResult.Answered, summary, {
        displayText: summary, origin: 'template', selectedMemberName: name, targetSource: null,
        rows: [], candidateRows: [], editBlocker,
      }, {
        selection: SemanticRuntimeAnswerSelection.Ambiguous, coverage,
        page: pageRows([], query.page).page,
      });
    }
    const context = read == null ? null : activeTemplateReferenceContext(read.contexts, query.cursor)
      ?? this.templateOpenMemberReferenceContext(query, read.selection, read.handles, read.accessSites);
    const limitation = this.referenceCoverageLimit();
    if (context == null) {
      // Check the continuation even when an edit has removed the selected symbol.
      const page = query.page?.cursor == null ? null : pageRows([], query.page).page;
      const invalid = query.cursor == null;
      const message = invalid
        ? 'References require a valid in-bounds source cursor.'
        : 'No source-backed template member is selected at this cursor.';
      return answer(
        invalid ? SemanticRuntimeAnswerResult.Invalid : SemanticRuntimeAnswerResult.Answered,
        message,
        {
          displayText: page?.cursorProblem?.message ?? message,
          origin: null,
          selectedMemberName: null,
          targetSource: null,
          rows: [],
          candidateRows: [],
        },
        {
          page,
          selection: invalid ? SemanticRuntimeAnswerSelection.NotApplicable : SemanticRuntimeAnswerSelection.Absent,
          coverage: invalid ? SemanticRuntimeAnswerCoverage.NotApplicable
            : limitation == null ? SemanticRuntimeAnswerCoverage.Complete : SemanticRuntimeAnswerCoverage.Truncated,
        },
      );
    }

    // Only the template site rows can land in the authored HTML file.
    // At a script cursor, the related TS family can also supply local rows.
    const origin = query.originDocumentOnly && query.cursor ? query.cursor.filePath : null;
    const inScope = (row: SemanticTemplateReferenceRow) => origin == null
      || semanticSourceReferenceMatchesFilePath(semanticExactSourceReference(row.source), origin);
    const relatedMemberRead = origin?.endsWith('.html') ? null : this.referenceFamily(context);
    // References and rename consume the same TypeScript-owned related-symbol family. The API layer
    // projects that family; it does not rediscover member relations by scanning equal symbols.
    const tsUsageRows = relatedMemberRead?.family == null
      ? []
      : typeScriptRelatedMemberReferenceRows(
        this.emission.project,
        relatedMemberRead.family,
          context.selectedMemberName,
          context.targetSource,
        );
    const dependencies = relatedMemberRead && isBindablePropertyRenameSurface(context.renameSurface)
      ? dependencyRename(this.emission, context.targetSource, relatedMemberRead.family, context.selectedMemberName, null)
      : null;
    const candidates = [...context.candidateRows, ...dependencies?.candidates ?? []];
    const candidateRows = uniqueSortedTemplateReferenceRows(origin == null ? candidates : candidates.filter(inScope));
    const route = relatedMemberRead && routeParameterKey(this.emission, context.targetSource, relatedMemberRead.family, context.selectedMemberName);
    const editBlocker = context.referenceBlocker?.editBlocker ?? (route ? 'route-parameter-key'
      : dependencies?.blocker ? 'observation-target-unverified' : null);
    const allRows = [...uniqueTemplateReferenceRows([...context.rows, ...tsUsageRows, ...dependencies?.rows ?? []])]
      .sort((left, right) =>
        (left.source?.path ?? '').localeCompare(right.source?.path ?? '')
        || (left.source?.start ?? -1) - (right.source?.start ?? -1)
        || left.referenceKind.localeCompare(right.referenceKind)
      );
    const rows = allRows.filter(row => inScope(row)
      && (query.includeDeclaration || row.referenceKind !== SemanticTemplateReferenceKind.Declaration));
    const paged = pageRows(rows, query.page);
    return answer(
      SemanticRuntimeAnswerResult.Answered,
      `Returned ${paged.rows.length} of ${rows.length} template reference row(s).`,
      {
        displayText: `${rows.length} template reference row(s) for ${context.selectedMemberName}.`
          + (origin == null ? '' : ' Only the cursor document was requested.')
          + (limitation == null ? '' : ' ' + limitation)
          + (route ? ' ' + routeKeyRefusal(context.selectedMemberName) : '')
          + (relatedMemberRead?.family?.rename.state === TypeSystemRelatedMemberRenameState.Incomplete
            ? ' ' + relatedMemberRead.family.rename.reason : '')
          + (context.referenceBlocker?.coverage === SemanticRuntimeAnswerCoverage.Open ? ' ' + context.referenceBlocker.summary : '')
          + (dependencies?.blocker ? ' ' + dependencyRefusal(dependencies.blocker, context.selectedMemberName, null) : ''),
        origin: context.origin ?? 'template',
        ...(editBlocker ? { editBlocker } : {}),
        selectedMemberName: context.selectedMemberName,
        targetSource: context.targetSource,
        rows: paged.rows,
        candidateRows,
      },
      {
        page: paged.page,
        selection: SemanticRuntimeAnswerSelection.Exact,
        coverage: limitation != null ? SemanticRuntimeAnswerCoverage.Truncated : origin != null || context.forceOpen
          || context.referenceBlocker?.coverage === SemanticRuntimeAnswerCoverage.Open
          || relatedMemberRead?.family?.rename.state === TypeSystemRelatedMemberRenameState.Incomplete
          || candidateRows.length > 0
          || (relatedMemberRead != null && relatedMemberRead.state !== TypeSystemRelatedMemberFamilyReadState.Complete)
          ? SemanticRuntimeAnswerCoverage.Open
          : SemanticRuntimeAnswerCoverage.Complete,
      },
    );
  }

  templateRename(
    input: SemanticAppQuery,
  ): SemanticRuntimeAnswer<SemanticTemplateRenameResult> {
    this.requireCurrentGeneration();
    const query = this.queryWithResolvedCursor(input);
    if (query.cursor == null) return invalidRenameCursor();
    const detail = query.detail ?? SemanticRuntimeDetail.Compact;
    const handles = includeHandles(detail);
    const read = this.templateReferenceContexts({ ...query, includeDeclaration: true }, handles);
    if (read.uncertain) {
      const { name, reason, summary, source, coverage, editBlocker } = read.uncertain;
      return templateRenameUnavailable(reason, summary, name, null, source,
        SemanticTemplateRenameStatus.NotAvailable, coverage, { editBlocker, blockingSource: source });
    }
    return this.planTemplateRename(query, read.contexts);
  }

  private planTemplateRename(
    query: SemanticAppQuery,
    contexts: readonly TemplateReferenceContext[],
  ): SemanticRuntimeAnswer<SemanticTemplateRenameResult> {
    const selected = activeTemplateRenameContext(contexts, query.cursor);
    if (selected == null) {
      for (const candidate of contexts) {
        if (!candidate.referenceBlocker) continue;
        const row = activeRenameRow(candidate.candidateRows, query.cursor);
        if (row) return this.renameFamilyRefusal(candidate, row.source)!;
      }
      const context = contexts[0] ?? null;
      const reason = context == null
        ? SemanticTemplateRenameUnavailableReason.NoSourceBackedMember
        : SemanticTemplateRenameUnavailableReason.CursorNotOnRenameableReference;
      return templateRenameUnavailable(
        reason,
        context == null
          ? 'No source-backed template member is selected at this cursor.'
          : 'The cursor is not on a renameable template reference for the selected member.',
        context?.selectedMemberName ?? null,
        context?.targetSource ?? null,
        null,
      );
    }
    const { context, activeSource, activeRow } = selected;
    if (this.emission.project.projectConfiguration.unappliedSourceScope) {
      return this.unappliedScopeRefusal(context, activeSource);
    }
    const refusal = this.renameFamilyRefusal(context, activeSource, query.newName);
    if (refusal != null) return refusal;
    if (activeRow.referenceKind === SemanticTemplateReferenceKind.BindableAttribute
      && activeRow.bindableAttributeSourceKind === SemanticTemplateBindableAttributeSourceKind.ExplicitAlias
      && context.renameSurface !== TemplateRenameSurface.BindableAttributeAlias) {
      return templateRenameUnavailable(
        SemanticTemplateRenameUnavailableReason.NoSourceBackedMember,
        'The public attribute has no single editable alias declaration. To rename its backing property, select the member instead.',
        context.selectedMemberName, context.targetSource, activeSource,
      );
    }

    if (context.renameSurface === TemplateRenameSurface.UnsupportedResource) {
      return templateRenameUnavailable(
        SemanticTemplateRenameUnavailableReason.UnsupportedResourceKind,
        `Resource '${context.selectedMemberName}' is not renameable from this template position.`,
        context.selectedMemberName,
        context.targetSource,
        activeSource,
      );
    }

    if (!semanticEditSourceIsEditable(this.emission, activeSource)) {
      return templateRenameUnavailable(
        SemanticTemplateRenameUnavailableReason.SourceNotEditable,
        `The selected source for '${context.selectedMemberName}' is readable but is not an editable authored project source.`,
        context.selectedMemberName,
        context.targetSource,
        activeSource,
      );
    }

    if (isResourceRenameSurface(context.renameSurface) && !context.hasDeclarationSource) {
      return templateRenameUnavailable(
        SemanticTemplateRenameUnavailableReason.ResourceNameHasNoAuthoredSource,
        `Resource name '${context.selectedMemberName}' is convention-derived or otherwise has no authored name token to rename.`,
        context.selectedMemberName,
        context.targetSource,
        activeSource,
      );
    }
    if (isResourceRenameSurface(context.renameSurface) && !context.hasEditableDeclarationSource) {
      return templateRenameUnavailable(
        SemanticTemplateRenameUnavailableReason.SourceNotEditable,
        `Resource name '${context.selectedMemberName}' is declared in a readable source that this project may not edit.`,
        context.selectedMemberName,
        context.targetSource,
        activeSource,
        SemanticTemplateRenameStatus.NotAvailable,
        SemanticRuntimeAnswerCoverage.Complete,
        { editBlocker: 'resource-declaration-not-editable' },
      );
    }

    const placeholder = context.selectedMemberName;
    const newName = query.newName ?? null;
    if (newName != null && !isValidRenameName(newName, context.renameSurface)) {
      return templateRenameUnavailable(
        SemanticTemplateRenameUnavailableReason.InvalidNewName,
        invalidRenameNameMessage(newName, context.renameSurface),
        context.selectedMemberName,
        context.targetSource,
        activeSource,
        SemanticTemplateRenameStatus.InvalidName,
      );
    }
    if (context.resource) {
      const use = attributeRenameUseConflict(this.store, this.emission, context.resource, newName);
      if (use) return templateRenameUnavailable(
        use.implicit ? SemanticTemplateRenameUnavailableReason.SourceNotEditable : SemanticTemplateRenameUnavailableReason.NameConflict,
        use.message, placeholder, context.targetSource, activeSource,
      );
      const conflict = newName && resourceRenameDestinationConflict(this.store, this.emission, context.resource, newName);
      if (conflict) return templateRenameUnavailable(
        SemanticTemplateRenameUnavailableReason.NameConflict, conflict, placeholder, context.targetSource, activeSource,
      );
    }
    const relatedMemberRead = context.includeTypeScriptReferences
      ? typeScriptRelatedMemberFamilyRead(this.emission, context.targetSource, newName ?? undefined)
      : null;
    const effects = relatedMemberRead && isBindablePropertyRenameSurface(context.renameSurface)
      ? this.memberRenameEffects(context, relatedMemberRead, newName, activeSource) : null;
    if (effects?.refusal) return effects.refusal;
    const callbackFamilyReads = effects?.callbacks ?? [];
    if (context.candidateRows.length > 0) {
      return templateRenameUnavailable(
        SemanticTemplateRenameUnavailableReason.UnresolvedCandidates,
        unresolvedCandidateRenameSummary(placeholder, context.candidateRows),
        context.selectedMemberName,
        context.targetSource,
        activeSource,
        SemanticTemplateRenameStatus.NotAvailable,
        SemanticRuntimeAnswerCoverage.Open,
        {
          candidateRows: context.candidateRows,
          templateReferenceCount: context.templateUsageRows.length,
          typeScriptReferenceCount: relatedMemberReferenceCount(relatedMemberRead, callbackFamilyReads),
        },
      );
    }
    const blocker = relatedMemberRead == null
      ? firstTypeScriptRenameBlocker(callbackFamilyReads, `${placeholder}Changed callback`)
      : typeScriptRenameBlocker(relatedMemberRead, placeholder)
        ?? firstTypeScriptRenameBlocker(callbackFamilyReads, `${placeholder}Changed callback`);
    if (blocker != null) {
      return templateRenameUnavailable(
        blocker.reason,
        blocker.summary,
        context.selectedMemberName,
        context.targetSource,
        activeSource,
        SemanticTemplateRenameStatus.NotAvailable,
        blocker.coverage,
      );
    }

    const local = !context.includeTypeScriptReferences && context.renameSurface === TemplateRenameSurface.Member && newName != null
      ? letDeclarationRename(this.store, this.emission, newName, source => sourceReferencesMatchExactSpan(source, context.targetSource))
      : null;
    if (local?.problem) return templateRenameUnavailable(
      SemanticTemplateRenameUnavailableReason.UnresolvedCandidates, local.problem, placeholder, context.targetSource, activeSource,
      SemanticTemplateRenameStatus.NotAvailable, SemanticRuntimeAnswerCoverage.Open, { editBlocker: 'let-target-unverified' },
    );
    const renameRows = context.rows.filter((row) =>
      (local != null && row.referenceKind === SemanticTemplateReferenceKind.Declaration)
      || referenceRowNeedsTemplateRenameEdit(row, context.renameSurface, context.selectedMemberName)
    );
    const editRefusal = this.renameRowRefusal(renameRows, 'Rename');
    if (editRefusal != null) {
      return templateRenameUnavailable(
        editRefusal.reason,
        editRefusal.summary,
        context.selectedMemberName,
        context.targetSource,
        activeSource,
      );
    }

    const { refusal: shared } = this.workspaceRenameReview(context, activeSource);
    if (shared) return shared;

    if (newName == null) {
      return answer(
        SemanticRuntimeAnswerResult.Answered,
        `Rename is available for ${placeholder}.`,
        {
          displayText: `Rename is available for ${placeholder}.`,
          status: SemanticTemplateRenameStatus.Available,
          reason: null,
          selectedMemberName: context.selectedMemberName,
          placeholder,
          targetSource: context.targetSource,
          activeSource,
          edits: [],
          candidateRows: context.candidateRows,
          templateReferenceCount: context.templateUsageRows.length,
          typeScriptReferenceCount: 0,
        },
        {
          selection: SemanticRuntimeAnswerSelection.Exact,
          coverage: SemanticRuntimeAnswerCoverage.Complete,
        },
      );
    }

    const provenTypeScriptEdits = relatedMemberRead?.family == null
      ? []
      : typeScriptRelatedMemberRenameEdits(this.emission.project, relatedMemberRead.family, newName);
    const conventionCallbackEdits = uniqueTemplateRenameEditRows(
      callbackFamilyReads.flatMap((read) =>
        typeScriptRelatedMemberRenameEdits(this.emission.project, read.family!, `${newName}Changed`)
      ),
    );
    // Reference rows carry authored token sources, so each edit replaces exactly the token.
    const templateEdits = renameRows
      .map((row) => {
        const editKind = local == null ? templateRenameEditKindForReferenceRow(row, context.renameSurface)
          : row.referenceKind === SemanticTemplateReferenceKind.Declaration
            ? SemanticTemplateRenameEditKind.TemplateLocalDeclaration : SemanticTemplateRenameEditKind.TemplateLocalUsage;
        const oldText = this.authoredTextForSource(row.source) ?? row.name;
        return templateRenameEditRow(
          editKind,
          row.source,
          oldText,
          local?.attribute && editKind === SemanticTemplateRenameEditKind.TemplateLocalDeclaration ? local.attribute
            : templateRenameNewText(row, context.renameSurface, editKind, oldText, newName),
        );
      });
    const typeScriptLikeEdits = uniqueTemplateRenameEditRows([
      ...provenTypeScriptEdits,
      ...conventionCallbackEdits,
      ...(effects?.edits ?? []),
    ]);
    const edits = [...uniqueTemplateRenameEditRows([...typeScriptLikeEdits, ...templateEdits])]
      .sort((left, right) =>
        (left.source?.path ?? '').localeCompare(right.source?.path ?? '')
        || (left.source?.start ?? -1) - (right.source?.start ?? -1)
        || left.editKind.localeCompare(right.editKind)
      );

    if (isBindablePropertyRenameSurface(context.renameSurface) || context.renameSurface === TemplateRenameSurface.BindableAttributeAlias) {
      const conflict = templateRenameDestinationConflict(
        this.store, this.emission, placeholder, newName, context.targetSource, edits,
        context.renameSurface === TemplateRenameSurface.BindableAttributeAlias ? 'attribute' : 'member',
      );
      if (conflict != null) return templateRenameUnavailable(
        SemanticTemplateRenameUnavailableReason.NameConflict, conflict, placeholder, context.targetSource, activeSource,
      );
    }

    return answer(
      SemanticRuntimeAnswerResult.Answered,
      `Prepared ${edits.length} rename edit(s) for ${placeholder}.`,
      {
        displayText: `${edits.length} rename edit(s) for ${placeholder}.`,
        status: SemanticTemplateRenameStatus.Available,
        reason: null,
        selectedMemberName: context.selectedMemberName,
        placeholder,
        targetSource: context.targetSource,
        activeSource,
        edits,
        ...(isBindablePropertyRenameSurface(context.renameSurface)
          ? { preservedAliases: preservedBindableAliases(context.templateUsageRows) } : {}),
        candidateRows: context.candidateRows,
        templateReferenceCount: context.templateUsageRows.length,
        typeScriptReferenceCount: typeScriptLikeEdits.length,
      },
      {
        selection: SemanticRuntimeAnswerSelection.Exact,
        coverage: SemanticRuntimeAnswerCoverage.Complete,
      },
    );
  }

  private referenceCoverageLimit(): string | null {
    const discovery = this.emission.project.sourceDiscovery;
    if (discovery?.truncated) {
      const limit = discovery.skippedDirectoryCycle ? 'at a directory cycle'
        : discovery.maxFiles == null ? 'early' : `at maxFiles=${discovery.maxFiles}`;
      return `Source discovery stopped ${limit}. Review all sources before editing.`;
    }
    const omitted = this.emission.templates.frontDoor.plan.cohortPlan.omittedAuthoringDefinitions;
    return omitted === 0 ? null
      : `The selected authoring scope omits ${omitted} template definition(s). Recheck without a template filter or limit.`;
  }

  /** Shared by template and script entry. Resolve runtime-only edges before
   * the script path can yield an apparently unclaimed member to native F2. */
  private memberRenameEffects(
    context: TemplateReferenceContext | TypeScriptReferenceContext,
    read: TypeSystemRelatedMemberFamilyRead,
    newName: string | null,
    activeSource: SemanticSourceReference | null,
  ) {
    const { selectedMemberName: name, targetSource } = context;
    const dependencies = dependencyRename(this.emission, targetSource, read.family, name, newName);
    const selected = dependencies.blocker;
    if (selected) {
      const capture = selected.state === 'capture';
      return {
        refusal: templateRenameUnavailable(
          capture ? SemanticTemplateRenameUnavailableReason.NameConflict : SemanticTemplateRenameUnavailableReason.UnresolvedCandidates,
          dependencyRefusal(selected, name, newName), name, targetSource, activeSource,
          SemanticTemplateRenameStatus.NotAvailable, capture ? SemanticRuntimeAnswerCoverage.Complete : SemanticRuntimeAnswerCoverage.Open,
          {
            blockingSource: selected.source,
            ...(!capture && { editBlocker: 'observation-target-unverified' as const }),
            candidateRows: uniqueSortedTemplateReferenceRows([...context.candidateRows, ...dependencies.candidates]),
            templateReferenceCount: context.templateUsageRows.length,
            typeScriptReferenceCount: relatedMemberReferenceCount(read),
          },
        ),
        callbacks: [], edits: [], participates: true,
      };
    }
    const refuse = (message: string, open = false) => ({
      refusal: templateRenameUnavailable(
        open ? SemanticTemplateRenameUnavailableReason.UnresolvedCandidates : SemanticTemplateRenameUnavailableReason.NameConflict,
        message, name, targetSource, activeSource, SemanticTemplateRenameStatus.NotAvailable,
        open ? SemanticRuntimeAnswerCoverage.Open : SemanticRuntimeAnswerCoverage.Complete,
      ),
      callbacks: [], edits: [], participates: true,
    });
    const controller = controllerRenameConflict(this.store, this.emission, name, newName, targetSource, read.family);
    if (controller) return refuse(controller.message, controller.uncertain);
    for (const row of dependencies.rows) {
      if (!row.source || !semanticEditSourceIsEditable(this.emission, row.source) || this.authoredTextForSource(row.source) !== name) {
        return refuse(`The dependency at ${row.source?.label ?? name} has no exact editable key. Check its owner and spelling.`, true);
      }
    }
    const notifications = notificationRename(this.store, this.emission, targetSource, read.family, name, newName);
    if (notifications.conflict) return refuse(notifications.conflict);
    if (notifications.uncertain) return refuse(notifications.uncertain, true);
    const edits = dependencies.edits;
    for (const key of notifications.keys) {
      if (!semanticEditSourceIsEditable(this.emission, key) || this.authoredTextForSource(key) !== name) {
        return refuse(`The @watch expression for '${name}' has no exact editable key.`, true);
      }
      if (newName != null) edits.push(templateRenameEditRow(SemanticTemplateRenameEditKind.WatchExpression, key, name, newName));
    }
    // A companion method has its own consumers: moving its TS references
    // alone must not strand a template, watcher, named callback or router write.
    const targets = uniqueSourceReferences([...context.bindableConventionCallbackTargetSources, ...notifications.callbacks]);
    const callbacks: TypeSystemRelatedMemberFamilyRead[] = [];
    for (const source of targets) {
      const callback = `${name}Changed`;
      const next = newName == null ? null : `${newName}Changed`;
      const method = typeScriptRelatedMemberFamilyRead(this.emission, source, next ?? undefined);
      callbacks.push(method);
      const companion = dependencyRename(this.emission, source, method.family, callback, next);
      const callbackSite = companion.blocker?.source ?? companion.rows[0]?.source;
      if (callbackSite) return refuse(`The callback '${callback}' is itself observed at ${callbackSite.label}. Review that dependency before renaming.`, true);
      const controller = controllerRenameConflict(this.store, this.emission, callback, next, source, method.family);
      if (controller) return refuse(controller.message, controller.uncertain);
      if (notifications.callbacks.some(item => sourceReferencesMatchExactSpan(item, source))) {
        const pinned = this.bindablePropertyReferenceEvidence(callback, null, source, false).blocker;
        if (pinned) return refuse(pinned.summary, pinned.coverage === SemanticRuntimeAnswerCoverage.Open);
      }
      const observed = watcherRenameEvidence(this.store, this.emission, method.family, source, callback, next);
      if (!observed.complete([])) return refuse(`The callback '${callback}' is itself watched outside its TypeScript references.`, true);
      const related = this.referenceRowsForTarget(callback, source, [source], null, null, false, this.templateRuntimeExpressionAccessSites(), method);
      if (related.templateUsageRows.length || related.candidateRows.length) {
        return refuse(`The callback '${callback}' also participates in template expressions. Review those uses before renaming.`, true);
      }
    }
    return { refusal: null, callbacks, edits, participates: notifications.participates || dependencies.rows.length > 0,
      dependencyReceiver: dependencies.receiver };
  }

  private unappliedScopeRefusal(
    context: TemplateReferenceContext | TypeScriptReferenceContext,
    activeSource: SemanticSourceReference | null,
  ): SemanticRuntimeAnswer<SemanticTemplateRenameResult> {
    return templateRenameUnavailable(
      SemanticTemplateRenameUnavailableReason.SourceNotEditable,
      unappliedScopeMessage, context.selectedMemberName, context.targetSource, activeSource,
      SemanticTemplateRenameStatus.NotAvailable, SemanticRuntimeAnswerCoverage.Open,
      { candidateRows: context.candidateRows, templateReferenceCount: context.templateUsageRows.length },
    );
  }

  /** Script cursors already carry the checker result. A template cursor can
   * reach a refusal before we request a destination-specific rename. */
  private referenceFamily(
    context: TemplateReferenceContext | TypeScriptReferenceContext,
  ): TypeSystemRelatedMemberFamilyRead | null {
    if ('includeTypeScriptReferences' in context && !context.includeTypeScriptReferences) return null;
    return context.relatedMemberRead ?? typeScriptRelatedMemberFamilyRead(this.emission, context.targetSource);
  }

  private renameFamilyRefusal(
    context: TemplateReferenceContext | TypeScriptReferenceContext,
    activeSource: SemanticSourceReference | null,
    newName?: string | null,
  ): SemanticRuntimeAnswer<SemanticTemplateRenameResult> | null {
    const limitation = this.referenceCoverageLimit();
    const blocker: RenameBlocker | null | undefined = limitation == null ? context.referenceBlocker : {
      reason: SemanticTemplateRenameUnavailableReason.IncompleteTemplateCoverage,
      summary: limitation, coverage: SemanticRuntimeAnswerCoverage.Truncated,
    };
    // getRouteParameters can itself return a union with a dictionary.
    // The route contract explains the refusal more precisely in that case.
    if (blocker == null || blocker.reason === SemanticTemplateRenameUnavailableReason.SharedTemplateTargets) {
      const related = this.referenceFamily(context);
      if (related && routeParameterKey(this.emission, context.targetSource, related.family, context.selectedMemberName)) {
        return templateRenameUnavailable(
          SemanticTemplateRenameUnavailableReason.RouteParameterKey,
          routeKeyRefusal(context.selectedMemberName), context.selectedMemberName, context.targetSource, activeSource,
          SemanticTemplateRenameStatus.NotAvailable, SemanticRuntimeAnswerCoverage.Complete,
          { editBlocker: 'route-parameter-key', blockingSource: context.targetSource,
            templateReferenceCount: context.templateUsageRows.length, typeScriptReferenceCount: relatedMemberReferenceCount(related) },
        );
      }
    }
    if (blocker == null) {
      if (!newName || newName === context.selectedMemberName) return null;
      if ('renameSurface' in context && !isBindablePropertyRenameSurface(context.renameSurface)) return null;
      const owns = (source: SemanticSourceReference | null) => 'observedTargetSources' in context
        ? context.observedTargetSources.some(target => sourceReferencesMatchExactSpan(source, target))
        : sourceReferencesMatchExactSpan(source, context.targetSource);
      const destination = uncertainListenerMember(
        this.store, this.emission, context.selectedMemberName, newName,
        owns, () => false,
      );
      const [write] = destination ? [] : uncertainLetMembers(
        this.store, this.emission, context.selectedMemberName, newName, owns,
        source => context.templateUsageRows.some(row => sourceReferencesMatchExactSpan(row.source, source)),
      );
      const risk = destination ?? write?.risk;
      if (!risk) return null;
      const { reason, summary, coverage, editBlocker } = bindingUncertainty(risk);
      return templateRenameUnavailable(
        reason, summary, context.selectedMemberName, context.targetSource, activeSource,
        SemanticTemplateRenameStatus.NotAvailable, coverage, { editBlocker, blockingSource: destination?.source ?? write?.source },
      );
    }
    // In particular, a missing consumer is not authority for a TypeScript-only fallback.
    return templateRenameUnavailable(
      blocker.reason, blocker.summary, context.selectedMemberName, context.targetSource, activeSource,
      SemanticTemplateRenameStatus.NotAvailable, blocker.coverage,
      {
        editBlocker: blocker.editBlocker, candidateRows: context.candidateRows,
        templateReferenceCount: context.templateUsageRows.length,
        typeScriptReferenceCount: relatedMemberReferenceCount(this.referenceFamily(context)),
      },
    );
  }

  private renameRowRefusal(
    rows: readonly SemanticTemplateReferenceRow[],
    operation: string,
  ): { reason: SemanticTemplateRenameUnavailableReason; summary: string } | null {
    const shared = sharedTemplateSources(this.store, this.emission);
    for (const row of rows) {
      if (!semanticEditSourceIsEditable(this.emission, row.source)) {
        return {
          reason: SemanticTemplateRenameUnavailableReason.SourceNotEditable,
          summary: `${operation} would edit readable source '${row.source?.path ?? '(unknown)'}' that this project does not own for edits.`,
        };
      }
      if (row.referenceKind === SemanticTemplateReferenceKind.TemplateUsage && this.authoredTextForSource(row.source) !== row.name) {
        return {
          reason: SemanticTemplateRenameUnavailableReason.SourceNotEditable,
          summary: `${operation} could not verify the authored expression token '${row.name}' in '${row.source?.path ?? '(unknown)'}'.`,
        };
      }
      const source = semanticExactSourceReference(row.source);
      if (source?.path == null || source.start == null || source.end == null) continue;
      const { path, start, end } = source;
      const selections = shared.get(canonicalTypeSystemSourcePath(path))
        ?.filter(({ range }) => range.start <= start && end <= range.end)
        .flatMap(group => group.owners);
      if (!selections?.length) continue;

      // The same physical token must keep its intended declaration in every component using this view.
      const offset = start + Math.floor((end - start) / 2);
      const hostPath = semanticSourceReferenceHostPath(this.workspaceRootDir, source);
      const authored = hostPath == null ? null : this.sourceTextCache.read(hostPath);
      if (authored != null) {
        const pos = authoredSourcePositionForOffset(authored, offset);
        const cursor = new SourceTextCursor(path, pos.line, pos.character, offset);
        const agrees = selections.every(selection => {
          const owner = readTemplateCursorOwnerContext(this.store, this.emission, cursor, selection);
          return templateOwnerResolvesReference(owner, row);
        });
        if (agrees) continue;
      }
      const owners = [...new Set(selections.map(selection => selection.resource.compilation.definition.name))].sort();
      return {
        reason: SemanticTemplateRenameUnavailableReason.SharedTemplateTargets,
        summary: `${operation} cannot safely edit '${row.name}' in shared template '${path}'. Its component contexts (${owners.join(', ')}) do not all resolve that token to the selected declaration.`,
      };
    }
    return null;
  }

  private authoredTextForSource(source: SemanticSourceReference | null): string | null {
    const exact = semanticExactSourceReference(source);
    if (exact?.path == null || exact.start == null || exact.end == null) {
      return null;
    }
    const hostPath = semanticSourceReferenceHostPath(this.workspaceRootDir, exact);
    const authored = hostPath == null ? null : this.sourceTextCache.read(hostPath);
    return authored == null || exact.start < 0 || exact.end < exact.start || exact.end > authored.text.length
      ? null
      : authored.text.slice(exact.start, exact.end);
  }

  private queryWithResolvedCursor(query: SemanticAppQuery): SemanticAppQuery {
    if (query.cursor == null) {
      return query;
    }
    const resolution = resolveSemanticSourceCursor(
      this.emission.project,
      query.cursor,
      this.emission.project.inputGeneration.host,
    );
    const cursor = resolution.cursor;
    if (cursor?.offset == null || !Number.isSafeInteger(cursor.offset) || cursor.offset < 0) {
      return { ...query, cursor: undefined };
    }
    if (query.cursor.offset != null) {
      const source = this.sourceTextCache.read(path.resolve(this.workspaceRootDir, cursor.filePath));
      if (source == null || cursor.offset > source.text.length) return { ...query, cursor: undefined };
    }
    return { ...query, cursor };
  }

  navigationContext(input: SemanticAppQuery): SemanticRuntimeAnswer<unknown> {
    this.requireCurrentGeneration();
    const { cursor } = this.queryWithResolvedCursor(input);
    if (cursor?.offset == null) {
      return answer(
        SemanticRuntimeAnswerResult.Invalid, 'Select a position within the source file.',
        { missingInputs: ['cursor'] }, NON_APPLICABLE_ANSWER_OPTIONS,
      );
    }
    const operation = navigationContextAt(this.store, this.emission, {
      filePath: path.resolve(this.workspaceRootDir, cursor.filePath), offset: cursor.offset,
    }, undefined, input.includeIncoming);
    const value = operation.selection || operation.reason || !this.emission.routeContextParameterReads.readRouteContextParameterReads().length
      ? operation : templateParameterRead(
        this.store, this.emission, templateResourceCursorSelections(this.store, this.emission, cursor.filePath, cursor.offset),
        cursor, input.includeIncoming === true,
      ) ?? operation;
    // Several example links can reach one read. They aren't competing
    // selections, nor evidence of which values a live instance has kept.
    const { reader } = value;
    const multiple = (reader?.owners ?? value.rows).length > 1;
    const summary = value.reason ?? reader?.reason ?? (reader
      ? reader.incoming == null
        ? 'Inspected the parameter read without searching for incoming navigations.'
        : 'Inspected static examples of this read, not the current page or stored values.'
      : value.selection == null ? 'No router navigation target or parameter read was identified here.'
      : multiple ? `This navigation has ${value.rows.length} placements. Inspect each starting context separately.`
      : 'Inspected this navigation under the active router registration.');
    return answer(SemanticRuntimeAnswerResult.Answered, summary, value, {
      selection: value.selection == null ? SemanticRuntimeAnswerSelection.Absent
        : multiple ? SemanticRuntimeAnswerSelection.Ambiguous : SemanticRuntimeAnswerSelection.Exact,
      coverage: navigationContextOpen(value) ? SemanticRuntimeAnswerCoverage.Open : SemanticRuntimeAnswerCoverage.Complete,
    });
  }

  private workspaceRenameReview(
    context: TemplateReferenceContext | TypeScriptReferenceContext,
    activeSource: SemanticSourceReference | null,
    member?: PeerTemplateMember,
  ): {
    refusal: SemanticRuntimeAnswer<SemanticTemplateRenameResult> | null;
    peer?: Exclude<PeerRenameLimit, 'shared' | 'incomplete'>;
  } {
    const limit = this.peerRenameLimit?.([
      context.targetSource,
      ...('observedTargetSources' in context ? context.observedTargetSources : []),
      ...context.templateUsageRows.map(row => row.source),
      ...context.bindableConventionCallbackTargetSources,
    ], member);
    if (!limit) return { refusal: null };
    if (limit !== 'shared' && limit !== 'incomplete') return { refusal: null, peer: limit };
    return { refusal: templateRenameUnavailable(
      limit === 'shared' ? SemanticTemplateRenameUnavailableReason.SharedTemplateTargets
        : SemanticTemplateRenameUnavailableReason.IncompleteTemplateCoverage,
      limit === 'shared'
        ? `Another Aurelia project imports a source involved in '${context.selectedMemberName}'. This project cannot verify all uses across both configurations.`
        : `Rename cannot verify all uses of '${context.selectedMemberName}' in another Aurelia project.`,
      context.selectedMemberName, context.targetSource, activeSource,
      SemanticTemplateRenameStatus.NotAvailable, SemanticRuntimeAnswerCoverage.Open,
      { templateReferenceCount: context.templateUsageRows.length },
    ) };
  }

  /** Do not turn a source import or same-name spelling into a reference.
   * A script-only member can still belong to an exact peer template read. */
  peerMemberUse(member: PeerTemplateMember): PeerRenameLimit | null {
    if (this.referenceCoverageLimit() || this.emission.project.projectConfiguration.unappliedSourceScope) return 'incomplete';
    const file = semanticSourceReferenceHostPath(this.workspaceRootDir, member.targetSource);
    if (!file || !this.emission.typeSystem.readProgramSourceFileByHostPath(file)) return 'incomplete';
    const related = member.retainDormantListeners
      ? typeScriptRelatedMemberFamilyRead(this.emission, member.targetSource) : undefined;
    const rows = this.referenceRowsForTarget(
      member.selectedMemberName, member.targetSource, member.observedTargetSources, null, null, false,
      this.templateRuntimeExpressionAccessSites(member.newName ?? undefined), related,
    );
    if (rows.templateUsageRows.length) return 'shared';
    if (rows.referenceBlocker || rows.candidateRows.length) return 'incomplete';
    if (member.newName && templateRenameDestinationConflict(
      this.store, this.emission, member.selectedMemberName, member.newName, member.targetSource,
      [], 'member', member.observedTargetSources,
    )) return 'incomplete';
    if (!member.retainDormantListeners) return null;
    // Native TypeScript can omit a closed peer script. Its Program includes
    // the imported owner's declaration too; only an actual peer-owned site
    // of this symbol family is evidence against delegation.
    const project = this.emission.project;
    const use = related?.family?.references.find(site => project.sourceOwnership.admissionForHostPath(site.fileName));
    if (use) return {
      scriptUse: sourceReferenceForProjectTypeScriptSpan(project, use.fileName, use.start, use.end, use.sourceFileRole),
    };
    return templateReceiverRenameRisk(
      this.store, this.emission, member.selectedMemberName, member.targetSource, member.observedTargetSources,
    ) ? 'guarded-native' : 'checked';
  }

  templateRenameFromTypeScript(
    input: SemanticAppQuery,
  ): SemanticRuntimeAnswer<SemanticTemplateRenameResult> {
    this.requireCurrentGeneration();
    const query = this.queryWithResolvedCursor(input);
    if (query.cursor == null) return invalidRenameCursor();
    const detail = query.detail ?? SemanticRuntimeDetail.Compact;
    const handles = includeHandles(detail);
    const symbol = this.typeScriptSymbolCursor(query);
    const context = this.typeScriptReferenceContext(symbol, handles, undefined, query.newName ?? undefined);
    if (context == null) {
      const alias = this.bindableAliasDeclarationContext(query, handles);
      if (alias != null) return this.planTemplateRename(query, [alias]);
      return templateRenameUnavailable(
        SemanticTemplateRenameUnavailableReason.NoSourceBackedMember,
        'No source-backed TypeScript member is selected at this cursor.',
        null,
        null,
        null,
      );
    }

    const placeholder = context.selectedMemberName;
    const refusal = this.renameFamilyRefusal(context, context.activeSource, query.newName);
    if (refusal != null) return refusal;
    const newName = query.newName ?? null;
    if (newName != null && !isValidRenameIdentifier(newName)) {
      return templateRenameUnavailable(
        SemanticTemplateRenameUnavailableReason.InvalidNewName,
        `Rename target '${newName}' is not a valid TypeScript identifier.`,
        context.selectedMemberName,
        context.targetSource,
        context.activeSource,
        SemanticTemplateRenameStatus.InvalidName,
      );
    }
    const { relatedMemberRead } = context;
    const effects = this.memberRenameEffects(context, relatedMemberRead, newName, context.activeSource);
    if (effects.refusal) return effects.refusal;
    const callbackFamilyReads = effects.callbacks;
    if (context.candidateRows.length > 0) {
      return templateRenameUnavailable(
        SemanticTemplateRenameUnavailableReason.UnresolvedCandidates,
        unresolvedCandidateRenameSummary(placeholder, context.candidateRows),
        context.selectedMemberName,
        context.targetSource,
        context.activeSource,
        SemanticTemplateRenameStatus.NotAvailable,
        SemanticRuntimeAnswerCoverage.Open,
        {
          candidateRows: context.candidateRows,
          templateReferenceCount: context.templateUsageRows.length,
          typeScriptReferenceCount: relatedMemberReferenceCount(relatedMemberRead, callbackFamilyReads),
        },
      );
    }

    const scriptOnly = context.templateUsageRows.length === 0 && callbackFamilyReads.length === 0 && !effects.participates;
    const { refusal: shared, peer } = this.workspaceRenameReview(
      context, context.activeSource, scriptOnly && !context.bindable ? {
        selectedMemberName: context.selectedMemberName,
        targetSource: context.targetSource,
        observedTargetSources: context.observedTargetSources,
        newName,
        retainDormantListeners: query.retainDormantListeners,
      } : undefined,
    );
    if (shared) return shared;
    const owns = (source: SemanticSourceReference | null) =>
      context.observedTargetSources.some(target => sourceReferencesMatchExactSpan(source, target));
    const risk = scriptOnly && query.retainDormantListeners
      ? templateReceiverRenameRisk(this.store, this.emission, placeholder, context.targetSource, context.observedTargetSources)
      : null;
    const retainReceiver = scriptOnly && query.retainDormantListeners && (
      effects.dependencyReceiver || conditionalListenerReceiver(this.store, this.emission, placeholder, owns)
      || risk === 'unresolved'
    );
    const guarded = peer === 'guarded-native' || risk === 'outer' || retainReceiver;
    const nativeHandoff = () => {
      if (typeof peer === 'object') return templateRenameUnavailable(
        SemanticTemplateRenameUnavailableReason.TypeScriptRelatedSourceNotEditable,
        `Another Aurelia project uses '${placeholder}' in a script. Native rename can leave that reference unchanged when the file is closed.`,
        placeholder, context.targetSource, context.activeSource,
        SemanticTemplateRenameStatus.NotAvailable, SemanticRuntimeAnswerCoverage.Open,
        { blockingSource: peer.scriptUse },
      );
      return templateRenameUnavailable(
        SemanticTemplateRenameUnavailableReason.NoAureliaReferences,
        `No proven Aurelia references participate in the TypeScript symbol family for ${placeholder}.`,
        placeholder, context.targetSource, context.activeSource,
        SemanticTemplateRenameStatus.NotAvailable, SemanticRuntimeAnswerCoverage.Complete,
        { guardedNativeRename: guarded || undefined, checkedPeerTemplates: peer && true },
      );
    };
    if (scriptOnly && !retainReceiver) {
      // No current reads of the old name doesn't mean a native edit is safe:
      // a previously absent member can become the target of an untouched read.
      if (newName != null) {
        const conflict = templateRenameDestinationConflict(
          this.store, this.emission, placeholder, newName, context.targetSource, [], 'member', context.observedTargetSources,
        );
        if (conflict) return templateRenameUnavailable(
          SemanticTemplateRenameUnavailableReason.NameConflict, conflict, placeholder, context.targetSource, context.activeSource,
        );
      }
      if (guarded && this.emission.project.projectConfiguration.unappliedSourceScope) {
        return this.unappliedScopeRefusal(context, context.activeSource);
      }
      return nativeHandoff();
    }

    // Keep unrelated script-only symbols with their native provider.
    if (this.emission.project.projectConfiguration.unappliedSourceScope) {
      return this.unappliedScopeRefusal(context, context.activeSource);
    }
    const blocker = typeScriptRenameBlocker(relatedMemberRead, placeholder)
      ?? firstTypeScriptRenameBlocker(callbackFamilyReads, `${placeholder}Changed callback`);
    if (blocker != null) {
      return templateRenameUnavailable(
        blocker.reason,
        blocker.summary,
        context.selectedMemberName,
        context.targetSource,
        context.activeSource,
        SemanticTemplateRenameStatus.NotAvailable,
        blocker.coverage,
      );
    }

    if (!semanticEditSourceIsEditable(this.emission, context.activeSource)) {
      return templateRenameUnavailable(
        SemanticTemplateRenameUnavailableReason.SourceNotEditable,
        `The selected TypeScript source for '${placeholder}' is not editable by this project.`,
        context.selectedMemberName,
        context.targetSource,
        context.activeSource,
      );
    }
    // Escaped property names can resolve to the right symbol while being
    // omitted by TypeScript's rename. Never offer an edit that misses its
    // selected key, or manufacture a replacement for the delimiters.
    if (symbol
      && !relatedMemberRead.family?.rename.sites.some(site => site.text === placeholder && sourceReferencesMatchExactSpan(
        sourceReferenceForProjectTypeScriptSpan(this.emission.project, site.fileName, site.start, site.end, site.sourceFileRole),
        symbol.activeSource,
      ))) {
      return templateRenameUnavailable(
        SemanticTemplateRenameUnavailableReason.TypeScriptRenameNotAllowed,
        `TypeScript did not confirm an exact rename for the selected member '${placeholder}'.`,
        placeholder, context.targetSource, context.activeSource,
      );
    }
    const propagationRows = context.templateUsageRows.filter(referenceRowNeedsTypeScriptRenamePropagationEdit);
    const editRefusal = this.renameRowRefusal(propagationRows, 'Cross-domain rename');
    if (editRefusal != null) {
      return templateRenameUnavailable(
        editRefusal.reason,
        editRefusal.summary,
        context.selectedMemberName,
        context.targetSource,
        context.activeSource,
      );
    }

    // A dormant local receiver still needs the ordinary selection and
    // destination vetoes, but its project-local TS plan can miss a peer's
    // script uses. Keep the provider decision, not those partial edits.
    const nativeOnly = scriptOnly && peer != null;
    if (newName == null) {
      if (nativeOnly) return nativeHandoff();
      return answer(
        SemanticRuntimeAnswerResult.Answered,
        `Cross-domain rename is available for ${placeholder}.`,
        {
          displayText: `Cross-domain rename is available for ${placeholder}.`,
          status: SemanticTemplateRenameStatus.Available,
          reason: null,
          selectedMemberName: context.selectedMemberName,
          placeholder,
          targetSource: context.targetSource,
          activeSource: context.activeSource,
          edits: [],
          candidateRows: context.candidateRows,
          templateReferenceCount: context.templateUsageRows.length,
          typeScriptReferenceCount: 0,
        },
        {
          selection: SemanticRuntimeAnswerSelection.Exact,
          coverage: SemanticRuntimeAnswerCoverage.Complete,
        },
      );
    }

    const aureliaEdits = propagationRows
      .map((row) =>
        templateRenameEditRow(
          templateRenameFromTypeScriptEditKindForReferenceRow(row),
          row.source,
          this.authoredTextForSource(row.source) ?? row.name,
          templateRenameFromTypeScriptNewText(row, newName),
        )
      );
    const typeScriptEdits = typeScriptRelatedMemberRenameEdits(this.emission.project, relatedMemberRead.family!, newName);
    const callbackEdits = uniqueTemplateRenameEditRows(callbackFamilyReads.flatMap((read) =>
      typeScriptRelatedMemberRenameEdits(this.emission.project, read.family!, `${newName}Changed`)
    ));
    const typeScriptLikeEdits = uniqueTemplateRenameEditRows([...typeScriptEdits, ...callbackEdits, ...effects.edits]);
    const uniqueEdits = [...uniqueTemplateRenameEditRows([...typeScriptLikeEdits, ...aureliaEdits])]
      .sort((left, right) =>
        (left.source?.path ?? '').localeCompare(right.source?.path ?? '')
        || (left.source?.start ?? -1) - (right.source?.start ?? -1)
      );

    const conflict = templateRenameDestinationConflict(this.store, this.emission, placeholder, newName, context.targetSource, uniqueEdits);
    if (conflict != null) return templateRenameUnavailable(
      SemanticTemplateRenameUnavailableReason.NameConflict, conflict, placeholder, context.targetSource, context.activeSource,
    );
    if (nativeOnly) return nativeHandoff();

    return answer(
      SemanticRuntimeAnswerResult.Answered,
      `Prepared ${uniqueEdits.length} cross-domain rename edit(s) for ${placeholder}.`,
      {
        displayText: `${uniqueEdits.length} cross-domain rename edit(s) for ${placeholder}.`,
        status: SemanticTemplateRenameStatus.Available,
        reason: null,
        selectedMemberName: context.selectedMemberName,
        placeholder,
        targetSource: context.targetSource,
        activeSource: context.activeSource,
        edits: uniqueEdits,
        preservedAliases: preservedBindableAliases(context.templateUsageRows),
        candidateRows: context.candidateRows,
        templateReferenceCount: context.templateUsageRows.length,
        typeScriptReferenceCount: typeScriptLikeEdits.length,
      },
      {
        selection: SemanticRuntimeAnswerSelection.Exact,
        coverage: SemanticRuntimeAnswerCoverage.Complete,
      },
    );
  }

  templateCodeActions(
    input: SemanticAppQuery,
  ): SemanticRuntimeAnswer<SemanticTemplateCodeActionsResult> {
    this.requireCurrentGeneration();
    const query = this.queryWithResolvedCursor(input);
    if (query.cursor == null || query.cursor.offset == null) {
      return answer(
        SemanticRuntimeAnswerResult.Answered,
        'Template code actions require a source cursor with an offset.',
        {
          displayText: 'Template code actions require a source cursor.',
          rows: [],
        },
        NON_APPLICABLE_ANSWER_OPTIONS,
      );
    }
    const cursor = query.cursor;

    if (this.emission.project.projectConfiguration.unappliedSourceScope) {
      return answer(SemanticRuntimeAnswerResult.Answered, unappliedScopeMessage, { displayText: unappliedScopeMessage, rows: [] }, {
        selection: SemanticRuntimeAnswerSelection.Ambiguous, coverage: SemanticRuntimeAnswerCoverage.Open,
      });
    }
    const { rows: diagnostics } = scanTemplateDiagnostics(
      this.store,
      this.workspaceRootDir,
      this.projectRootDir,
      this.emission,
      { filePath: cursor.filePath },
      includeHandles(query.detail ?? SemanticRuntimeDetail.Compact),
      query.diagnosticProjection,
    );
    const atCursor = diagnostics.filter(diagnostic => diagnosticContainsCursor(diagnostic, cursor));
    const uncertain = atCursor.some(diagnosticHasViewModelMemberDeclarationPlan)
      && uncertainBindingAtCursor(this.store, [...this.emission.templates.resources, ...this.emission.templates.authoringResources], cursor);
    if (uncertain) {
      return answer(SemanticRuntimeAnswerResult.Answered, uncertain.summary, { displayText: uncertain.summary, rows: [] }, {
        selection: SemanticRuntimeAnswerSelection.Ambiguous, coverage: uncertain.coverage,
      });
    }
    const actions = uniqueTemplateCodeActionRows(
      atCursor.map((diagnostic) => templateCodeActionForDiagnostic(this.store, this.emission, diagnostic))
        .filter((row): row is SemanticTemplateCodeActionRow => row != null),
    );

    return answer(
      SemanticRuntimeAnswerResult.Answered,
      `Returned ${actions.length} template code action(s).`,
      {
        displayText: `${actions.length} template code action(s).`,
        rows: actions,
      },
      {
        selection: SemanticRuntimeAnswerSelection.Exact,
        coverage: SemanticRuntimeAnswerCoverage.Complete,
      },
    );
  }

  templateDiagnostics(
    query: SemanticAppQuery,
  ): SemanticRuntimeAnswer<SemanticTemplateDiagnosticsResult> {
    this.requireCurrentGeneration();
    return readSemanticTemplateDiagnostics(
      this.store,
      this.workspaceRootDir,
      this.projectRootDir,
      this.emission,
      query.sourceFile,
      query.page,
      query.detail ?? SemanticRuntimeDetail.Compact,
      query.diagnosticProjection,
    );
  }

  templateInlayHints(
    query: SemanticAppQuery,
  ): SemanticRuntimeAnswer<SemanticTemplateInlayHintsResult> {
    this.requireCurrentGeneration();
    const handles = includeHandles(query.detail ?? SemanticRuntimeDetail.Compact);
    const sourceFile = query.sourceFile?.filePath ?? null;
    const rows = uniqueTemplateInlayHintRows([
      ...this.emission.templates.resources,
      ...this.emission.templates.authoringResources,
    ].flatMap((resource) => templateInlayHintRows(this.store, resource, handles)))
      .filter((row) =>
        sourceFile == null || semanticSourceReferenceMatchesFilePath(row.source, sourceFile)
      )
      .sort((left, right) =>
        (left.source?.path ?? '').localeCompare(right.source?.path ?? '')
        || (left.source?.start ?? -1) - (right.source?.start ?? -1)
        || left.definitionName.localeCompare(right.definitionName)
        || left.targetProperty.localeCompare(right.targetProperty)
      );
    const paged = pageRows(rows, query.page);
    return answer(
      SemanticRuntimeAnswerResult.Answered,
      `Returned ${paged.rows.length} of ${rows.length} template inlay hint row(s).`,
      {
        displayText: `${rows.length} template inlay hint row(s).`,
        rows: paged.rows,
      },
      { ...COMPLETE_COLLECTION_ANSWER_OPTIONS, page: paged.page },
    );
  }

  templateSemanticTokens(
    query: SemanticAppQuery,
  ): SemanticRuntimeAnswer<SemanticTemplateSemanticTokensResult> {
    this.requireCurrentGeneration();
    const sourceFile = query.sourceFile?.filePath ?? null;
    const rows = readTemplateSemanticTokenRows(
      this.store,
      this.emission,
      sourceFile,
      query.detail ?? SemanticRuntimeDetail.Compact,
    );
    const paged = pageRows(rows, query.page);
    return answer(
      SemanticRuntimeAnswerResult.Answered,
      `Returned ${paged.rows.length} of ${rows.length} template semantic token row(s).`,
      {
        displayText: `${rows.length} template semantic token row(s).`,
        rows: paged.rows,
      },
      { ...COMPLETE_COLLECTION_ANSWER_OPTIONS, page: paged.page },
    );
  }

  templateFoldingRanges(
    query: SemanticAppQuery,
  ): SemanticRuntimeAnswer<SemanticTemplateFoldingRangesResult> {
    this.requireCurrentGeneration();
    const sourceFile = query.sourceFile?.filePath ?? null;
    const rows = readTemplateFoldingRangeRows(
      this.store,
      this.emission,
      sourceFile,
      query.detail ?? SemanticRuntimeDetail.Compact,
    );
    const paged = pageRows(rows, query.page);
    return answer(
      SemanticRuntimeAnswerResult.Answered,
      `Returned ${paged.rows.length} of ${rows.length} template folding range row(s).`,
      {
        displayText: `${rows.length} template folding range row(s).`,
        rows: paged.rows,
      },
      { ...COMPLETE_COLLECTION_ANSWER_OPTIONS, page: paged.page },
    );
  }

  templateDiagnosticProjection(query: SemanticAppQuery) {
    this.requireCurrentGeneration();
    return readTemplateDiagnosticProjection(
      this.store,
      this.workspaceRootDir,
      this.projectRootDir,
      this.emission,
      query.sourceFile,
      (query.detail ?? SemanticRuntimeDetail.Compact) === SemanticRuntimeDetail.Handles,
      query.diagnosticProjection,
      'app',
    );
  }

  private requireCurrentGeneration(): void {
    this.requireGenerationCurrent();
  }

  private templateReferenceContext(
    selection: SemanticTemplateCursorInfoResult,
    handles: boolean,
    accessSites: readonly TemplateRuntimeExpressionAccessSite[],
  ): TemplateReferenceContext | null {
    const selectedMember = selection.selectedMember;
    const selectedMemberName = selection.selectedMemberName ?? selectedMember?.name ?? null;
    const targetSource = semanticExactSourceReference(
      selectedMember?.declarationSource ?? selectedMember?.source ?? null,
    );
    if (selectedMember == null || selectedMemberName == null || targetSource == null) {
      return null;
    }

    return this.templateReferenceContextForTarget({
      selectedMemberName,
      targetSource,
      targetIdentityHandle: selectedMember.handles?.declarationIdentityHandle ?? null,
      declarationSource: selectedMember.declarationSource ?? selectedMember.source,
      declarationSourceAddressHandle: selectedMember.handles?.declarationSourceAddressHandle
        ?? selectedMember.handles?.sourceAddressHandle
        ?? null,
      renameSurface: TemplateRenameSurface.Member,
      includeTypeScriptReferences: templateMemberHasTypeScriptDeclaration(
        this.store,
        selectedMember.handles?.declarationIdentityHandle ?? null,
        targetSource,
      ),
      observedTargetSources: this.templateMemberObservedTargetSources(
        selectedMember.handles?.detailHandle ?? null,
        targetSource,
      ),
      bindableAttributeTarget: {
        surface: TemplateRenameSurface.BindableProperty,
        propertyName: selectedMemberName,
        propertyTargetIdentityHandle: selectedMember.handles?.declarationIdentityHandle ?? null,
        propertyTargetSource: targetSource,
      },
    }, handles, accessSites);
  }

  private templateMemberObservedTargetSources(
    memberDetailHandle: HotDetailHandle | null,
    targetSource: SemanticSourceReference,
  ): readonly SemanticSourceReference[] {
    const member = memberDetailHandle == null
      ? null
      : this.store.hotDetails.read(TypeSystemHotDetails.TypeMember, memberDetailHandle);
    const valueSource = semanticExactSourceReference(describeAddress(
      this.store,
      member == null ? null : checkerTypeMemberValueSourceAddressHandle(this.store, member),
    ));
    return valueSource == null || sourceReferencesMatchExactSpan(valueSource, targetSource)
      ? [targetSource]
      : [targetSource, valueSource];
  }

  private templateReferenceContexts(
    query: SemanticAppQuery,
    handles: boolean,
  ) {
    // All candidate families compete for the same authored token. Resolve it
    // once inside this query, with identity handles even for compact output.
    const { answer, uncertain } = readSemanticTemplateCursorInfo(
      this.store, this.workspaceRootDir, this.projectRootDir, this.emission,
      query.cursor, SemanticRuntimeDetail.Handles, query.diagnosticProjection,
    );
    if (uncertain) return { uncertain };
    const selection = answer.value;
    // Each interpretation must see the same binding/observation join. Keep it only for this inquiry.
    const accessSites = this.templateRuntimeExpressionAccessSites(query.newName);
    const lexical = this.templateLexicalReferenceContext(query, handles, accessSites);
    const symbol = this.typeScriptSymbolCursor(query);
    const contexts = [
      lexical,
      // Template-origin first; TypeScript-origin cursors (Find References in a .ts file) fall back to
      // the TypeScript reference context so template usages of a view-model member are reachable from
      // the declaration side too. Reference providers merge client-side, so answering here is safe.
      this.templateReferenceContext(selection, handles, accessSites),
      this.templateBindableAliasReferenceContext(selection, handles),
      this.templateBindableReferenceContext(selection, handles, accessSites),
      this.templateResourceReferenceContext(selection, handles),
      this.bindableAliasDeclarationContext(query, handles),
      this.templateResourceReferenceContextFromTypeScript(query, symbol, handles),
      this.templateReferenceContextFromTypeScript(symbol, handles, accessSites),
    ].filter((context): context is TemplateReferenceContext => context != null);
    return { uncertain: null, selection, contexts, accessSites, handles };
  }

  private templateLexicalReferenceContext(
    query: SemanticAppQuery,
    handles: boolean,
    accessSites: readonly TemplateRuntimeExpressionAccessSite[],
  ): TemplateReferenceContext | null {
    const cursor = query.cursor;
    if (cursor?.offset == null) {
      return null;
    }
    for (const site of accessSites) {
      const resolution = site.resolution;
      if (
        !resolution.lexicalLocal
        || (
          resolution.occurrence.accessForm !== RuntimeExpressionAccessForm.Scope
          && resolution.occurrence.accessForm !== RuntimeExpressionAccessForm.ScopeCall
        )
        || resolution.targetResolution !== RuntimeExpressionAccessTargetResolution.Exact
        || resolution.targetLinks.length !== 1
      ) {
        continue;
      }
      const target = resolution.targetLinks[0] ?? null;
      if (target == null) {
        continue;
      }
      const targetSource = semanticExactSourceReference(describeAddress(
        this.store,
        target.declarationSourceAddressHandle,
      ));
      const accessSource = runtimeBindingExpressionAccessNameSource(this.store, site);
      if (
        targetSource == null
        || (
          !semanticSourceReferenceContainsFileOffset(accessSource, cursor.filePath, cursor.offset)
          && !semanticSourceReferenceContainsFileOffset(targetSource, cursor.filePath, cursor.offset)
        )
      ) {
        continue;
      }
      const selectedMemberName = this.authoredTextForSource(targetSource);
      if (selectedMemberName == null || !isValidRenameIdentifier(selectedMemberName)) {
        return null;
      }
      return this.templateReferenceContextForTarget({
        selectedMemberName,
        targetSource,
        targetIdentityHandle: target.targetIdentityHandle,
        declarationSource: targetSource,
        declarationSourceAddressHandle: target.declarationSourceAddressHandle,
        renameSurface: TemplateRenameSurface.Member,
        includeTypeScriptReferences: false,
      }, handles, accessSites);
    }
    return null;
  }

  private templateOpenMemberReferenceContext(
    query: SemanticAppQuery,
    selection: SemanticTemplateCursorInfoResult,
    handles: boolean,
    accessSites: readonly TemplateRuntimeExpressionAccessSite[],
  ): TemplateReferenceContext | null {
    const cursor = query.cursor;
    if (cursor == null || cursor.offset == null) {
      return null;
    }
    const selectedMemberName = selection.selectedMemberName;
    if (
      selection.siteKind !== 'expression-member'
      || selectedMemberName == null
      || selection.selectedMember != null
    ) {
      return null;
    }

    const activeSite = accessSites.find((site) =>
      unprovenRuntimeBindingExpressionAccessContainsCursor(
        this.store,
        site,
        selectedMemberName,
        cursor,
        (source) => this.authoredTextForSource(source),
      )
    ) ?? null;
    if (activeSite == null) {
      return null;
    }
    const activeSource = runtimeBindingExpressionAccessNameSource(this.store, activeSite);
    if (activeSource == null) {
      return null;
    }
    const activeRow = templateReferenceRowForRuntimeExpressionAccess(
      this.store,
      activeSite,
      selectedMemberName,
      activeSource,
      null,
      handles,
    );
    const candidateRows = uniqueSortedTemplateReferenceRows(accessSites
      .filter((site) =>
        site !== activeSite
        && runtimeBindingExpressionAccessIsUnprovenSameNameCandidate(
          this.store,
          site,
          selectedMemberName,
          (source) => this.authoredTextForSource(source),
        )
      )
      .map((site) => templateReferenceRowForRuntimeExpressionAccess(
        this.store,
        site,
        selectedMemberName,
        activeSource,
        null,
        handles,
        runtimeBindingExpressionAccessCandidateReason(site.resolution),
      )));

    return {
      selectedMemberName,
      targetSource: activeSource,
      renameSurface: TemplateRenameSurface.Member,
      includeTypeScriptReferences: false,
      hasDeclarationSource: false,
      hasEditableDeclarationSource: false,
      bindableConventionCallbackTargetSources: [],
      forceOpen: true,
      templateUsageRows: [activeRow],
      candidateRows,
      rows: [activeRow],
      activeSources: [activeSource],
    };
  }

  private templateBindableReferenceContext(
    selection: SemanticTemplateCursorInfoResult,
    handles: boolean,
    accessSites: readonly TemplateRuntimeExpressionAccessSite[],
  ): TemplateReferenceContext | null {
    const selectedBindable = selection.selectedBindable;
    const selectedMemberName = selectedBindable?.name ?? null;
    const targetSource = semanticExactSourceReference(
      selectedBindable?.propertySource ?? selectedBindable?.nameSource ?? selectedBindable?.source ?? null,
    );
    if (selectedBindable == null || selectedMemberName == null || targetSource == null) {
      return null;
    }

    return this.templateReferenceContextForTarget({
      selectedMemberName,
      targetSource,
      targetIdentityHandle: selectedBindable.handles?.propertyTargetIdentityHandle ?? null,
      declarationSource: selectedBindable.propertySource
        ?? selectedBindable.nameSource
        ?? selectedBindable.source,
      declarationSourceAddressHandle: selectedBindable.handles?.propertyTargetAddressHandle
        ?? selectedBindable.handles?.nameSourceAddressHandle
        ?? selectedBindable.handles?.sourceAddressHandle
        ?? null,
      renameSurface: TemplateRenameSurface.BindableProperty,
      includeTypeScriptReferences: selectedBindable.propertySource != null,
      bindableAttributeTarget: {
        surface: TemplateRenameSurface.BindableProperty,
        propertyName: selectedMemberName,
        propertyTargetIdentityHandle: selectedBindable.handles?.propertyTargetIdentityHandle ?? null,
        propertyTargetSource: targetSource,
      },
    }, handles, accessSites);
  }

  private templateBindableAliasReferenceContext(
    selection: SemanticTemplateCursorInfoResult,
    handles: boolean,
  ): TemplateReferenceContext | null {
    const selectedBindable = selection.selectedBindable;
    const aliasName = selectedBindable?.attribute ?? null;
    const aliasTargetSource = semanticExactSourceReference(selectedBindable?.attributeSource ?? null);
    if (selectedBindable == null || aliasName == null || aliasTargetSource == null) {
      return null;
    }
    return this.bindableAliasFamily(aliasName, aliasTargetSource, selectedBindable.handles?.attributeSourceAddressHandle ?? null, handles);
  }

  /** Only a converged, authored attribute token can initiate an alias rename.
   * Never select equal strings in another decorator or in a constant initializer. */
  private bindableAliasDeclarationContext(query: SemanticAppQuery, handles: boolean): TemplateReferenceContext | null {
    const cursor = query.cursor;
    if (cursor?.offset == null) return null;
    for (const definition of this.emission.resources.readDefinitions()) {
      if (!('bindables' in definition)) continue;
      for (const bindable of definition.bindables) {
        const handle = bindable.attributeSourceAddressHandle;
        if (handle == null || bindable.attributeOrigin !== 'explicit') continue;
        const source = semanticExactSourceReference(describeAddress(this.store, handle));
        if (source == null || !semanticSourceReferenceContainsFileOffset(source, cursor.filePath, cursor.offset)
          || this.authoredTextForSource(source) !== bindable.attribute) continue;
        return { ...this.bindableAliasFamily(bindable.attribute, source, handle, handles), origin: 'typescript-resource' };
      }
    }
    return null;
  }

  private bindableAliasFamily(
    aliasName: string, aliasTargetSource: SemanticSourceReference, declarationHandle: AddressHandle | null, handles: boolean,
  ): TemplateReferenceContext {
    const { templateUsageRows, candidateRows } = bindableAttributeReferenceRows(
      this.store,
      [...this.emission.templates.resources, ...this.emission.templates.authoringResources],
      { surface: TemplateRenameSurface.BindableAttributeAlias, aliasName, aliasTargetSource },
      handles,
    );
    return templateReferenceContextFromRows({
      selectedMemberName: aliasName,
      targetSource: aliasTargetSource,
      renameSurface: TemplateRenameSurface.BindableAttributeAlias,
      includeTypeScriptReferences: false,
      hasDeclarationSource: true,
      hasEditableDeclarationSource: semanticEditSourceIsEditable(this.emission, aliasTargetSource),
      declarationRows: [
        templateReferenceDeclarationRow(
          aliasTargetSource,
          aliasName,
          aliasTargetSource,
          declarationHandle,
          handles,
          null,
          SemanticTemplateBindableDeclarationKind.AttributeAlias,
        ),
      ],
      templateUsageRows,
      candidateRows,
    });
  }

  private templateResourceReferenceContext(
    selection: SemanticTemplateCursorInfoResult,
    handles: boolean,
  ): TemplateReferenceContext | null {
    const selectedDefinition = selection.selectedDefinition;
    const canonicalName = selectedDefinition?.name ?? selectedDefinition?.targetName ?? null;
    const matchedName = selectedDefinition?.matchedName ?? canonicalName;
    const matchedAlias = canonicalName != null
      && matchedName != null
      && canonicalName !== matchedName
      && selectedDefinition?.matchedNameSource != null;
    const selectedName = matchedAlias ? matchedName : canonicalName;
    const declarationSource = matchedAlias
      ? selectedDefinition?.matchedNameSource ?? null
      : selectedDefinition?.nameSource ?? selectedDefinition?.targetSource ?? selectedDefinition?.source ?? null;
    const declarationTargetSource = semanticExactSourceReference(declarationSource);
    const targetSource = declarationTargetSource
      ?? semanticExactSourceReference(selection.activeSource);
    if (selectedDefinition == null || selectedName == null || targetSource == null) {
      return null;
    }

    const sourceAddressHandle = matchedAlias
      ? selectedDefinition.handles?.matchedNameSourceAddressHandle ?? null
      : selectedDefinition.handles?.nameSourceAddressHandle
        ?? selectedDefinition.handles?.targetAddressHandle
        ?? selectedDefinition.handles?.sourceAddressHandle
        ?? null;
    const indexedDefinition = this.emission.resourceIndex.lookupByProduct(
      selectedDefinition.handles?.definitionProductHandle ?? null,
    );
    let declarations: readonly ResourceReferenceDeclarationSelection[];
    if (indexedDefinition != null) {
      declarations = authoredResourceReferenceDeclarations(this.store, indexedDefinition);
    } else if (declarationTargetSource != null) {
      declarations = [{
        name: selectedName,
        source: declarationTargetSource,
        sourceAddressHandle,
        declarationKind: matchedAlias
          ? SemanticTemplateResourceDeclarationKind.AliasName
          : SemanticTemplateResourceDeclarationKind.PrimaryName,
      }];
    } else {
      declarations = [];
    }
    return this.templateResourceReferenceContextForSelection({
      resourceKind: selectedDefinition.resourceKind,
      selectedName,
      targetSource,
      definitionProductHandle: selectedDefinition.handles?.definitionProductHandle ?? null,
      sourceAddressHandle,
      declarations,
      includeConventionTargetDeclaration: indexedDefinition != null
        && resourceDefinitionHasConventionContribution(indexedDefinition),
      activeSources: [],
    }, handles);
  }

  private templateResourceReferenceContextFromTypeScript(
    query: SemanticAppQuery,
    symbol: TypeScriptSymbolCursor | null,
    handles: boolean,
  ): TemplateReferenceContext | null {
    const selection = this.typeScriptResourceReferenceSelection(query, symbol);
    return selection == null
      ? null
      : { ...this.templateResourceReferenceContextForSelection(selection, handles), origin: 'typescript-resource' };
  }

  private typeScriptResourceReferenceSelection(
    query: SemanticAppQuery,
    symbolCursor: TypeScriptSymbolCursor | null,
  ): ResourceReferenceContextSelection | null {
    const cursor = query.cursor;
    if (cursor == null || cursor.offset == null) {
      return null;
    }

    const authoredSelections = this.emission.resourceIndex.entries.flatMap((entry) =>
      resourceReferenceSelectionsAtCursor(this.store, entry.definition, cursor)
    );
    if (authoredSelections.length === 1) {
      return authoredSelections[0]!;
    }
    if (authoredSelections.length > 1) {
      return null;
    }

    if (symbolCursor == null) {
      return null;
    }
    const definitions = new Set<FullResourceDefinition>();
    for (const declaration of symbolCursor.targetSymbol.declarations ?? []) {
      for (const definition of this.emission.resourceIndex.lookupAllByTypeScriptDeclaration(
        this.emission.typeSystem,
        declaration,
      )) {
        definitions.add(definition);
      }
    }
    if (definitions.size !== 1) {
      return null;
    }
    return resourceReferenceSelectionForTypeScriptTarget(
      this.store,
      definitions.values().next().value!,
      symbolCursor.activeSource,
    );
  }

  private templateResourceReferenceContextForSelection(
    selection: ResourceReferenceContextSelection,
    handles: boolean,
  ): TemplateReferenceContext {
    const target: ResourceReferenceTarget = {
      resourceKind: selection.resourceKind,
      selectedName: selection.selectedName,
      targetSource: selection.targetSource,
      definitionProductHandle: selection.definitionProductHandle,
      sourceAddressHandle: selection.sourceAddressHandle,
    };
    const templateUsageRows = resourceReferenceRows(
      this.store,
      [...this.emission.templates.resources, ...this.emission.templates.authoringResources],
      target,
      handles,
    );
    const declarationRows = selection.declarations.length === 0
      && selection.includeConventionTargetDeclaration
      ? [templateReferenceDeclarationRow(
          selection.targetSource,
          selection.selectedName,
          selection.targetSource,
          selection.sourceAddressHandle,
          handles,
        )]
      : selection.declarations.map((declaration) =>
          templateReferenceDeclarationRow(
            declaration.source,
            declaration.name,
            selection.targetSource,
            declaration.sourceAddressHandle,
            handles,
            declaration.declarationKind,
            null,
            selection.sourceAddressHandle,
          )
        );
    return templateReferenceContextFromRows({
      resource: target,
      selectedMemberName: selection.selectedName,
      targetSource: selection.targetSource,
      renameSurface: templateRenameSurfaceForResourceKind(selection.resourceKind),
      includeTypeScriptReferences: false,
      hasDeclarationSource: selection.declarations.length > 0,
      hasEditableDeclarationSource: selection.declarations.length > 0
        && selection.declarations.every((declaration) => semanticEditSourceIsEditable(this.emission, declaration.source)),
      declarationRows,
      templateUsageRows,
      candidateRows: [],
      activeSources: selection.activeSources,
    });
  }

  private templateReferenceContextForTarget(
    target: TemplateReferenceTarget,
    handles: boolean,
    accessSites: readonly TemplateRuntimeExpressionAccessSite[],
  ): TemplateReferenceContext {
    const bindableEvidence = target.bindableAttributeTarget == null
      ? emptyBindablePropertyReferenceEvidence()
      : this.bindablePropertyReferenceEvidence(
          target.selectedMemberName,
          target.targetIdentityHandle,
          target.targetSource,
          handles,
        );
    const references = this.referenceRowsForTarget(
      target.selectedMemberName,
      target.targetSource,
      target.observedTargetSources ?? [target.targetSource],
      target.targetIdentityHandle,
      target.declarationSourceAddressHandle,
      handles,
      accessSites,
    );
    const bindableAttributeRows = target.bindableAttributeTarget != null
      ? bindableAttributeReferenceRows(
          this.store,
          [...this.emission.templates.resources, ...this.emission.templates.authoringResources],
          target.bindableAttributeTarget,
          handles,
        )
      : { templateUsageRows: [], candidateRows: [] };
    const templateUsageRows = uniqueSortedTemplateReferenceRows([
      ...references.templateUsageRows,
      ...bindableAttributeRows.templateUsageRows,
    ]);
    return templateReferenceContextFromRows({
      selectedMemberName: target.selectedMemberName,
      targetSource: target.targetSource,
      renameSurface: target.renameSurface,
      includeTypeScriptReferences: target.includeTypeScriptReferences ?? true,
      hasDeclarationSource: target.declarationSource != null,
      hasEditableDeclarationSource: semanticEditSourceIsEditable(this.emission, target.declarationSource),
      bindableConventionCallbackTargetSources: bindableEvidence.callbackTargetSources,
      referenceBlocker: bindableEvidence.blocker ?? references.referenceBlocker ?? null,
      declarationRows: [
        templateReferenceDeclarationRow(
          target.declarationSource,
          target.selectedMemberName,
          target.targetSource,
          target.declarationSourceAddressHandle,
          handles,
        ),
        ...bindableEvidence.metadataDeclarationRows,
      ],
      templateUsageRows,
      candidateRows: [...references.candidateRows, ...bindableAttributeRows.candidateRows],
    });
  }

  private bindablePropertyReferenceEvidence(
    propertyName: string,
    propertyTargetIdentityHandle: IdentityHandle | null,
    propertyTargetSource: SemanticSourceReference,
    handles: boolean,
  ): BindablePropertyReferenceEvidence {
    const metadataDeclarationRows: SemanticTemplateReferenceRow[] = [];
    const callbackTargetSources: SemanticSourceReference[] = [];
    const fixedHandlers: SemanticSourceReference[] = [];
    let matched = false;
    let blocker: RenameBlocker | null = null;
    for (const definition of this.emission.resources.readDefinitions()) {
      if (!('bindables' in definition)) {
        continue;
      }
      for (const bindable of definition.bindables) {
        const handler = bindable.callbackTarget?.addressHandle;
        const callbackSource = handler == null ? null : semanticExactSourceReference(describeAddress(this.store, handler));
        if (callbackSource != null && bindable.callback === propertyName
          && sourceReferencesMatchExactSpan(callbackSource, propertyTargetSource)) {
          blocker = {
            reason: SemanticTemplateRenameUnavailableReason.NameConflict,
            summary: `'${propertyName}' is a callback for '${definition.name}.${bindable.name}'. Renaming it alone could disconnect notifications.`,
            coverage: SemanticRuntimeAnswerCoverage.Complete,
          };
        }
        if (callbackSource != null && bindable.callbackOrigin !== 'default') fixedHandlers.push(callbackSource);
        if (bindable.name !== propertyName) {
          continue;
        }
        const metadataSourceAddressHandle = bindable.nameSourceAddressHandle
          ?? bindable.sourceAddressHandle;
        const metadataSource = semanticExactSourceReference(describeAddress(
          this.store,
          metadataSourceAddressHandle,
        ));
        const effectivePropertyTargetSource = semanticExactSourceReference(describeAddress(
          this.store,
          bindable.propertyTarget?.addressHandle ?? metadataSourceAddressHandle,
        ));
        if (!bindablePropertyTargetMatches(
          bindable.propertyTarget?.identityHandle ?? null,
          effectivePropertyTargetSource,
          propertyTargetIdentityHandle,
          propertyTargetSource,
        )) {
          continue;
        }
        matched = true;
        if (bindable.attributeOrigin === 'open' || bindable.callbackOrigin === 'open') {
          const option = bindable.attributeOrigin === 'open' ? 'attribute' : 'callback';
          blocker = {
            reason: SemanticTemplateRenameUnavailableReason.UnresolvedCandidates,
            summary: `The bindable ${option} name for '${definition.name}.${propertyName}' is unresolved. Check its configuration before editing.`,
            coverage: SemanticRuntimeAnswerCoverage.Open,
          };
        }
        if (definition instanceof CustomAttributeDefinition
          && (definition.defaultPropertyOpen || definition.defaultProperty === propertyName)) {
          const handle = definition.defaultPropertySourceAddressHandle;
          const primary = semanticExactSourceReference(describeAddress(this.store, handle));
          if (definition.defaultPropertyOpen || primary == null || this.authoredTextForSource(primary) !== propertyName) {
            blocker = {
              reason: SemanticTemplateRenameUnavailableReason.UnresolvedCandidates,
              summary: `The primary property of '${definition.name}' has no exact editable defaultProperty literal. Renaming '${propertyName}' could disconnect its primary binding.`,
              coverage: SemanticRuntimeAnswerCoverage.Open,
            };
          } else {
            metadataDeclarationRows.push(templateReferenceDeclarationRow(
              primary, propertyName, propertyTargetSource, handle, handles,
              null, SemanticTemplateBindableDeclarationKind.PropertyName,
              bindable.propertyTarget?.addressHandle ?? metadataSourceAddressHandle,
            ));
          }
        }
        if (!sourceReferencesMatchExactSpan(metadataSource, propertyTargetSource)) {
          metadataDeclarationRows.push(templateReferenceDeclarationRow(
            metadataSource,
            bindable.name,
            propertyTargetSource,
            metadataSourceAddressHandle,
            handles,
            null,
            SemanticTemplateBindableDeclarationKind.PropertyName,
            bindable.propertyTarget?.addressHandle ?? metadataSourceAddressHandle,
          ));
        }
        if (callbackSource != null && bindable.callbackOrigin === 'default' && bindable.callback === `${bindable.name}Changed`) {
          callbackTargetSources.push(callbackSource);
        }
      }
    }
    if (callbackTargetSources.some(handler => fixedHandlers.some(other => sourceReferencesMatchExactSpan(handler, other)))) {
      blocker = {
        reason: SemanticTemplateRenameUnavailableReason.SharedTemplateTargets,
        summary: `A shared '${propertyName}Changed' callback is configured by name in one owner and derived in another. Renaming it would disconnect one owner.`,
        coverage: SemanticRuntimeAnswerCoverage.Open,
      };
    }
    return {
      metadataDeclarationRows: uniqueSortedTemplateReferenceRows(metadataDeclarationRows),
      matched,
      callbackTargetSources: uniqueSourceReferences(callbackTargetSources),
      blocker,
    };
  }

  private referenceRowsForTarget(
    selectedMemberName: string,
    targetSource: SemanticSourceReference,
    observedTargetSources: readonly SemanticSourceReference[],
    targetIdentityHandle: IdentityHandle | null,
    targetSourceAddressHandle: AddressHandle | null,
    handles: boolean,
    accessSites: readonly TemplateRuntimeExpressionAccessSite[],
    family?: TypeSystemRelatedMemberFamilyRead,
  ): ReferenceRowsForTarget {
    const templateUsageRows: SemanticTemplateReferenceRow[] = [];
    const candidateRows: SemanticTemplateReferenceRow[] = [];
    let referenceBlocker: RenameBlocker | null = null;
    const typeAccess = new CheckerTypeShapeAccess(this.store, this.emission.templates.expressionWorld.projector);
    const owns = (source: SemanticSourceReference | null) =>
      observedTargetSources.some(target => sourceReferencesMatchExactSpan(source, target));
    let renameSites: readonly SemanticSourceReference[] | undefined;
    const covers = (source: SemanticSourceReference | null) => {
      renameSites ??= (family ?? typeScriptRelatedMemberFamilyRead(this.emission, targetSource)).family?.rename.sites.map(
        entry => sourceReferenceForProjectTypeScriptSpan(this.emission.project, entry.fileName, entry.start, entry.end, entry.sourceFileRole),
      ) ?? [];
      return renameSites.some(edit => sourceReferencesMatchExactSpan(source, edit));
    };
    for (const site of accessSites) {
      const targetLink = matchingRuntimeBindingExpressionAccessTarget(
        this.store,
        site.resolution,
        observedTargetSources,
        targetIdentityHandle,
        targetSourceAddressHandle,
      );
      if (sharedMemberOutsideRename(this.store, this.emission.project, typeAccess, site.resolution, selectedMemberName, targetLink, owns, covers)) {
        const row = templateReferenceRowForRuntimeExpressionAccess(
          this.store, site, selectedMemberName, targetSource, null, handles, SemanticTemplateReferenceCandidateReason.TargetOpen,
        );
        referenceBlocker = {
          reason: SemanticTemplateRenameUnavailableReason.SharedTemplateTargets,
          summary: site.resolution.targetResolution === RuntimeExpressionAccessTargetResolution.Missing
            ? `The binding at ${row.source?.label ?? site.definitionName} can read '${selectedMemberName}' on only some incoming types. This rename would not cover every receiver.`
            : `The binding at ${row.source?.label ?? site.definitionName} can read '${selectedMemberName}' from more than one type. This rename would not cover every receiver.`,
          coverage: SemanticRuntimeAnswerCoverage.Open,
        };
        if (targetLink == null) {
          candidateRows.push(row);
          continue;
        }
      }
      const risk = site.uncertainLet;
      const hidden = risk && !targetLink
        && letAccessMayParticipate(this.store, typeAccess,
          risk, site.resolution, selectedMemberName,
          source => observedTargetSources.some(target => sourceReferencesMatchExactSpan(source, target)));
      if (risk && (targetLink || hidden)) {
        candidateRows.push(templateReferenceRowForRuntimeExpressionAccess(
          this.store, site, selectedMemberName, targetSource, null, handles, SemanticTemplateReferenceCandidateReason.TargetOpen,
        ));
        referenceBlocker = bindingUncertainty(risk);
        continue;
      }
      if (targetLink != null) {
        const row = templateReferenceRowForRuntimeExpressionAccess(
          this.store,
          site,
          selectedMemberName,
          targetSource,
          targetLink,
          handles,
        );
        // A navigable access isn't necessarily a replaceable token. Check
        // each rendered occurrence before collapsing shared source spans.
        if (site.rewriteLimit && !referenceBlocker) {
          const where = row.source?.label ?? site.definitionName;
          referenceBlocker = {
            reason: SemanticTemplateRenameUnavailableReason.SourceNotEditable,
            coverage: SemanticRuntimeAnswerCoverage.Complete,
            summary: site.rewriteLimit === 'spread'
              ? `The spread at ${where} cannot keep that name in an HTML attribute. Use an explicit ...$bindables value before renaming.`
              : site.rewriteLimit === 'target'
                ? `The implicit binding at ${where} also names its target. Give it an explicit value before renaming '${selectedMemberName}'.`
                : `The object shorthand at ${where} also names a payload key. Write '${selectedMemberName}: ${selectedMemberName}' before renaming the value.`,
          };
        }
        if (!sourceReferencesMatchExactSpan(row.source, targetSource)) {
          templateUsageRows.push(row);
        }
        continue;
      }
      if (runtimeBindingExpressionAccessIsUnprovenSameNameCandidate(
        this.store,
        site,
        selectedMemberName,
        (source) => this.authoredTextForSource(source),
      )) {
        candidateRows.push(templateReferenceRowForRuntimeExpressionAccess(
          this.store,
          site,
          selectedMemberName,
          targetSource,
          null,
          handles,
          runtimeBindingExpressionAccessCandidateReason(site.resolution),
        ));
      }
    }
    for (const key of templateStructuralKeys(this.store, this.emission, selectedMemberName, accessSites, owns)) {
      if (key.kind === 'local') {
        referenceBlocker = { reason: SemanticTemplateRenameUnavailableReason.SourceNotEditable,
          coverage: SemanticRuntimeAnswerCoverage.Complete,
          summary: `The repeat shorthand at ${key.source.label} also reads a row key. Use an explicit alias before renaming '${selectedMemberName}'.` };
        continue;
      }
      const role = key.kind === 'row' ? 'repeat row' : 'argument';
      referenceBlocker = { reason: SemanticTemplateRenameUnavailableReason.UnresolvedCandidates,
        coverage: SemanticRuntimeAnswerCoverage.Open,
        summary: `The ${role} key at ${key.source.label} may depend on '${selectedMemberName}'. A TypeScript-only rename could disconnect it.` };
      candidateRows.push({
        referenceKind: SemanticTemplateReferenceKind.TemplateUsage, name: selectedMemberName,
        definitionName: key.definitionName, bindingKind: null, dependencyKinds: [],
        source: key.source, targetSource, candidateReason: SemanticTemplateReferenceCandidateReason.TargetOpen,
      });
    }
    for (const read of incompleteExpressionReads(this.store, this.emission, selectedMemberName, owns)) {
      referenceBlocker = { reason: SemanticTemplateRenameUnavailableReason.UnresolvedCandidates,
        coverage: SemanticRuntimeAnswerCoverage.Open,
        summary: `Finish the incomplete expression at ${read.source?.label ?? read.definitionName} before renaming '${selectedMemberName}'.` };
      candidateRows.push({
        referenceKind: SemanticTemplateReferenceKind.TemplateUsage, name: selectedMemberName,
        definitionName: read.definitionName, bindingKind: null, dependencyKinds: [],
        source: read.source, targetSource, candidateReason: SemanticTemplateReferenceCandidateReason.TargetOpen,
      });
    }
    for (const { risk, source, definitionName } of uncertainLetMembers(
      this.store, this.emission, selectedMemberName, selectedMemberName, owns,
    )) {
      referenceBlocker = bindingUncertainty(risk);
      candidateRows.push({
        referenceKind: SemanticTemplateReferenceKind.TemplateUsage, name: selectedMemberName,
        definitionName, bindingKind: null, dependencyKinds: [],
        source, targetSource, candidateReason: SemanticTemplateReferenceCandidateReason.TargetOpen,
      });
    }
    const listener = uncertainListenerMember(
      this.store, this.emission, selectedMemberName, selectedMemberName,
      owns,
      source => templateUsageRows.some(row => sourceReferencesMatchExactSpan(row.source, source)),
    );
    if (listener) {
      referenceBlocker = bindingUncertainty(listener);
      candidateRows.push({
        referenceKind: SemanticTemplateReferenceKind.TemplateUsage, name: selectedMemberName,
        definitionName: listener.definitionName, bindingKind: null, dependencyKinds: [],
        source: listener.source, targetSource, candidateReason: SemanticTemplateReferenceCandidateReason.TargetOpen,
      });
    }
    return {
      referenceBlocker, templateUsageRows: uniqueSortedTemplateReferenceRows(templateUsageRows),
      candidateRows: uniqueSortedTemplateReferenceRows(candidateRows),
    };
  }

  private templateRuntimeExpressionAccessSites(newName?: string | null): readonly TemplateRuntimeExpressionAccessSite[] {
    const sites: TemplateRuntimeExpressionAccessSite[] = [];
    const scanned = new Set<ProductHandle>();
    const inferred = new Set<ProductHandle>();
    const shorthand = new Set<object>();
    for (const resource of [...this.emission.templates.resources, ...this.emission.templates.authoringResources]) {
      const implicit = new Set(resource.compilation.attributeSyntax.syntaxes
        .filter(syntax => syntax.rawValue === '' && syntax.attribute.productHandle != null)
        .map(syntax => syntax.attribute.productHandle));
      const local = new ResourceLocalBindings(this.store, resource);
      const observedByAccessUse = new Map<ProductHandle, RuntimeBindingObservedDependency[]>();
      for (const dependency of local.observedDependencies()) {
        const dependencies = observedByAccessUse.get(dependency.occurrence.accessUseProductHandle) ?? [];
        dependencies.push(dependency);
        observedByAccessUse.set(dependency.occurrence.accessUseProductHandle, dependencies);
      }
      const accessUsesByResolution = new Map<HotDetailHandle, RuntimeExpressionAccessUse[]>();
      for (const accessUse of local.accessUses()) {
        if (accessUse.resolutionHandle == null) {
          continue;
        }
        const rows = accessUsesByResolution.get(accessUse.resolutionHandle) ?? [];
        rows.push(accessUse);
        accessUsesByResolution.set(accessUse.resolutionHandle, rows);
      }
      const resolutions = local.accessResolutions();
      const risks = uncertainLetTargets(this.store, resource);
      const computed = computedKeyLookups(this.store, resolutions);
      for (const resolution of resolutions) {
        const binding = resource.runtimeAnalysis.runtimeRendering.readBinding(resolution.bindingProductHandle);
        if (binding == null) {
          throw new Error(
            `Template access resolution '${resolution.detailHandle}' has no owning runtime binding.`,
          );
        }
        const accessUses = accessUsesByResolution.get(resolution.detailHandle) ?? [];
        const { expressionProductHandle, expression } = resolution.occurrence;
        if (!scanned.has(expressionProductHandle)) {
          scanned.add(expressionProductHandle);
          const parse = readTemplateExpressionParse(this.store, expressionProductHandle);
          // A multi-binding has one nonempty HTML value, but any individual
          // command may have inferred its entire expression from its target.
          if (parse && sourceSpanAddressForAddress(this.store, parse.sourceAddressHandle)?.role === SourceSpanRole.SyntheticAnchor) {
            inferred.add(expressionProductHandle);
          }
          const ast = parse && runtimeAcceptedBindingExpressionAstForParse(parse);
          if (ast) visitExpressionAstNodes(ast, node => {
            if (node.$kind !== 'ObjectLiteral') return;
            node.values.forEach((value, i) => {
              const key = node.keySpans[i];
              if (value.$kind === 'AccessScope' && key?.start === value.name.span.start && key.end === value.name.span.end) {
                shorthand.add(value);
              }
            });
          });
        }
        const observedDependencies = accessUses.flatMap(
          (accessUse) => observedByAccessUse.get(accessUse.productHandle) ?? [],
        );
        // In ...card the attribute name is the expression. Unlike value.bind
        // it does not also name a property to be written on the element.
        const spread = binding instanceof SpreadValueBinding && binding.attribute.rawName?.startsWith('...')
          && htmlAsciiLowercase(binding.attribute.rawName) !== '...$bindables';
        const unsafeSpread = spread && newName && (
          newName !== htmlAsciiLowercase(newName) || newName === '$attrs' || newName === '$bindables'
          || resource.compilation.html.nodes.some(node => node instanceof HtmlElement
            && node.productHandle === binding.node.productHandle
            && node.attributes.some(attr => attr.productHandle !== binding.attribute.productHandle
              && htmlAsciiLowercase(attr.rawName ?? '') === '...' + newName))
        );
        const implicitTarget = inferred.has(expressionProductHandle)
          || (!spread && 'attribute' in binding && binding.attribute && implicit.has(binding.attribute.productHandle));
        sites.push({
          definitionName: resource.compilation.definition.name,
          bindingKind: binding.bindingKind,
          resolution,
          rewriteLimit: unsafeSpread ? 'spread' : implicitTarget ? 'target' : shorthand.has(expression) ? 'key' : null,
          uncertainLet: uncertainLetAccess(this.store, risks, resolution),
          computedKey: computed.has(resolution),
          accessUses,
          observedDependencies,
        });
      }
    }
    return sites;
  }

  /** Project the TypeScript-origin reference context into the template-origin context shape. */
  private templateReferenceContextFromTypeScript(
    symbol: TypeScriptSymbolCursor | null,
    handles: boolean,
    accessSites: readonly TemplateRuntimeExpressionAccessSite[],
  ): TemplateReferenceContext | null {
    const tsContext = this.typeScriptReferenceContext(symbol, handles, accessSites);
    if (tsContext == null) {
      return null;
    }
    return templateReferenceContextFromRows({
      origin: 'typescript-member',
      relatedMemberRead: tsContext.relatedMemberRead,
      referenceBlocker: tsContext.referenceBlocker,
      selectedMemberName: tsContext.selectedMemberName,
      targetSource: tsContext.targetSource,
      renameSurface: TemplateRenameSurface.Member,
      includeTypeScriptReferences: true,
      hasDeclarationSource: true,
      hasEditableDeclarationSource: semanticEditSourceIsEditable(this.emission, tsContext.targetSource),
      bindableConventionCallbackTargetSources: tsContext.bindableConventionCallbackTargetSources,
      declarationRows: [
        templateReferenceDeclarationRow(
          tsContext.targetSource,
          tsContext.selectedMemberName,
          tsContext.targetSource,
          null,
          handles,
        ),
      ],
      templateUsageRows: tsContext.templateUsageRows,
      candidateRows: tsContext.candidateRows,
      activeSources: tsContext.activeSource == null ? [] : [tsContext.activeSource],
    });
  }

  private typeScriptReferenceContext(
    symbolCursor: TypeScriptSymbolCursor | null,
    handles: boolean,
    accessSites?: readonly TemplateRuntimeExpressionAccessSite[],
    newName?: string,
  ): TypeScriptReferenceContext | null {
    if (symbolCursor == null) {
      return null;
    }
    const { activeIdentifier, activeSource, targetSymbol } = symbolCursor;
    const targetSources = declarationSourcesForSymbol(this.emission.project, targetSymbol);
    const effectiveTargetSources = targetSources.length === 0 && activeSource != null
      ? [activeSource]
      : targetSources;
    const targetSource = effectiveTargetSources[0] ?? activeSource;
    if (targetSource == null) {
      return null;
    }
    const selectedMemberName = activeIdentifier.text;
    // Native rename may also move an implementing or overriding member.
    // Consult the same TS family used for the final edit before concluding
    // that no template (including a conditionally compiled one) participates.
    const relatedMemberRead = typeScriptRelatedMemberFamilyRead(this.emission, targetSource, newName);
    const related = relatedMemberRead.family?.references.filter(site => site.isDeclaration && site.text === selectedMemberName)
      .map(site => sourceReferenceForProjectTypeScriptSpan(this.emission.project, site.fileName, site.start, site.end, site.sourceFileRole));
    const observedTargetSources = related?.length ? uniqueSourceReferences([...effectiveTargetSources, ...related]) : effectiveTargetSources;
    const references = this.referenceRowsForTarget(
      selectedMemberName,
      targetSource,
      observedTargetSources,
      null,
      null,
      handles,
      accessSites ?? this.templateRuntimeExpressionAccessSites(newName),
      relatedMemberRead,
    );
    const bindableEvidence = this.bindablePropertyReferenceEvidence(
      selectedMemberName,
      null,
      targetSource,
      handles,
    );
    const bindableAttributeRows = bindableAttributeReferenceRows(
      this.store,
      [...this.emission.templates.resources, ...this.emission.templates.authoringResources],
      {
        surface: TemplateRenameSurface.BindableProperty,
        propertyName: selectedMemberName,
        propertyTargetIdentityHandle: null,
        propertyTargetSource: targetSource,
      },
      handles,
    );
    return {
      selectedMemberName,
      targetSource,
      activeSource,
      relatedMemberRead,
      observedTargetSources,
      bindable: bindableEvidence.matched,
      templateUsageRows: uniqueSortedTemplateReferenceRows([
        ...bindableEvidence.metadataDeclarationRows,
        ...references.templateUsageRows,
        ...bindableAttributeRows.templateUsageRows,
      ]),
      bindableConventionCallbackTargetSources: bindableEvidence.callbackTargetSources,
      referenceBlocker: bindableEvidence.blocker ?? references.referenceBlocker ?? null,
      candidateRows: [...references.candidateRows, ...bindableAttributeRows.candidateRows],
    };
  }

  private typeScriptSymbolCursor(
    query: SemanticAppQuery,
  ): TypeScriptSymbolCursor | null {
    const cursor = query.cursor;
    if (cursor == null) {
      return null;
    }
    const pathResolution = this.emission.project.sourceOwnership.resolveWorkspacePath(cursor.filePath);
    const hostPath = pathResolution.kind === 'resolved'
      ? pathResolution.source.hostPath
      : path.isAbsolute(cursor.filePath)
        ? path.resolve(cursor.filePath)
        : path.resolve(this.emission.project.workspaceRootDir, cursor.filePath);
    const sourceFile = this.emission.typeSystem.readProgramSourceFileByHostPath(hostPath);
    if (sourceFile == null) {
      return null;
    }
    if (cursor.offset == null) return null;
    const activeIdentifier = memberTokenAtOffset(sourceFile, cursor.offset);
    if (activeIdentifier == null) {
      return null;
    }
    const targetSymbol = this.emission.typeSystem.readProgramAliasedSymbolAtLocation(activeIdentifier);
    if (targetSymbol == null) {
      return null;
    }
    const activeSource = ts.isIdentifier(activeIdentifier)
      ? semanticExactSourceReference(sourceReferenceForProjectTsNode(this.emission.project, activeIdentifier))
      : sourceReferenceForProjectTypeScriptSpan(this.emission.project, sourceFile.fileName,
        activeIdentifier.getStart(sourceFile) + 1, activeIdentifier.end - 1);
    return activeSource == null ? null : { activeIdentifier, activeSource, targetSymbol };
  }
}

const enum TemplateRenameSurface {
  Member = 'member',
  BindableProperty = 'bindable-property',
  BindableAttributeAlias = 'bindable-attribute-alias',
  ResourceElement = 'resource-element',
  ResourceAttribute = 'resource-attribute',
  ResourceExpression = 'resource-expression',
  UnsupportedResource = 'unsupported-resource',
}

interface TemplateReferenceContext {
  readonly resource?: ResourceReferenceTarget;
  readonly relatedMemberRead?: TypeSystemRelatedMemberFamilyRead;
  readonly origin?: SemanticTemplateReferencesResult['origin'];
  readonly referenceBlocker?: RenameBlocker | null;
  readonly selectedMemberName: string;
  readonly targetSource: SemanticSourceReference;
  readonly renameSurface: TemplateRenameSurface;
  readonly includeTypeScriptReferences: boolean;
  readonly hasDeclarationSource: boolean;
  readonly hasEditableDeclarationSource: boolean;
  readonly bindableConventionCallbackTargetSources: readonly SemanticSourceReference[];
  readonly forceOpen: boolean;
  readonly templateUsageRows: readonly SemanticTemplateReferenceRow[];
  /** Same-name template usages with unproven provenance; never mixed into proven rows. */
  readonly candidateRows: readonly SemanticTemplateReferenceRow[];
  readonly rows: readonly SemanticTemplateReferenceRow[];
  /** Exact authored loci that select this context; this is intentionally broader than renameable output rows. */
  readonly activeSources: readonly SemanticSourceReference[];
}

function templateMemberHasTypeScriptDeclaration(
  store: KernelStore,
  declarationIdentityHandle: IdentityHandle | null,
  targetSource: SemanticSourceReference,
): boolean {
  if (declarationIdentityHandle == null) {
    return false;
  }
  const identity = store.readIdentity(declarationIdentityHandle);
  if (!(identity instanceof TypeScriptDeclarationIdentity)) {
    return false;
  }
  const declarationSource = semanticExactSourceReference(describeAddress(
    store,
    identity.declarationAddressHandle,
  ));
  return sourceReferencesMatchExactSpan(declarationSource, targetSource);
}

const unappliedScopeMessage = 'Aurelia could not apply the source boundary in aurelia.project.json. Check the configuration and its exclusions before editing.';

function semanticEditSourceIsEditable(
  emission: AureliaAppWorldProjectEmission,
  source: SemanticSourceReference | null,
): boolean {
  const exact = semanticExactSourceReference(source);
  const fileName = semanticSourceReferenceHostPath(emission.project.workspaceRootDir, exact);
  if (fileName == null) {
    return false;
  }
  const admission = projectSourceAdmissionForHostPath(emission.project, fileName);
  if (admission?.role === SourceFileRole.Template) {
    return true;
  }
  return admission?.role === SourceFileRole.AppSource
    && emission.typeSystem.isProjectEditableProgramSourceFileByHostPath(fileName);
}

function semanticEditProgramSourceFile(
  emission: AureliaAppWorldProjectEmission,
  source: SemanticSourceReference | null,
): ts.SourceFile | null {
  const exact = semanticExactSourceReference(source);
  const fileName = semanticSourceReferenceHostPath(emission.project.workspaceRootDir, exact);
  return fileName == null
    ? null
    : emission.typeSystem.readProjectEditableProgramSourceFileByHostPath(fileName);
}

interface TemplateReferenceTarget {
  readonly selectedMemberName: string;
  readonly targetSource: SemanticSourceReference;
  readonly targetIdentityHandle: IdentityHandle | null;
  readonly declarationSource: SemanticSourceReference | null;
  readonly declarationSourceAddressHandle: NonNullable<SemanticTemplateReferenceRow['handles']>['sourceAddressHandle'];
  readonly renameSurface: TemplateRenameSurface;
  readonly includeTypeScriptReferences?: boolean;
  readonly observedTargetSources?: readonly SemanticSourceReference[];
  readonly bindableAttributeTarget?: BindableAttributeReferenceTarget | null;
}

type BindableAttributeReferenceTarget = {
  readonly surface: TemplateRenameSurface.BindableProperty;
  readonly propertyName: string;
  readonly propertyTargetIdentityHandle: IdentityHandle | null;
  readonly propertyTargetSource: SemanticSourceReference | null;
} | {
  readonly surface: TemplateRenameSurface.BindableAttributeAlias;
  readonly aliasName: string;
  readonly aliasTargetSource: SemanticSourceReference;
};

interface BindablePropertyReferenceEvidence {
  readonly matched: boolean;
  readonly blocker: RenameBlocker | null;
  readonly metadataDeclarationRows: readonly SemanticTemplateReferenceRow[];
  readonly callbackTargetSources: readonly SemanticSourceReference[];
}

function emptyBindablePropertyReferenceEvidence(): BindablePropertyReferenceEvidence {
  return {
    matched: false,
    blocker: null,
    metadataDeclarationRows: [],
    callbackTargetSources: [],
  };
}

function bindablePropertyTargetMatches(
  candidateIdentityHandle: IdentityHandle | null,
  candidateSource: SemanticSourceReference | null,
  targetIdentityHandle: IdentityHandle | null,
  targetSource: SemanticSourceReference | null,
): boolean {
  return (
    candidateIdentityHandle != null
    && targetIdentityHandle != null
    && candidateIdentityHandle === targetIdentityHandle
  ) || sourceReferencesMatchExactSpan(candidateSource, targetSource);
}

function uniqueSourceReferences(
  sources: readonly SemanticSourceReference[],
): readonly SemanticSourceReference[] {
  const seen = new Set<string>();
  const unique: SemanticSourceReference[] = [];
  for (const source of sources) {
    const key = `${source.path ?? ''}:${source.start ?? ''}:${source.end ?? ''}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    unique.push(source);
  }
  return unique;
}

interface ResourceReferenceTarget {
  readonly resourceKind: ResourceDefinitionKind | `${ResourceDefinitionKind}`;
  readonly selectedName: string;
  readonly targetSource: SemanticSourceReference;
  readonly definitionProductHandle: ProductHandle | null;
  readonly sourceAddressHandle: NonNullable<SemanticTemplateReferenceRow['handles']>['sourceAddressHandle'];
}

function resourceReferenceSelectionsAtCursor(
  store: KernelStore,
  definition: FullResourceDefinition,
  cursor: NonNullable<SemanticAppQuery['cursor']>,
): readonly ResourceReferenceContextSelection[] {
  const declarations = authoredResourceReferenceDeclarations(store, definition);
  return declarations
    .filter((declaration) =>
      semanticSourceReferenceContainsFileOffset(declaration.source, cursor.filePath, cursor.offset)
    )
    .map((declaration) => ({
      resourceKind: taxonomyResourceKindForDefinition(definition),
      selectedName: declaration.name,
      targetSource: declaration.source,
      definitionProductHandle: definition.productHandle,
      sourceAddressHandle: declaration.sourceAddressHandle,
      declarations,
      includeConventionTargetDeclaration: false,
      activeSources: [declaration.source],
    }));
}

function resourceReferenceSelectionForTypeScriptTarget(
  store: KernelStore,
  definition: FullResourceDefinition,
  activeSource: SemanticSourceReference,
): ResourceReferenceContextSelection | null {
  const declarations = authoredResourceReferenceDeclarations(store, definition);
  const targetDeclaration = declarations.find((declaration) =>
    declaration.declarationKind === SemanticTemplateResourceDeclarationKind.PrimaryName
  ) ?? declarations[0] ?? null;
  const targetSource = targetDeclaration?.source
    ?? semanticExactSourceReference(describeAddress(store, definition.target.addressHandle));
  const selectedName = resourceReferenceDisplayName(definition);
  if (targetSource == null || selectedName == null) {
    return null;
  }
  return {
    resourceKind: taxonomyResourceKindForDefinition(definition),
    selectedName,
    targetSource,
    definitionProductHandle: definition.productHandle,
    sourceAddressHandle: targetDeclaration?.sourceAddressHandle ?? definition.target.addressHandle,
    declarations,
    includeConventionTargetDeclaration: resourceDefinitionHasConventionContribution(definition),
    activeSources: [activeSource],
  };
}

function resourceDefinitionHasConventionContribution(
  definition: FullResourceDefinition,
): boolean {
  return definition.contributions.some((contribution) =>
    String(contribution.contributionKind) === String(NamedResourceDefinitionContributionKind.Convention)
  );
}

function authoredResourceReferenceDeclarations(
  store: KernelStore,
  definition: FullResourceDefinition,
): readonly ResourceReferenceDeclarationSelection[] {
  const declarations: ResourceReferenceDeclarationSelection[] = [];
  if (definition.type === ResourceDefinitionKind.AttributePattern) {
    for (const pattern of definition.patterns) {
      const source = semanticExactSourceReference(describeAddress(store, pattern.addressHandle));
      if (source != null) {
        declarations.push({
          name: pattern.pattern,
          source,
          sourceAddressHandle: pattern.addressHandle,
          declarationKind: SemanticTemplateResourceDeclarationKind.PatternName,
        });
      }
    }
    return declarations.sort(resourceReferenceDeclarationOrder);
  }
  const definitionNameSourceAddressHandle = resourceDefinitionNameSourceAddressHandle(definition);
  if (definitionNameSourceAddressHandle != null) {
    const source = semanticExactSourceReference(describeAddress(store, definitionNameSourceAddressHandle));
    if (source != null) {
      declarations.push({
        name: definition.name,
        source,
        sourceAddressHandle: definitionNameSourceAddressHandle,
        declarationKind: SemanticTemplateResourceDeclarationKind.PrimaryName,
      });
    }
  }
  for (const alias of definition.aliases) {
    const source = semanticExactSourceReference(describeAddress(store, alias.addressHandle));
    if (source != null) {
      declarations.push({
        name: alias.name,
        source,
        sourceAddressHandle: alias.addressHandle,
        declarationKind: SemanticTemplateResourceDeclarationKind.AliasName,
      });
    }
  }
  return declarations.sort(resourceReferenceDeclarationOrder);
}

function resourceReferenceDisplayName(
  definition: FullResourceDefinition,
): string | null {
  return definition.type === ResourceDefinitionKind.AttributePattern
    ? definition.patterns[0]?.pattern ?? definition.target.localName
    : definition.name;
}

function resourceReferenceDeclarationOrder(
  left: ResourceReferenceDeclarationSelection,
  right: ResourceReferenceDeclarationSelection,
): number {
  return (left.source.path ?? '').localeCompare(right.source.path ?? '')
    || (left.source.start ?? -1) - (right.source.start ?? -1)
    || left.name.localeCompare(right.name);
}

interface ReferenceRowsForTarget {
  readonly referenceBlocker?: RenameBlocker | null;
  readonly templateUsageRows: readonly SemanticTemplateReferenceRow[];
  readonly candidateRows: readonly SemanticTemplateReferenceRow[];
}

interface TemplateRuntimeExpressionAccessSite {
  readonly rewriteLimit: 'target' | 'key' | 'spread' | null;
  readonly uncertainLet: UncertainLetTarget | null;
  readonly definitionName: string;
  readonly bindingKind: SemanticTemplateReferenceRow['bindingKind'];
  readonly resolution: RuntimeBindingExpressionAccessResolution;
  /** The lookup does not own the scope name in its key expression. */
  readonly computedKey: boolean;
  readonly accessUses: readonly RuntimeExpressionAccessUse[];
  readonly observedDependencies: readonly RuntimeBindingObservedDependency[];
}

interface TypeScriptReferenceContext {
  readonly bindable: boolean;
  readonly observedTargetSources: readonly SemanticSourceReference[];
  readonly relatedMemberRead: TypeSystemRelatedMemberFamilyRead;
  readonly referenceBlocker: RenameBlocker | null;
  readonly selectedMemberName: string;
  readonly targetSource: SemanticSourceReference;
  readonly activeSource: SemanticSourceReference | null;
  readonly templateUsageRows: readonly SemanticTemplateReferenceRow[];
  readonly bindableConventionCallbackTargetSources: readonly SemanticSourceReference[];
  /** Same-name template usages with unproven provenance; never mixed into proven rows. */
  readonly candidateRows: readonly SemanticTemplateReferenceRow[];
}

interface TypeScriptSymbolCursor {
  readonly activeIdentifier: ts.Identifier | ts.StringLiteralLike;
  readonly activeSource: SemanticSourceReference;
  readonly targetSymbol: ts.Symbol;
}

interface ResourceReferenceDeclarationSelection {
  readonly name: string;
  readonly source: SemanticSourceReference;
  readonly sourceAddressHandle: AddressHandle | null;
  readonly declarationKind: SemanticTemplateResourceDeclarationKind;
}

interface ResourceReferenceContextSelection {
  readonly resourceKind: ResourceDefinitionKind | `${ResourceDefinitionKind}`;
  readonly selectedName: string;
  readonly targetSource: SemanticSourceReference;
  readonly definitionProductHandle: ProductHandle | null;
  readonly sourceAddressHandle: AddressHandle | null;
  readonly declarations: readonly ResourceReferenceDeclarationSelection[];
  readonly includeConventionTargetDeclaration: boolean;
  readonly activeSources: readonly SemanticSourceReference[];
}

interface ActiveTemplateReferenceContext {
  readonly context: TemplateReferenceContext;
  readonly activeRow: SemanticTemplateReferenceRow;
  readonly activeSource: SemanticSourceReference;
}

function diagnosticContainsCursor(
  diagnostic: SemanticTemplateDiagnosticRow,
  cursor: NonNullable<SemanticAppQuery['cursor']>,
): boolean {
  return semanticSourceReferenceContainsFileOffset(diagnostic.source, cursor.filePath, cursor.offset);
}

function templateCodeActionForDiagnostic(
  store: KernelStore,
  emission: AureliaAppWorldProjectEmission,
  diagnostic: SemanticTemplateDiagnosticRow,
): SemanticTemplateCodeActionRow | null {
  return declareViewModelMemberCodeActionForDiagnostic(emission, diagnostic)
    ?? registerFrameworkCapabilityCodeActionForDiagnostic(store, emission, diagnostic);
}

function declareViewModelMemberCodeActionForDiagnostic(
  emission: AureliaAppWorldProjectEmission,
  diagnostic: SemanticTemplateDiagnosticRow,
): SemanticTemplateCodeActionRow | null {
  if (!diagnosticHasViewModelMemberDeclarationPlan(diagnostic)) {
    return null;
  }
  if (!semanticEditSourceIsEditable(emission, diagnostic.source)) {
    return null;
  }
  const suggestion = diagnostic.suggestion;

  const memberName = suggestion.targetMemberName ?? suggestion.actionTarget?.memberName ?? diagnostic.selectedMemberName;
  if (memberName == null || !isValidRenameIdentifier(memberName)) {
    return null;
  }

  const owner = diagnostic.template.owner;
  if (owner == null) return null;
  const edit = declareViewModelMemberEdit(emission, owner.declaration, memberName);
  if (edit == null) {
    return null;
  }
  const repair = diagnosticRepairAffordanceForSuggestion(suggestion);
  if (repair == null) {
    return null;
  }

  return {
    title: `Declare member '${memberName}' on ${owner.name}${owner.sharedTemplate ? ` (<${owner.resourceName}>)` : ''}`,
    kind: 'quickfix',
    diagnostics: [diagnostic],
    repair,
    edits: [edit],
    isPreferred: true,
  };
}

function registerFrameworkCapabilityCodeActionForDiagnostic(
  store: KernelStore,
  emission: AureliaAppWorldProjectEmission,
  diagnostic: SemanticTemplateDiagnosticRow,
): SemanticTemplateCodeActionRow | null {
  if (!diagnosticHasFrameworkCapabilityRegistrationPlan(diagnostic)) {
    return null;
  }
  if (!semanticEditSourceIsEditable(emission, diagnostic.source)) {
    return null;
  }
  const actionSource = semanticExactSourceReference(diagnostic.suggestion.actionTarget?.source ?? diagnostic.source);
  const demand = frameworkCapabilityDemandForDiagnostic(store, emission, diagnostic, actionSource);
  if (
    demand == null
    || demand.admissionState !== FrameworkCapabilityAdmissionState.NotAdmitted
    || demand.availabilityState !== FrameworkCapabilityAvailabilityState.EvidenceFound
  ) {
    return null;
  }
  const resource = templateResourceForCapabilityDemand(emission, demand);
  if (resource == null) {
    return null;
  }

  const admission = aureliaFrameworkRegistrationAdmissionSource({
    capability: demand.requiredCapability,
    requiredRegistrationKinds: demand.requiredRegistrationKinds,
    preferredModuleName: demand.recommendedModuleName,
  });
  if (admission == null) {
    return null;
  }
  const edits = frameworkRegistrationAdmissionEdits(store, emission, resource, admission);
  if (edits == null) {
    return null;
  }
  const registrationLabel = admission.registrationExpressions
    .map((expression) => aureliaEntrypointRegistrationExpressionText(expression).trim())
    .filter((expression) => expression.length > 0)
    .join(', ');
  const suggestion = diagnostic.suggestion;
  const repair = diagnosticRepairAffordanceForSuggestion(suggestion);
  if (repair == null) {
    return null;
  }
  return {
    title: `Register ${registrationLabel} for ${demand.requiredCapability}`,
    kind: 'quickfix',
    diagnostics: [diagnostic],
    repair,
    edits,
    isPreferred: true,
  };
}

function diagnosticHasFrameworkCapabilityRegistrationPlan(
  diagnostic: SemanticTemplateDiagnosticRow,
): diagnostic is SemanticTemplateDiagnosticRow & {
  readonly suggestion: NonNullable<SemanticTemplateDiagnosticRow['suggestion']>;
} {
  const suggestion = diagnostic.suggestion;
  return diagnostic.diagnosticKind === 'framework-capability-not-registered'
    && suggestion?.suggestionKind === 'register-framework-capability'
    && suggestion.actionKind === 'register-framework-capability'
    && suggestion.actionTarget?.targetKind === 'framework-capability';
}

function frameworkCapabilityDemandForDiagnostic(
  store: KernelStore,
  emission: AureliaAppWorldProjectEmission,
  diagnostic: SemanticTemplateDiagnosticRow,
  actionSource: SemanticSourceReference | null,
): FrameworkCapabilityDemand | null {
  const requiredCapabilityValue = diagnostic.suggestion?.targetMemberName ?? diagnostic.missingInput;
  if (!isFrameworkRegistrationCapability(requiredCapabilityValue)) {
    return null;
  }
  const requiredCapability = requiredCapabilityValue;
  const demands = emission.capabilityDemands.readDemands();
  const identified = diagnostic.diagnosticIdentityHandle == null
    ? null
    : demands.find((demand) => demand.identityHandle === diagnostic.diagnosticIdentityHandle) ?? null;
  if (
    identified != null
    && identified.requiredCapability === requiredCapability
    && identified.admissionState === FrameworkCapabilityAdmissionState.NotAdmitted
  ) {
    return identified;
  }
  const candidates = demands.filter((demand) => {
    const demandSource = semanticExactSourceReference(describeAddress(store, demand.sourceAddressHandle));
    return demand.requiredCapability === requiredCapability
      && demand.admissionState === FrameworkCapabilityAdmissionState.NotAdmitted
      && sourceReferencesMatchExactSpan(demandSource, actionSource);
  });
  return candidates.length === 1 ? candidates[0]! : null;
}

function templateResourceForCapabilityDemand(
  emission: AureliaAppWorldProjectEmission,
  demand: FrameworkCapabilityDemand,
): TemplateResourceEmission | null {
  if (
    demand.analysisContextProductHandle == null
    || demand.resourceDefinitionProductHandle == null
  ) {
    return null;
  }
  return [
    ...emission.templates.resources,
    ...emission.templates.authoringResources,
  ].find((resource) =>
    resource.compilation.analysisContextProductHandle === demand.analysisContextProductHandle
    && resource.compilation.definition.productHandle === demand.resourceDefinitionProductHandle
  ) ?? null;
}

function frameworkRegistrationAdmissionEdits(
  store: KernelStore,
  emission: AureliaAppWorldProjectEmission,
  resource: TemplateResourceEmission,
  admission: AureliaFrameworkRegistrationAdmissionSource,
): SemanticTemplateCodeActionEdits | null {
  const appStep = appRootStepForTemplateResource(emission, resource, ConfigurationStepKind.AureliaApp);
  const appSource = semanticExactSourceReference(describeAddress(store, appStep?.sourceAddressHandle ?? null));
  if (appSource?.path == null || appSource.start == null || appSource.end == null) {
    return null;
  }
  const sourceFile = semanticEditProgramSourceFile(emission, appSource);
  if (sourceFile == null) {
    return null;
  }
  const operations = planFrameworkRegistrationSourceOperations(sourceFile, emission.typeSystem, admission, appSource.start, appSource.end);
  return operations == null ? null : nonEmptyTemplateCodeActionEdits(operations.map(frameworkRegistrationAdmissionCodeActionEdit));
}

function nonEmptyTemplateCodeActionEdits(
  edits: readonly SemanticTemplateCodeActionEditRow[],
): SemanticTemplateCodeActionEdits | null {
  const first = edits[0];
  return first == null ? null : [first, ...edits.slice(1)];
}

function frameworkRegistrationAdmissionCodeActionEdit(
  edit: TypeScriptSourceOperationEdit,
): SemanticTemplateCodeActionEditRow {
  return {
    editKind: SemanticTemplateCodeActionEditKind.RegisterFrameworkCapability,
    source: {
      kind: edit.editKind,
      label: `${edit.sourceFilePath}@${edit.start}..${edit.end}`,
      path: edit.sourceFilePath,
      start: edit.start,
      end: edit.end,
    },
    oldText: edit.oldText,
    newText: edit.newText,
  };
}

function appRootStepForTemplateResource(
  emission: AureliaAppWorldProjectEmission,
  resource: TemplateResourceEmission,
  stepKind: ConfigurationStepKind,
): ConfigurationStep | null {
  const appRoot = resource.compilation.compilerWorld.world.appRoot;
  if (appRoot?.productHandle == null && appRoot?.identityHandle == null) {
    return null;
  }
  const configuration = emission.configuration.readConfiguration();
  const sequenceProductHandles = new Set<ProductHandle>();
  for (const sequence of configuration.sequences) {
    if (
      (appRoot.productHandle != null && sequence.appRoot?.productHandle === appRoot.productHandle)
      || (appRoot.identityHandle != null && sequence.appRoot?.identityHandle === appRoot.identityHandle)
    ) {
      sequenceProductHandles.add(sequence.productHandle);
    }
  }
  return configuration.steps.find((step) =>
    step.stepKind === stepKind
    && step.sequence?.productHandle != null
    && sequenceProductHandles.has(step.sequence.productHandle)
  ) ?? null;
}

function diagnosticHasViewModelMemberDeclarationPlan(
  diagnostic: SemanticTemplateDiagnosticRow,
): diagnostic is SemanticTemplateDiagnosticRow & {
  readonly suggestion: NonNullable<SemanticTemplateDiagnosticRow['suggestion']>;
} {
  const suggestion = diagnostic.suggestion;
  if (
    diagnostic.diagnosticKind !== 'missing-expression-member'
    || suggestion?.suggestionKind !== 'declare-explicit-member'
    || suggestion.actionKind !== 'declare-member'
    || suggestion.actionTarget?.targetKind !== 'expression'
    || diagnostic.ownerTypeDisplay != null
    || diagnostic.ownerTypeShapeKind != null
    || diagnostic.ownerTypeOrigin != null
  ) {
    return false;
  }

  const diagnosticSource = semanticExactSourceReference(diagnostic.source);
  const actionSource = semanticExactSourceReference(suggestion.actionTarget.source);
  return sourceReferencesMatchExactSpan(diagnosticSource, actionSource)
    && suggestion.actionTarget.memberName === (suggestion.targetMemberName ?? diagnostic.selectedMemberName);
}

function declareViewModelMemberEdit(
  emission: AureliaAppWorldProjectEmission,
  declaration: SemanticSourceReference,
  memberName: string,
): SemanticTemplateCodeActionEditRow | null {
  if (declaration.start == null || declaration.end == null) return null;
  const sourceFile = semanticEditProgramSourceFile(emission, declaration);
  if (sourceFile == null) {
    return null;
  }
  const classDecl = classAtDeclarationSpan(sourceFile, declaration.start, declaration.end);
  if (classDecl == null) {
    return null;
  }
  const typeSystem = emission.typeSystem.forSourceFile(sourceFile.fileName);
  const instance = typeSystem.readRuntimeTargetType(classDecl);
  const checker = typeSystem.checker;
  if (instance == null
      || checkerPropertySymbol(checker, instance, memberName) != null
      || checkerClassHasUnresolvedBase(checker, instance)) {
    return null;
  }

  const insertion = classMemberInsertion(sourceFile, classDecl);
  const field = (sourceFile.flags & ts.NodeFlags.JavaScriptFile) !== 0 ? `${memberName};` : `${memberName}!: unknown;`;
  const newText = buildBlockInsertion(
    sourceFile.text,
    insertion.offset,
    `${insertion.indent}${field}`,
  );
  return {
    editKind: SemanticTemplateCodeActionEditKind.DeclareViewModelMember,
    source: {
      kind: 'typescript-node',
      label: `${sourceFile.fileName}@${insertion.offset}..${insertion.offset}`,
      path: sourceFile.fileName,
      start: insertion.offset,
      end: insertion.offset,
    },
    oldText: '',
    newText,
  };
}

function classAtDeclarationSpan(
  sourceFile: ts.SourceFile,
  start: number,
  end: number,
): ts.ClassLikeDeclaration | undefined {
  function find(node: ts.Node): ts.ClassLikeDeclaration | undefined {
    if (node.pos > start || node.end < end) return undefined;
    if (ts.isClassLike(node) && node.end === end && node.getStart(sourceFile) === start) return node;
    return ts.forEachChild(node, find);
  }
  return find(sourceFile);
}

function classMemberInsertion(
  sourceFile: ts.SourceFile,
  classDecl: ts.ClassLikeDeclaration,
): { readonly offset: number; readonly indent: string } {
  const members = [...classDecl.members];
  if (members.length > 0) {
    const last = members[members.length - 1]!;
    return {
      offset: last.getEnd(),
      indent: lineIndentAt(sourceFile.text, last.getStart(sourceFile)),
    };
  }
  return {
    offset: classDecl.members.pos,
    indent: `${lineIndentAt(sourceFile.text, classDecl.getStart(sourceFile))}${detectIndentUnit(sourceFile.text)}`,
  };
}

function buildBlockInsertion(
  text: string,
  offset: number,
  block: string,
): string {
  const newline = detectNewline(text);
  const before = offset > 0 ? text[offset - 1] : '';
  const after = offset < text.length ? text[offset] : '';
  const needsLeading = offset > 0 && before !== '\n' && before !== '\r';
  const needsTrailing = offset < text.length && after !== '\n' && after !== '\r';
  return `${needsLeading ? newline : ''}${block}${needsTrailing ? newline : ''}`;
}

function detectNewline(text: string): string {
  return text.includes('\r\n') ? '\r\n' : '\n';
}

function detectIndentUnit(text: string): string {
  const match = /(?:^|\r?\n)([ \t]+)\S/u.exec(text);
  return match?.[1]?.includes('\t') ? '\t' : '  ';
}

function lineIndentAt(text: string, offset: number): string {
  const start = text.lastIndexOf('\n', Math.max(0, offset - 1)) + 1;
  const match = /^[ \t]*/u.exec(text.slice(start, offset));
  return match?.[0] ?? '';
}

function uniqueTemplateCodeActionRows(
  rows: readonly SemanticTemplateCodeActionRow[],
): readonly SemanticTemplateCodeActionRow[] {
  const indexes = new Map<string, number>();
  const unique: SemanticTemplateCodeActionRow[] = [];
  for (const row of rows) {
    const key = templateCodeActionPlanKey(row);
    const existingIndex = indexes.get(key);
    if (existingIndex != null) {
      const existing = unique[existingIndex]!;
      unique[existingIndex] = {
        ...existing,
        diagnostics: uniqueTemplateCodeActionDiagnostics([
          ...existing.diagnostics,
          ...row.diagnostics,
        ]),
        isPreferred: existing.isPreferred && row.isPreferred,
      };
      continue;
    }
    indexes.set(key, unique.length);
    unique.push(row);
  }
  return unique;
}

function templateCodeActionPlanKey(
  row: SemanticTemplateCodeActionRow,
): string {
  return JSON.stringify([
    row.title,
    row.kind,
    row.repair.actionKind,
    row.repair.planKind,
    row.repair.changeDomain,
    row.repair.readiness,
    row.repair.targetSourceCoverage,
    row.edits.map((edit) => ({
      editKind: edit.editKind,
      path: edit.source?.path ?? null,
      start: edit.source?.start ?? null,
      end: edit.source?.end ?? null,
      oldText: edit.oldText,
      newText: edit.newText,
    })),
  ]);
}

function uniqueTemplateCodeActionDiagnostics(
  diagnostics: readonly SemanticTemplateDiagnosticRow[],
): [SemanticTemplateDiagnosticRow, ...SemanticTemplateDiagnosticRow[]] {
  const seen = new Set<string>();
  const unique: SemanticTemplateDiagnosticRow[] = [];
  for (const diagnostic of diagnostics) {
    const key = templateCodeActionDiagnosticKey(diagnostic);
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    unique.push(diagnostic);
  }
  return [unique[0]!, ...unique.slice(1)];
}

function templateCodeActionDiagnosticKey(
  diagnostic: SemanticTemplateDiagnosticRow,
): string {
  const productHandle = diagnostic.handles?.semanticProductHandle;
  if (productHandle != null) {
    return `product:${productHandle}`;
  }
  return JSON.stringify([
    diagnostic.diagnosticAuthority,
    diagnostic.diagnosticKind,
    diagnostic.frameworkErrorCode,
    diagnostic.source?.path ?? null,
    diagnostic.source?.start ?? null,
    diagnostic.source?.end ?? null,
    diagnostic.subject?.subjectKind ?? null,
    diagnostic.subject?.subjectName ?? null,
    diagnostic.suggestion?.suggestionKind ?? null,
    diagnostic.suggestion?.actionKind ?? null,
  ]);
}

function invalidRenameCursor(): SemanticRuntimeAnswer<SemanticTemplateRenameResult> {
  const unavailable = templateRenameUnavailable(
    SemanticTemplateRenameUnavailableReason.NoSourceBackedMember,
    'Rename requires a valid in-bounds source cursor.', null, null, null,
  );
  return answer(SemanticRuntimeAnswerResult.Invalid, unavailable.summary, unavailable.value, NON_APPLICABLE_ANSWER_OPTIONS);
}

function templateRenameUnavailable(
  reason: SemanticTemplateRenameUnavailableReason,
  summary: string,
  selectedMemberName: string | null,
  targetSource: SemanticSourceReference | null,
  activeSource: SemanticSourceReference | null,
  status: SemanticTemplateRenameStatus = SemanticTemplateRenameStatus.NotAvailable,
  coverage: SemanticRuntimeAnswerCoverage = SemanticRuntimeAnswerCoverage.Complete,
  evidence: {
    readonly guardedNativeRename?: true;
    readonly checkedPeerTemplates?: true;
    readonly editBlocker?: SemanticTemplateRenameResult['editBlocker'];
    readonly blockingSource?: SemanticSourceReference | null;
    readonly candidateRows?: readonly SemanticTemplateReferenceRow[];
    readonly templateReferenceCount?: number;
    readonly typeScriptReferenceCount?: number;
  } = {},
): SemanticRuntimeAnswer<SemanticTemplateRenameResult> {
  return answer(
    SemanticRuntimeAnswerResult.Answered,
    summary,
    {
      displayText: summary,
      status,
      reason,
      ...(evidence.guardedNativeRename && { guardedNativeRename: true as const }),
      ...(evidence.checkedPeerTemplates && { checkedPeerTemplates: true as const }),
      ...(evidence.editBlocker == null ? {} : { editBlocker: evidence.editBlocker }),
      ...(evidence.blockingSource == null ? {} : { blockingSource: evidence.blockingSource }),
      selectedMemberName,
      placeholder: selectedMemberName,
      targetSource,
      activeSource,
      edits: [],
      candidateRows: evidence.candidateRows ?? [],
      templateReferenceCount: evidence.templateReferenceCount ?? 0,
      typeScriptReferenceCount: evidence.typeScriptReferenceCount ?? 0,
    },
    {
      selection: selectedMemberName == null && targetSource == null
        ? SemanticRuntimeAnswerSelection.Absent
        : SemanticRuntimeAnswerSelection.Exact,
      coverage,
    },
  );
}

function unresolvedCandidateRenameSummary(
  selectedMemberName: string,
  candidates: readonly SemanticTemplateReferenceRow[],
): string {
  if (candidates.some(row => row.referenceKind === SemanticTemplateReferenceKind.BindableAttribute)) {
    return `Rename for '${selectedMemberName}' was refused because the public attribute mapping is unresolved or differs across template owners. Check the locations in candidateRows before editing.`;
  }
  const count = candidates.length;
  return `Rename for '${selectedMemberName}' was refused because ${count} same-name authored ${
    count === 1 ? 'location has' : 'locations have'
  } an unresolved target identity. Inspect all candidate locations and reasons before editing.`;
}

function activeTemplateReferenceContext(
  contexts: readonly TemplateReferenceContext[],
  cursor: SemanticAppQuery['cursor'],
): TemplateReferenceContext | null {
  for (const context of contexts) {
    if (context.activeSources.some((source) =>
      semanticSourceReferenceContainsFileOffset(source, cursor?.filePath, cursor?.offset)
    )) {
      return context;
    }
  }
  return null;
}

function templateOwnerResolvesReference(
  owner: SemanticTemplateCursorOwnerContext,
  row: SemanticTemplateReferenceRow,
): boolean {
  const matches = (target: SemanticSourceReference | null | undefined) => sourceReferencesMatchExactSpan(target ?? null, row.targetSource);
  switch (row.referenceKind) {
    case SemanticTemplateReferenceKind.ResourceUsage:
      return matches(owner.selectedDefinition?.matchedNameSource ?? owner.selectedDefinition?.nameSource);
    case SemanticTemplateReferenceKind.BindableAttribute:
      return [owner.selectedBindable?.propertySource, owner.selectedBindable?.attributeSource, owner.selectedBindable?.nameSource].some(matches);
    default:
      return matches(owner.selectedMember?.declarationSource ?? owner.selectedMember?.source);
  }
}

function activeTemplateRenameContext(
  contexts: readonly TemplateReferenceContext[],
  cursor: SemanticAppQuery['cursor'],
): ActiveTemplateReferenceContext | null {
  for (const context of contexts) {
    const activeRow = activeRenameRow(context.rows, cursor);
    const activeSource = semanticExactSourceReference(activeRow?.source ?? null);
    if (activeRow != null && activeSource != null) {
      return { context, activeRow, activeSource };
    }
  }
  return null;
}

function activeRenameRow(
  rows: readonly SemanticTemplateReferenceRow[],
  cursor: SemanticAppQuery['cursor'],
): SemanticTemplateReferenceRow | null {
  for (const row of rows) {
    if (!referenceRowSupportsRename(row)) {
      continue;
    }
    const source = semanticExactSourceReference(row.source);
    if (source != null && semanticSourceReferenceContainsFileOffset(source, cursor?.filePath, cursor?.offset)) {
      return row;
    }
  }
  return null;
}

function referenceRowSupportsRename(row: SemanticTemplateReferenceRow): boolean {
  return row.referenceKind === SemanticTemplateReferenceKind.Declaration
    || row.referenceKind === SemanticTemplateReferenceKind.TemplateUsage
    || row.referenceKind === SemanticTemplateReferenceKind.ResourceUsage
    || row.referenceKind === SemanticTemplateReferenceKind.BindableAttribute;
}

function referenceRowNeedsTemplateRenameEdit(
  row: SemanticTemplateReferenceRow,
  surface: TemplateRenameSurface,
  selectedMemberName: string,
): boolean {
  if (
    row.referenceKind === SemanticTemplateReferenceKind.BindableAttribute
    && isBindablePropertyRenameSurface(surface)
    && row.bindableAttributeSourceKind === SemanticTemplateBindableAttributeSourceKind.ExplicitAlias
  ) {
    return false;
  }
  if (
    (
      row.referenceKind === SemanticTemplateReferenceKind.ResourceUsage
      || row.referenceKind === SemanticTemplateReferenceKind.Declaration
    )
    && isResourceRenameSurface(surface)
    && (surface === TemplateRenameSurface.ResourceExpression
      ? row.name !== selectedMemberName
      : row.name.toLowerCase() !== selectedMemberName.toLowerCase())
  ) {
    return false;
  }
  return referenceRowSupportsRename(row)
    && (
      row.referenceKind !== SemanticTemplateReferenceKind.Declaration
      || surface === TemplateRenameSurface.ResourceElement
      || surface === TemplateRenameSurface.ResourceAttribute
      || surface === TemplateRenameSurface.ResourceExpression
      || surface === TemplateRenameSurface.BindableAttributeAlias
      || row.bindableDeclarationKind === SemanticTemplateBindableDeclarationKind.PropertyName
      || !sourceReferenceLooksTypeScript(row.targetSource)
    );
}

function isValidRenameName(value: string, surface: TemplateRenameSurface): boolean {
  if (surface === TemplateRenameSurface.ResourceExpression) {
    return isAureliaExpressionIdentifier(value);
  }
  if (isTemplateAddressableResourceRenameSurface(surface) || surface === TemplateRenameSurface.BindableAttributeAlias) {
    return isValidTemplateAddressableResourceName(value);
  }
  return isValidRenameIdentifier(value);
}

function invalidRenameNameMessage(value: string, surface: TemplateRenameSurface): string {
  if (surface === TemplateRenameSurface.BindableAttributeAlias) {
    return `Rename target '${value}' is not a valid Aurelia bindable attribute alias. Use lowercase letters, digits, '_' or '-' because Aurelia resolves template attribute names from lowercased HTML.`;
  }
  if (surface === TemplateRenameSurface.ResourceExpression) {
    return `Rename target '${value}' is not a valid Aurelia expression resource identifier.`;
  }
  return isTemplateAddressableResourceRenameSurface(surface)
    ? `Rename target '${value}' is not a valid Aurelia template resource name. Use lowercase letters, digits, '_' or '-' because Aurelia resolves template element and attribute names from lowercased HTML.`
    : `Rename target '${value}' is not a valid TypeScript identifier.`;
}

function isBindablePropertyRenameSurface(surface: TemplateRenameSurface): boolean {
  return surface === TemplateRenameSurface.Member
    || surface === TemplateRenameSurface.BindableProperty;
}

function preservedBindableAliases(rows: readonly SemanticTemplateReferenceRow[]) {
  const preserved = rows.filter(row => row.referenceKind === SemanticTemplateReferenceKind.BindableAttribute
    && row.bindableAttributeSourceKind === SemanticTemplateBindableAttributeSourceKind.ExplicitAlias);
  return { total: preserved.length, rows: preserved.slice(0, 3) };
}

function isResourceRenameSurface(surface: TemplateRenameSurface): boolean {
  return isTemplateAddressableResourceRenameSurface(surface)
    || surface === TemplateRenameSurface.ResourceExpression;
}

function isTemplateAddressableResourceRenameSurface(surface: TemplateRenameSurface): boolean {
  return surface === TemplateRenameSurface.ResourceElement
    || surface === TemplateRenameSurface.ResourceAttribute;
}

function isValidTemplateAddressableResourceName(value: string): boolean {
  return /^[a-z][0-9a-z_-]*$/u.test(value);
}

function isValidRenameIdentifier(value: string): boolean {
  if (value.length === 0 || TYPESCRIPT_RESERVED_IDENTIFIER_WORDS.has(value)) return false;
  const [first, ...rest] = value;
  return ts.isIdentifierStart(first!.codePointAt(0)!, ts.ScriptTarget.Latest)
    && rest.every(character => ts.isIdentifierPart(character.codePointAt(0)!, ts.ScriptTarget.Latest));
}

const TYPESCRIPT_RESERVED_IDENTIFIER_WORDS = new Set([
  'break',
  'case',
  'catch',
  'class',
  'const',
  'continue',
  'debugger',
  'default',
  'delete',
  'do',
  'else',
  'enum',
  'export',
  'extends',
  'false',
  'finally',
  'for',
  'function',
  'if',
  'import',
  'in',
  'instanceof',
  'new',
  'null',
  'return',
  'super',
  'switch',
  'this',
  'throw',
  'true',
  'try',
  'typeof',
  'var',
  'void',
  'while',
  'with',
  'as',
  'implements',
  'interface',
  'let',
  'package',
  'private',
  'protected',
  'public',
  'static',
  'yield',
]);

function routeKeyRefusal(key: string) {
  return `“${key}” is a route parameter key. Renaming its type and uses would not change what the router supplies. Rename the local field instead, or review the route and its callers together.`;
}

interface RenameBlocker {
  readonly editBlocker?: SemanticTemplateReferencesResult['editBlocker'];
  readonly reason: SemanticTemplateRenameUnavailableReason;
  readonly summary: string;
  readonly coverage: SemanticRuntimeAnswerCoverage;
}

function typeScriptRelatedMemberFamilyRead(
  emission: AureliaAppWorldProjectEmission,
  targetSource: SemanticSourceReference,
  newName?: string,
): TypeSystemRelatedMemberFamilyRead {
  const exact = semanticExactSourceReference(targetSource);
  if (exact?.path == null || exact.start == null || exact.end == null) {
    return {
      state: TypeSystemRelatedMemberFamilyReadState.TargetUnavailable,
      reason: 'The selected member has no exact TypeScript declaration source.',
      family: null,
    };
  }
  const fileName = semanticSourceReferenceHostPath(emission.project.workspaceRootDir, exact);
  if (fileName == null) {
    return {
      state: TypeSystemRelatedMemberFamilyReadState.TargetUnavailable,
      reason: 'The selected member source cannot be resolved into this workspace host.',
      family: null,
    };
  }
  return emission.typeSystem.readProgramRelatedMemberFamilyByHostPath(fileName, exact.start, exact.end, newName);
}

function typeScriptRelatedMemberReferenceRows(
  project: ProjectBootFrame,
  family: TypeSystemRelatedMemberFamily,
  selectedMemberName: string,
  targetSource: SemanticSourceReference,
): readonly SemanticTemplateReferenceRow[] {
  return family.references
    .filter((site) => !sourceReferencesMatchExactSpan(
      sourceReferenceForProjectTypeScriptSpan(project, site.fileName, site.start, site.end, site.sourceFileRole),
      targetSource,
    ))
    .map((site) => ({
      referenceKind: site.isDeclaration
        ? SemanticTemplateReferenceKind.Declaration
        : SemanticTemplateReferenceKind.TypeScriptUsage,
      name: site.text.length > 0 ? site.text : selectedMemberName,
      definitionName: null,
      bindingKind: null,
      dependencyKinds: [],
      source: sourceReferenceForProjectTypeScriptSpan(project, site.fileName, site.start, site.end, site.sourceFileRole),
      targetSource,
    }));
}

function typeScriptRelatedMemberRenameEdits(
  project: ProjectBootFrame,
  family: TypeSystemRelatedMemberFamily,
  newName: string,
): readonly SemanticTemplateRenameEditRow[] {
  return uniqueTemplateRenameEditRows(family.rename.sites.map((site) => templateRenameEditRow(
    SemanticTemplateRenameEditKind.TypeScriptReference,
    sourceReferenceForProjectTypeScriptSpan(project, site.fileName, site.start, site.end, site.sourceFileRole),
    site.text,
    `${site.prefixText ?? ''}${newName}${site.suffixText ?? ''}`,
  )));
}

function typeScriptRenameBlocker(
  read: TypeSystemRelatedMemberFamilyRead,
  subject: string,
): RenameBlocker | null {
  if (read.state !== TypeSystemRelatedMemberFamilyReadState.Complete || read.family == null) {
    return {
      reason: SemanticTemplateRenameUnavailableReason.TypeScriptSymbolUnavailable,
      summary: `Rename is blocked because the TypeScript symbol family for ${subject} could not be proven. ${read.reason ?? ''}`.trim(),
      coverage: SemanticRuntimeAnswerCoverage.Open,
    };
  }
  switch (read.family.rename.state) {
    case TypeSystemRelatedMemberRenameState.Available:
      return null;
    case TypeSystemRelatedMemberRenameState.Incomplete:
      return {
        reason: SemanticTemplateRenameUnavailableReason.TypeScriptRenameNotAllowed,
        summary: read.family.rename.reason!,
        coverage: SemanticRuntimeAnswerCoverage.Open,
      };
    case TypeSystemRelatedMemberRenameState.DestinationConflict:
      return {
        reason: SemanticTemplateRenameUnavailableReason.NameConflict,
        summary: read.family.rename.reason ?? `The proposed name for ${subject} is already in use.`,
        coverage: SemanticRuntimeAnswerCoverage.Complete,
      };
    case TypeSystemRelatedMemberRenameState.TypeScriptDenied:
      return {
        reason: SemanticTemplateRenameUnavailableReason.TypeScriptRenameNotAllowed,
        summary: `TypeScript does not allow ${subject} to be renamed. ${read.family.rename.reason ?? ''}`.trim(),
        coverage: SemanticRuntimeAnswerCoverage.Complete,
      };
    case TypeSystemRelatedMemberRenameState.NonEditableSource:
      return {
        reason: SemanticTemplateRenameUnavailableReason.TypeScriptRelatedSourceNotEditable,
        summary: `Rename is blocked because the TypeScript symbol family for ${subject} includes non-editable source. ${read.family.rename.nonEditableFileNames.join(', ')}`.trim(),
        coverage: SemanticRuntimeAnswerCoverage.Complete,
      };
  }
}

function firstTypeScriptRenameBlocker(
  reads: readonly TypeSystemRelatedMemberFamilyRead[],
  subject: string,
): RenameBlocker | null {
  for (const read of reads) {
    const blocker = typeScriptRenameBlocker(read, subject);
    if (blocker != null) {
      return blocker;
    }
  }
  return null;
}

function templateRenameSurfaceForResourceKind(
  resourceKind: ResourceDefinitionKind | `${ResourceDefinitionKind}`,
): TemplateRenameSurface {
  switch (resourceKind) {
    case ResourceDefinitionKind.CustomElement:
      return TemplateRenameSurface.ResourceElement;
    case ResourceDefinitionKind.CustomAttribute:
    case ResourceDefinitionKind.TemplateController:
      return TemplateRenameSurface.ResourceAttribute;
    case ResourceDefinitionKind.ValueConverter:
    case ResourceDefinitionKind.BindingBehavior:
      return TemplateRenameSurface.ResourceExpression;
    default:
      return TemplateRenameSurface.UnsupportedResource;
  }
}

/** Restrict literal cursors to property names/uses. Text in a template
 * literal, ordinary strings and module specifiers are not rename anchors. */
function isPropertyKey(node: ts.Node): node is ts.StringLiteralLike {
  if (!ts.isStringLiteralLike(node) || !node.text) return false;
  const parent = node.parent;
  if (ts.isElementAccessExpression(parent)) return parent.argumentExpression === node;
  if (ts.isLiteralTypeNode(parent)) return ts.isIndexedAccessTypeNode(parent.parent) && parent.parent.indexType === parent;
  const name = ts.isComputedPropertyName(parent) ? parent : node;
  const member = name.parent;
  return (ts.isMethodDeclaration(member) || ts.isMethodSignature(member) || ts.isPropertyDeclaration(member)
    || ts.isPropertySignature(member) || ts.isPropertyAssignment(member) || ts.isAccessor(member))
    && member.name === name;
}

function memberTokenAtOffset(
  sourceFile: ts.SourceFile,
  offset: number,
): ts.Identifier | ts.StringLiteralLike | null {
  let best: ts.Identifier | ts.StringLiteralLike | null = null;
  visit(sourceFile, (node) => {
    if (!ts.isIdentifier(node) && !isPropertyKey(node)) return;
    const quote = ts.isIdentifier(node) ? 0 : 1;
    const start = node.getStart(sourceFile) + quote;
    const end = node.getEnd() - quote;
    if (offset < start || offset > end) {
      return;
    }
    if (best == null || (end - start) <= (best.getEnd() - best.getStart(sourceFile))) {
      best = node;
    }
  });
  return best;
}

function visit(
  node: ts.Node,
  callback: (node: ts.Node) => void,
): void {
  callback(node);
  ts.forEachChild(node, (child) => visit(child, callback));
}

function templateRenameEditRow(
  editKind: SemanticTemplateRenameEditKind,
  source: SemanticSourceReference | null,
  oldText: string | null,
  newText: string,
): SemanticTemplateRenameEditRow {
  return {
    editKind,
    source: semanticExactSourceReference(source),
    oldText,
    newText,
  };
}

function templateRenameNewText(
  row: SemanticTemplateReferenceRow,
  surface: TemplateRenameSurface,
  editKind: SemanticTemplateRenameEditKind,
  oldText: string,
  newName: string,
): string {
  if (
    editKind === SemanticTemplateRenameEditKind.TemplateLocalDeclaration
    && oldText !== row.name
    && oldText === bindableAttributeNameForProperty(row.name)
  ) {
    return bindableAttributeNameForProperty(newName);
  }
  return row.referenceKind === SemanticTemplateReferenceKind.BindableAttribute
    && isBindablePropertyRenameSurface(surface)
    ? bindableAttributeNameForProperty(newName)
    : newName;
}

function referenceRowNeedsTypeScriptRenamePropagationEdit(
  row: SemanticTemplateReferenceRow,
): boolean {
  return referenceRowSupportsRename(row)
    && !(
      row.referenceKind === SemanticTemplateReferenceKind.BindableAttribute
      && row.bindableAttributeSourceKind === SemanticTemplateBindableAttributeSourceKind.ExplicitAlias
    );
}

function templateRenameFromTypeScriptEditKindForReferenceRow(
  row: SemanticTemplateReferenceRow,
): SemanticTemplateRenameEditKind {
  if (row.bindableDeclarationKind === SemanticTemplateBindableDeclarationKind.PropertyName) {
    return SemanticTemplateRenameEditKind.BindablePropertyDeclaration;
  }
  return row.referenceKind === SemanticTemplateReferenceKind.BindableAttribute
    ? SemanticTemplateRenameEditKind.BindableAttribute
    : SemanticTemplateRenameEditKind.TemplateUsage;
}

function templateRenameFromTypeScriptNewText(
  row: SemanticTemplateReferenceRow,
  newName: string,
): string {
  return row.referenceKind === SemanticTemplateReferenceKind.BindableAttribute
    ? bindableAttributeNameForProperty(newName)
    : newName;
}

function templateRenameEditKindForReferenceRow(
  row: SemanticTemplateReferenceRow,
  surface: TemplateRenameSurface,
): SemanticTemplateRenameEditKind {
  if (row.referenceKind === SemanticTemplateReferenceKind.ResourceUsage) {
    switch (row.resourceUsageKind) {
      case SemanticTemplateResourceUsageKind.AttributeTarget:
        return SemanticTemplateRenameEditKind.ResourceAttributeTarget;
      case SemanticTemplateResourceUsageKind.AsElementValue:
        return SemanticTemplateRenameEditKind.ResourceAsElementValue;
      case SemanticTemplateResourceUsageKind.ExpressionName:
        return SemanticTemplateRenameEditKind.ResourceExpressionName;
      case SemanticTemplateResourceUsageKind.RefTarget:
        return SemanticTemplateRenameEditKind.ResourceRefTarget;
      case SemanticTemplateResourceUsageKind.ElementTag:
      case null:
      case undefined:
        return SemanticTemplateRenameEditKind.ResourceElementTag;
    }
  }
  if (
    row.referenceKind === SemanticTemplateReferenceKind.Declaration
    && (
      surface === TemplateRenameSurface.ResourceElement
      || surface === TemplateRenameSurface.ResourceAttribute
      || surface === TemplateRenameSurface.ResourceExpression
      || surface === TemplateRenameSurface.BindableAttributeAlias
    )
  ) {
    if (surface === TemplateRenameSurface.BindableAttributeAlias) {
      return SemanticTemplateRenameEditKind.BindableAttributeAliasDeclaration;
    }
    return row.resourceDeclarationKind === SemanticTemplateResourceDeclarationKind.AliasName
      ? SemanticTemplateRenameEditKind.ResourceAliasDeclaration
      : SemanticTemplateRenameEditKind.ResourceNameDeclaration;
  }
  if (row.referenceKind === SemanticTemplateReferenceKind.BindableAttribute) {
    return SemanticTemplateRenameEditKind.BindableAttribute;
  }
  if (row.bindableDeclarationKind === SemanticTemplateBindableDeclarationKind.PropertyName) {
    return SemanticTemplateRenameEditKind.BindablePropertyDeclaration;
  }
  if (!sourceReferenceLooksTypeScript(row.targetSource)) {
    return row.referenceKind === SemanticTemplateReferenceKind.Declaration
      ? SemanticTemplateRenameEditKind.TemplateLocalDeclaration
      : SemanticTemplateRenameEditKind.TemplateLocalUsage;
  }
  return SemanticTemplateRenameEditKind.TemplateUsage;
}

function uniqueTemplateRenameEditRows(
  rows: readonly SemanticTemplateRenameEditRow[],
): readonly SemanticTemplateRenameEditRow[] {
  const seen = new Set<string>();
  const unique: SemanticTemplateRenameEditRow[] = [];
  for (const row of rows) {
    const key = [
      row.source?.path ?? '',
      row.source?.start ?? '',
      row.source?.end ?? '',
      row.newText,
    ].join(':');
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    unique.push(row);
  }
  return unique;
}

function templateReferenceContextFromRows(input: {
  readonly resource?: ResourceReferenceTarget;
  readonly relatedMemberRead?: TypeSystemRelatedMemberFamilyRead;
  readonly origin?: SemanticTemplateReferencesResult['origin'];
  readonly referenceBlocker?: RenameBlocker | null;
  readonly selectedMemberName: string;
  readonly targetSource: SemanticSourceReference;
  readonly renameSurface: TemplateRenameSurface;
  readonly includeTypeScriptReferences: boolean;
  readonly hasDeclarationSource: boolean;
  readonly hasEditableDeclarationSource: boolean;
  readonly bindableConventionCallbackTargetSources?: readonly SemanticSourceReference[];
  readonly forceOpen?: boolean;
  readonly declarationRows: readonly SemanticTemplateReferenceRow[];
  readonly templateUsageRows: readonly SemanticTemplateReferenceRow[];
  readonly candidateRows: readonly SemanticTemplateReferenceRow[];
  readonly activeSources?: readonly SemanticSourceReference[];
}): TemplateReferenceContext {
  const rows = uniqueSortedTemplateReferenceRows([...input.declarationRows, ...input.templateUsageRows]);
  return {
    resource: input.resource,
    origin: input.origin,
    relatedMemberRead: input.relatedMemberRead,
    referenceBlocker: input.referenceBlocker,
    selectedMemberName: input.selectedMemberName,
    targetSource: input.targetSource,
    renameSurface: input.renameSurface,
    includeTypeScriptReferences: input.includeTypeScriptReferences,
    hasDeclarationSource: input.hasDeclarationSource,
    hasEditableDeclarationSource: input.hasEditableDeclarationSource,
    bindableConventionCallbackTargetSources: input.bindableConventionCallbackTargetSources ?? [],
    forceOpen: input.forceOpen ?? false,
    templateUsageRows: input.templateUsageRows,
    candidateRows: input.candidateRows,
    rows,
    activeSources: uniqueSourceReferences([
      ...rows
        .map((row) => semanticExactSourceReference(row.source))
        .filter((source): source is SemanticSourceReference => source != null),
      ...(input.activeSources ?? []),
    ]),
  };
}

function templateReferenceDeclarationRow(
  source: SemanticSourceReference | null,
  selectedMemberName: string,
  targetSource: SemanticSourceReference,
  sourceAddressHandle: NonNullable<SemanticTemplateReferenceRow['handles']>['sourceAddressHandle'],
  handles: boolean,
  resourceDeclarationKind: SemanticTemplateResourceDeclarationKind | null = null,
  bindableDeclarationKind: SemanticTemplateBindableDeclarationKind | null = null,
  targetSourceAddressHandle: NonNullable<SemanticTemplateReferenceRow['handles']>['targetSourceAddressHandle'] = sourceAddressHandle,
): SemanticTemplateReferenceRow {
  return {
    referenceKind: SemanticTemplateReferenceKind.Declaration,
    name: selectedMemberName,
    definitionName: null,
    bindingKind: null,
    dependencyKinds: [],
    resourceDeclarationKind,
    bindableDeclarationKind,
    source: semanticExactSourceReference(source),
    targetSource,
    ...(handles ? {
      handles: {
        accessUseProductHandles: [],
        accessOccurrenceHandle: null,
        accessResolutionHandle: null,
        observedDependencyProductHandles: [],
        expressionProductHandle: null,
        bindingProductHandle: null,
        sourceAddressHandle,
        targetSourceAddressHandle,
      },
    } : {}),
  };
}

function bindableAttributeReferenceRows(
  store: KernelStore,
  resources: readonly TemplateResourceEmission[],
  target: BindableAttributeReferenceTarget,
  handles: boolean,
): ReferenceRowsForTarget {
  const rows = new Map<string, SemanticTemplateReferenceRow>();
  const add = (row: SemanticTemplateReferenceRow | null) => {
    if (row == null) return;
    // A shared physical token can target one inherited property in two
    // compiler scopes, but only one of those scopes may derive its name.
    const key = templateReferenceRowKey(row);
    const previous = rows.get(key);
    if (previous == null) {
      rows.set(key, row);
    } else if (previous.bindableAttributeSourceKind !== row.bindableAttributeSourceKind) {
      rows.set(key, {
        ...previous, candidateReason: SemanticTemplateReferenceCandidateReason.TargetOpen,
        bindableAttributeSourceKind: null, bindableAttributeSource: null,
      });
    } else if (previous.bindableAttributeSource != null
      && !sourceReferencesMatchExactSpan(previous.bindableAttributeSource, row.bindableAttributeSource ?? null)) {
      rows.set(key, { ...previous, bindableAttributeSource: null });
    }
  };
  for (const resource of resources) {
    const syntaxByProduct = new Map(resource.compilation.attributeSyntax.syntaxes.map((syntax) => [syntax.productHandle, syntax]));
    const compilerReachableAttributes = resourceLocalCompilerReachableHtmlAttributeProductHandles(resource);
    for (const classification of resource.compilation.attributeClassification.classifications) {
      // The outer token of a custom attribute names the resource, even when
      // its primary property happens to use that spelling. Named options follow below.
      if (classification.classificationKind !== AttributeClassificationKind.Bindable) continue;
      const bindable = classification.bindable;
      const syntax = syntaxByProduct.get(classification.syntaxProductHandle) ?? null;
      if (
        syntax?.attribute.productHandle == null
        || !compilerReachableAttributes.has(syntax.attribute.productHandle)
        || bindable == null
        || !bindableReferenceMatchesTarget(store, bindable.reference, target)
      ) {
        continue;
      }
      const token = bindableAttributeTokenSource(store, syntax, bindable.reference.attribute);
      if (token != null) add(bindableAttributeReferenceRow(store, resource, bindable, target, token, handles));
    }
    for (const segment of resource.compilation.bindingCommandLowering.multiBindingSegments) {
      const bindable = segment.bindable;
      if (
        segment.attribute.productHandle == null
        || !compilerReachableAttributes.has(segment.attribute.productHandle)
        || bindable == null
        || !bindableReferenceMatchesTarget(store, bindable.reference, target)
      ) {
        continue;
      }
      const token = multiBindingSegmentTargetTokenSource(store, segment, bindable.reference.attribute);
      if (token != null) add(bindableAttributeReferenceRow(store, resource, bindable, target, token, handles));
    }
  }
  const sorted = [...rows.values()]
    .sort((left, right) =>
      (left.source?.path ?? '').localeCompare(right.source?.path ?? '')
      || (left.source?.start ?? -1) - (right.source?.start ?? -1)
    );
  return {
    templateUsageRows: sorted.filter(row => row.candidateReason == null),
    candidateRows: sorted.filter(row => row.candidateReason != null),
  };
}

function bindableReferenceMatchesTarget(
  store: KernelStore,
  bindable: BindableDefinitionReference,
  target: BindableAttributeReferenceTarget,
): boolean {
  if (target.surface === TemplateRenameSurface.BindableAttributeAlias) {
    const aliasSource = semanticExactSourceReference(describeAddress(store, bindable.attributeSourceAddressHandle));
    return bindable.attribute === target.aliasName
      && sourceReferencesMatchExactSpan(aliasSource, target.aliasTargetSource);
  }

  const propertySource = semanticExactSourceReference(describeAddress(
    store,
    bindable.propertyTarget?.addressHandle
      ?? bindable.nameSourceAddressHandle
      ?? bindable.sourceAddressHandle,
  ));
  return bindable.name === target.propertyName
    && bindablePropertyTargetMatches(
      bindable.propertyTarget?.identityHandle ?? null,
      propertySource,
      target.propertyTargetIdentityHandle,
      target.propertyTargetSource,
    );
}

function bindableAttributeReferenceRow(
  store: KernelStore,
  resource: TemplateResourceEmission,
  { definition, reference: bindable }: TemplateBindableReference,
  target: BindableAttributeReferenceTarget,
  token: { readonly source: SemanticSourceReference; readonly text: string; readonly sourceAddressHandle: AddressHandle | null },
  handles: boolean,
): SemanticTemplateReferenceRow | null {
  const targetSource = target.surface === TemplateRenameSurface.BindableAttributeAlias
    ? target.aliasTargetSource
    : target.propertyTargetSource;
  const targetSourceAddressHandle = target.surface === TemplateRenameSurface.BindableAttributeAlias
    ? bindable.attributeSourceAddressHandle
    : bindable.propertyTarget?.addressHandle
      ?? bindable.nameSourceAddressHandle
      ?? bindable.sourceAddressHandle;
  if (targetSource == null) {
    return null;
  }
  return {
    referenceKind: SemanticTemplateReferenceKind.BindableAttribute,
    name: token.text,
    definitionName: resource.compilation.definition.name,
    bindingKind: null,
    dependencyKinds: [],
    bindableAttributeSourceKind: bindable.isImplicitDefault ? SemanticTemplateBindableAttributeSourceKind.ImplicitDefault
      : definition.attributeOrigin === 'default' ? SemanticTemplateBindableAttributeSourceKind.DefaultDerived
      : definition.attributeOrigin === 'explicit' ? SemanticTemplateBindableAttributeSourceKind.ExplicitAlias : null,
    ...(definition.attributeOrigin === 'explicit'
      ? { bindableAttributeSource: semanticExactSourceReference(describeAddress(store, bindable.attributeSourceAddressHandle)) }
      : {}),
    ...(definition.attributeOrigin === 'open' ? { candidateReason: SemanticTemplateReferenceCandidateReason.TargetOpen } : {}),
    source: token.source,
    targetSource,
    ...(handles ? {
      handles: {
        accessUseProductHandles: [],
        accessOccurrenceHandle: null,
        accessResolutionHandle: null,
        observedDependencyProductHandles: [],
        expressionProductHandle: null,
        bindingProductHandle: null,
        sourceAddressHandle: token.sourceAddressHandle,
        targetSourceAddressHandle,
      },
    } : {}),
  };
}

function resourceReferenceRows(
  store: KernelStore,
  resources: readonly TemplateResourceEmission[],
  target: ResourceReferenceTarget,
  handles: boolean,
): readonly SemanticTemplateReferenceRow[] {
  return uniqueSortedTemplateReferenceRows(resources.flatMap((resource) => [
    ...customElementResourceReferenceRows(store, resource, target, handles),
    ...attributeResourceReferenceRows(store, resource, target, handles),
    ...expressionResourceReferenceRows(store, resource, target, handles),
    ...bindingCommandResourceReferenceRows(store, resource, target, handles),
    ...attributePatternResourceReferenceRows(store, resource, target, handles),
    ...refTargetResourceReferenceRows(store, resource, target, handles),
  ]));
}

function customElementResourceReferenceRows(
  store: KernelStore,
  resource: TemplateResourceEmission,
  target: ResourceReferenceTarget,
  handles: boolean,
): readonly SemanticTemplateReferenceRow[] {
  if (target.resourceKind !== ResourceDefinitionKind.CustomElement) {
    return [];
  }
  if (target.definitionProductHandle == null) {
    return [];
  }
  const elementsByProduct = new Map(resource.compilation.html.nodes.flatMap((node) =>
    node instanceof HtmlElement ? [[node.productHandle, node] as const] : []
  ));
  const ownersByElement = htmlElementAttributeOwnersByElementProduct(
    resource.compilation.html.nodes,
    resource.compilation.html.attributes,
  );
  return resource.compilation.compiledTemplate.instructions.flatMap((instruction): readonly SemanticTemplateReferenceRow[] => {
    if (
      !(instruction instanceof HydrateElementInstruction)
      || instruction.definitionProductHandle !== target.definitionProductHandle
    ) {
      return [];
    }
    const element = instruction.node.productHandle == null
      ? null
      : elementsByProduct.get(instruction.node.productHandle) ?? null;
    if (element == null) {
      return [];
    }
    const asElement = ownersByElement.get(element.productHandle)?.attributes.find((attribute) =>
      runtimeAttributeName(attribute.rawName, element.namespace) === String(TemplateSpecialAttributeName.AsElement)
      && attribute.rawValue.length > 0
    ) ?? null;
    if (asElement != null) {
      return [resourceUsageReferenceRow(
        resource,
        target,
        asElement.rawValue,
        describeAddress(store, asElement.valueAddressHandle),
        asElement.valueAddressHandle,
        handles,
        SemanticTemplateResourceUsageKind.AsElementValue,
      )];
    }
    return elementTagNameTokens(store, resource, element).map((token) =>
      resourceUsageReferenceRow(
        resource,
        target,
        token.text,
        token.source,
        token.sourceAddressHandle,
        handles,
        SemanticTemplateResourceUsageKind.ElementTag,
      )
    );
  });
}

function attributeResourceReferenceRows(
  store: KernelStore,
  resource: TemplateResourceEmission,
  target: ResourceReferenceTarget,
  handles: boolean,
): readonly SemanticTemplateReferenceRow[] {
  if (
    target.resourceKind !== ResourceDefinitionKind.CustomAttribute
    && target.resourceKind !== ResourceDefinitionKind.TemplateController
  ) {
    return [];
  }
  const syntaxByProduct = new Map(resource.compilation.attributeSyntax.syntaxes.map((syntax) => [syntax.productHandle, syntax]));
  const compilerReachableAttributes = resourceLocalCompilerReachableHtmlAttributeProductHandles(resource);
  const staticRows = resource.compilation.attributeClassification.classifications.flatMap((classification): readonly SemanticTemplateReferenceRow[] => {
    const syntax = syntaxByProduct.get(classification.syntaxProductHandle) ?? null;
    if (
      syntax?.attribute.productHandle == null
      || !compilerReachableAttributes.has(syntax.attribute.productHandle)
      || classification.resource == null
      || classification.resourceKind == null
      || !resourceKindsShareRegistrationIdentity(classification.resourceKind, target.resourceKind)
      || !visibleResourceMatchesTarget(store, classification.resource, target)
    ) {
      return [];
    }
    const token = attributeSyntaxTargetTokenSource(store, syntax);
    return token == null
      ? []
      : [resourceUsageReferenceRow(
          resource,
          target,
          token.text,
          token.source,
          token.sourceAddressHandle,
          handles,
          SemanticTemplateResourceUsageKind.AttributeTarget,
        )];
  });
  const dynamicRows = resourceLocalDynamicTemplateInstructions(resource).flatMap((instruction): readonly SemanticTemplateReferenceRow[] => {
    if (
      !(instruction instanceof HydrateAttributeInstruction)
      || instruction.definitionProductHandle == null
      || target.definitionProductHandle == null
      || instruction.definitionProductHandle !== target.definitionProductHandle
    ) {
      return [];
    }
    const syntax = capturedAttributeSyntaxForDynamicInstruction(resource, instruction);
    const token = syntax == null ? null : attributeSyntaxTargetTokenSource(store, syntax);
    return token == null
      ? []
      : [resourceUsageReferenceRow(
          resource,
          target,
          token.text,
          token.source,
          token.sourceAddressHandle,
          handles,
          SemanticTemplateResourceUsageKind.AttributeTarget,
        )];
  });
  return [...staticRows, ...dynamicRows];
}

function resourceUsageReferenceRow(
  resource: TemplateResourceEmission,
  target: ResourceReferenceTarget,
  name: string,
  source: SemanticSourceReference | null,
  sourceAddressHandle: NonNullable<SemanticTemplateReferenceRow['handles']>['sourceAddressHandle'],
  handles: boolean,
  resourceUsageKind: SemanticTemplateResourceUsageKind,
  bindingProductHandle: ProductHandle | null = null,
  expressionProductHandle: ProductHandle | null = null,
): SemanticTemplateReferenceRow {
  return {
    referenceKind: SemanticTemplateReferenceKind.ResourceUsage,
    name,
    definitionName: resource.compilation.definition.name,
    bindingKind: null,
    dependencyKinds: [],
    resourceUsageKind,
    source,
    targetSource: target.targetSource,
    ...(handles ? {
      handles: {
        accessUseProductHandles: [],
        accessOccurrenceHandle: null,
        accessResolutionHandle: null,
        observedDependencyProductHandles: [],
        expressionProductHandle,
        bindingProductHandle,
        sourceAddressHandle,
        targetSourceAddressHandle: target.sourceAddressHandle,
      },
    } : {}),
  };
}

function expressionResourceReferenceRows(
  store: KernelStore,
  resource: TemplateResourceEmission,
  target: ResourceReferenceTarget,
  handles: boolean,
): readonly SemanticTemplateReferenceRow[] {
  if (
    target.resourceKind !== ResourceDefinitionKind.ValueConverter
    && target.resourceKind !== ResourceDefinitionKind.BindingBehavior
  ) {
    return [];
  }
  return resourceLocalEffectiveTemplateExpressionParses(store, resource).flatMap((parse) => {
    const expression = runtimeAcceptedBindingExpressionAstForParse(parse);
    const source = describeAddress(store, parse.sourceAddressHandle);
    const sourcePath = source?.path;
    if (expression == null || sourcePath == null) {
      return [];
    }
    return expressionResourceOccurrences(expression).flatMap((occurrence) => {
      if (occurrence.resourceKind !== target.resourceKind) {
        return [];
      }
      const planEntries = isValueConverterOccurrence(occurrence)
        ? resource.runtimeAnalysis.expressionResourcePlan.readValueConverterEntries(
            parse.productHandle,
            occurrence.expression,
          )
        : isBindingBehaviorOccurrence(occurrence)
          ? resource.runtimeAnalysis.expressionResourcePlan.readBindingBehaviorEntries(
              parse.productHandle,
              occurrence.expression,
            )
          : [];
      if (!planEntries.some((entry) =>
        entry.resource != null && visibleResourceMatchesTarget(store, entry.resource, target)
      )) {
        return [];
      }
      return [resourceUsageReferenceRow(
        resource,
        target,
        occurrence.expression.name.name,
        sourceReferenceForParserSpan(sourcePath, occurrence.expression.name.span, 'name'),
        null,
        handles,
        SemanticTemplateResourceUsageKind.ExpressionName,
        null,
        parse.productHandle,
      )];
    });
  });
}

function bindingCommandResourceReferenceRows(
  store: KernelStore,
  resource: TemplateResourceEmission,
  target: ResourceReferenceTarget,
  handles: boolean,
): readonly SemanticTemplateReferenceRow[] {
  if (target.resourceKind !== ResourceDefinitionKind.BindingCommand) {
    return [];
  }
  const compilerReachableAttributes = resourceLocalCompilerReachableHtmlAttributeProductHandles(resource);
  const exactCommandsBySyntax = new Map<ProductHandle, BindingCommandExecutable[]>();
  for (const site of resourceLocalAuthoredTemplateValueSites(store, resource)) {
    const syntaxProductHandle = site.syntax?.productHandle ?? null;
    const commandProductHandle = site.bindingCommand?.productHandle ?? null;
    if (syntaxProductHandle == null || commandProductHandle == null) {
      continue;
    }
    const command = store.productDetails.read(
      TemplateProductDetails.BindingCommandExecutable,
      commandProductHandle,
    );
    if (command == null) {
      continue;
    }
    const commands = exactCommandsBySyntax.get(syntaxProductHandle) ?? [];
    if (!commands.some((candidate) => candidate.productHandle === command.productHandle)) {
      commands.push(command);
      exactCommandsBySyntax.set(syntaxProductHandle, commands);
    }
  }
  return resource.compilation.authoredAttributeSyntaxes.flatMap((syntax): readonly SemanticTemplateReferenceRow[] => {
    if (
      syntax.attribute.productHandle == null
      || !compilerReachableAttributes.has(syntax.attribute.productHandle)
      || syntax.command == null
    ) {
      return [];
    }
    const exactCommands = exactCommandsBySyntax.get(syntax.productHandle) ?? [];
    const matches = exactCommands.length === 0
      ? (() => {
          const command = findVisibleTemplateResource(
            resource.compilation.compilerWorld.resourceScope,
            ResourceDefinitionKind.BindingCommand,
            syntax.command,
          );
          return command != null && visibleResourceMatchesTarget(store, command, target);
        })()
      : exactCommands.some((command) => bindingCommandExecutableMatchesTarget(store, command, target));
    if (!matches) {
      return [];
    }
    const token = attributeSyntaxCommandTokenSource(store, syntax);
    if (token == null) {
      return [];
    }
    return [resourceUsageReferenceRow(
      resource,
      target,
      token.text,
      token.source,
      token.sourceAddressHandle,
      handles,
      SemanticTemplateResourceUsageKind.BindingCommandName,
    )];
  });
}

function bindingCommandExecutableMatchesTarget(
  store: KernelStore,
  command: BindingCommandExecutable,
  target: ResourceReferenceTarget,
): boolean {
  const definition = command.definitionProductHandle == null
    ? null
    : store.productDetails.read(ResourceProductDetails.Definition, command.definitionProductHandle);
  const definitionSourceAddressHandle = definition == null
    ? command.sourceAddressHandle
    : resourceDefinitionNameNavigationAddressHandle(definition);
  return resourceIdentityMatchesTarget(
    store,
    ResourceDefinitionKind.BindingCommand,
    [command.name, ...command.aliases],
    command.definitionProductHandle,
    definitionSourceAddressHandle,
    target,
  );
}

function attributePatternResourceReferenceRows(
  store: KernelStore,
  resource: TemplateResourceEmission,
  target: ResourceReferenceTarget,
  handles: boolean,
): readonly SemanticTemplateReferenceRow[] {
  if (target.resourceKind !== ResourceDefinitionKind.AttributePattern || target.definitionProductHandle == null) {
    return [];
  }
  const compilerReachableAttributes = resourceLocalCompilerReachableHtmlAttributeProductHandles(resource);
  return resource.compilation.authoredAttributeSyntaxes.flatMap((syntax): readonly SemanticTemplateReferenceRow[] => {
    if (
      syntax.attribute.productHandle == null
      || !compilerReachableAttributes.has(syntax.attribute.productHandle)
    ) {
      return [];
    }
    const compiledPattern = syntax.compiledPatternProductHandle == null
      ? null
      : store.productDetails.read(
          TemplateProductDetails.CompiledAttributePattern,
          syntax.compiledPatternProductHandle,
        );
    const executable = compiledPattern?.executableProductHandle == null
      ? null
      : store.productDetails.read(
          TemplateProductDetails.AttributePatternExecutable,
          compiledPattern.executableProductHandle,
        );
    if (executable?.definitionProductHandle !== target.definitionProductHandle) {
      return [];
    }
    return syntax.patternLiterals.map((literal) => resourceUsageReferenceRow(
      resource,
      target,
      literal.value,
      describeAddress(store, literal.sourceAddressHandle),
      literal.sourceAddressHandle,
      handles,
      SemanticTemplateResourceUsageKind.AttributePatternLiteral,
    ));
  });
}

function refTargetResourceReferenceRows(
  store: KernelStore,
  resource: TemplateResourceEmission,
  target: ResourceReferenceTarget,
  handles: boolean,
): readonly SemanticTemplateReferenceRow[] {
  return resourceLocalBindingSourceOperations(store, resource).flatMap((operation) => {
    const controller = namedRefTargetController(resource.runtimeAnalysis.runtimeRendering, operation);
    if (
      controller?.definitionProductHandle == null
      || target.definitionProductHandle == null
      || controller.definitionProductHandle !== target.definitionProductHandle
    ) {
      return [];
    }
    return [resourceUsageReferenceRow(
      resource,
      target,
      operation.targetName,
      describeAddress(store, operation.sourceAddressHandle),
      operation.sourceAddressHandle,
      handles,
      SemanticTemplateResourceUsageKind.RefTarget,
      operation.binding.productHandle,
    )];
  });
}

function visibleResourceMatchesTarget(
  store: KernelStore,
  resource: TemplateResourceEmission['compilation']['compilerWorld']['resourceScope']['resources'][number],
  target: ResourceReferenceTarget,
): boolean {
  const definition = readVisibleTemplateResourceDefinition(store, resource);
  const definitionSourceAddressHandle = definition == null
    ? null
    : resourceDefinitionNameNavigationAddressHandle(definition);
  return resourceIdentityMatchesTarget(
    store,
    resource.resourceKind,
    [resource.name, ...resource.aliases],
    resource.definitionProductHandle,
    definitionSourceAddressHandle,
    target,
  );
}

function resourceIdentityMatchesTarget(
  store: KernelStore,
  resourceKind: ResourceDefinitionKind,
  names: readonly string[],
  definitionProductHandle: ProductHandle | null,
  definitionSourceAddressHandle: AddressHandle | null,
  target: ResourceReferenceTarget,
): boolean {
  if (!resourceKindsShareRegistrationIdentity(resourceKind, target.resourceKind)) {
    return false;
  }
  if (definitionProductHandle != null && target.definitionProductHandle != null) {
    return definitionProductHandle === target.definitionProductHandle;
  }
  const definitionSource = semanticExactSourceReference(describeAddress(store, definitionSourceAddressHandle));
  return sourceReferencesMatchExactSpan(definitionSource, target.targetSource)
    && names.some((name) => name === target.selectedName);
}

function elementTagNameTokens(
  store: KernelStore,
  resource: TemplateResourceEmission,
  element: HtmlElement,
): readonly {
  readonly source: SemanticSourceReference;
  readonly text: string;
  readonly sourceAddressHandle: AddressHandle | null;
}[] {
  return [
    elementTagNameToken(store, resource, element, false),
    elementTagNameToken(store, resource, element, true),
  ].filter((token): token is NonNullable<typeof token> => token != null);
}

function elementTagNameToken(
  store: KernelStore,
  resource: TemplateResourceEmission,
  element: HtmlElement,
  closing: boolean,
): {
  readonly source: SemanticSourceReference;
  readonly text: string;
  readonly sourceAddressHandle: AddressHandle | null;
} | null {
  const sourceAddressHandle = closing
    ? element.closingTagNameAddressHandle
    : element.tagNameAddressHandle;
  const source = semanticExactSourceReference(describeAddress(store, sourceAddressHandle));
  const templateSource = semanticExactSourceReference(describeAddress(store, resource.compilation.unit.templateSource.sourceAddressHandle));
  const markup = resource.compilation.unit.templateSource.markup;
  if (
    source?.path == null
    || source.start == null
    || source.end == null
    || templateSource?.path == null
    || templateSource.start == null
    || templateSource.path !== source.path
    || markup == null
  ) {
    return null;
  }
  const text = exactTemplateSourceTextForSourceSpan(
    markup,
    resource.compilation.unit.templateSource.sourceMap,
    templateSource.start,
    source.start,
    source.end,
  );
  if (text == null || text.length === 0) {
    return null;
  }
  return {
    source,
    text,
    sourceAddressHandle,
  };
}

function bindableAttributeTokenSource(
  store: KernelStore,
  syntax: TemplateResourceEmission['compilation']['attributeSyntax']['syntaxes'][number],
  attributeName: string,
): { readonly source: SemanticSourceReference; readonly text: string; readonly sourceAddressHandle: NonNullable<SemanticTemplateReferenceRow['handles']>['sourceAddressHandle'] } | null {
  if (syntax.target !== attributeName) {
    return null;
  }
  return attributeSyntaxTargetTokenSource(store, syntax);
}

function multiBindingSegmentTargetTokenSource(
  store: KernelStore,
  segment: TemplateResourceEmission['compilation']['bindingCommandLowering']['multiBindingSegments'][number],
  attributeName: string,
): { readonly source: SemanticSourceReference; readonly text: string; readonly sourceAddressHandle: AddressHandle | null } | null {
  const source = semanticExactSourceReference(describeAddress(store, segment.targetSourceAddressHandle));
  if (source == null) {
    return null;
  }
  const targetStart = segment.rawName.indexOf(attributeName);
  const text = targetStart < 0
    ? attributeName
    : segment.rawName.slice(targetStart, targetStart + attributeName.length);
  return {
    source,
    text,
    sourceAddressHandle: segment.targetSourceAddressHandle,
  };
}

function attributeSyntaxTargetTokenSource(
  store: KernelStore,
  syntax: TemplateResourceEmission['compilation']['attributeSyntax']['syntaxes'][number],
): { readonly source: SemanticSourceReference; readonly text: string; readonly sourceAddressHandle: NonNullable<SemanticTemplateReferenceRow['handles']>['sourceAddressHandle'] } | null {
  const sourceAddressHandle = syntax.targetSourceAddressHandle;
  const source = semanticExactSourceReference(describeAddress(store, sourceAddressHandle));
  if (source == null) {
    return null;
  }
  const text = attributeSyntaxAuthoredTokenText(store, syntax, sourceAddressHandle);
  if (text == null) {
    return null;
  }
  return {
    source,
    text,
    sourceAddressHandle,
  };
}

function attributeSyntaxCommandTokenSource(
  store: KernelStore,
  syntax: TemplateResourceEmission['compilation']['attributeSyntax']['syntaxes'][number],
): { readonly source: SemanticSourceReference; readonly text: string; readonly sourceAddressHandle: AddressHandle } | null {
  const sourceAddressHandle = syntax.commandSourceAddressHandle;
  const source = semanticExactSourceReference(describeAddress(store, sourceAddressHandle));
  if (sourceAddressHandle == null || source == null || syntax.command == null) {
    return null;
  }
  const text = attributeSyntaxAuthoredTokenText(store, syntax, sourceAddressHandle);
  if (text == null) {
    return null;
  }
  return {
    source,
    text,
    sourceAddressHandle,
  };
}

function attributeSyntaxAuthoredTokenText(
  store: KernelStore,
  syntax: TemplateResourceEmission['compilation']['attributeSyntax']['syntaxes'][number],
  tokenSourceAddressHandle: AddressHandle | null,
): string | null {
  const nameSource = semanticExactSourceReference(describeAddress(store, syntax.nameSourceAddressHandle));
  const tokenSource = semanticExactSourceReference(describeAddress(store, tokenSourceAddressHandle));
  if (
    nameSource?.path == null
    || tokenSource?.path == null
    || nameSource.path !== tokenSource.path
    || nameSource.start == null
    || nameSource.end == null
    || nameSource.end - nameSource.start !== syntax.rawName.length
    || tokenSource?.start == null
    || tokenSource.end == null
    || tokenSource.start < nameSource.start
    || tokenSource.end > nameSource.end
  ) {
    return null;
  }
  const start = tokenSource.start - nameSource.start;
  const end = tokenSource.end - nameSource.start;
  return syntax.rawName.slice(start, end) || null;
}

function matchingRuntimeBindingExpressionAccessTarget(
  store: KernelStore,
  resolution: RuntimeBindingExpressionAccessResolution,
  targetSources: readonly SemanticSourceReference[],
  targetIdentityHandle: IdentityHandle | null,
  targetSourceAddressHandle: AddressHandle | null,
): RuntimeExpressionAccessTargetLink | null {
  for (const target of resolution.targetLinks) {
    if (
      targetSourceAddressHandle != null
      && target.declarationSourceAddressHandle === targetSourceAddressHandle
    ) {
      return target;
    }
    if (
      targetIdentityHandle != null
      && target.targetIdentityHandle === targetIdentityHandle
    ) {
      return target;
    }
    const declarationSource = semanticExactSourceReference(describeAddress(
      store,
      target.declarationSourceAddressHandle,
    ));
    if (
      declarationSource != null
      && targetSources.some((source) => sourceReferencesMatchExactSpan(declarationSource, source))
    ) {
      return target;
    }
  }
  return null;
}

function templateReferenceRowForRuntimeExpressionAccess(
  store: KernelStore,
  site: TemplateRuntimeExpressionAccessSite,
  selectedMemberName: string,
  targetSource: SemanticSourceReference,
  matchedTarget: RuntimeExpressionAccessTargetLink | null,
  handles: boolean,
  candidateReason: SemanticTemplateReferenceCandidateReason | null = null,
): SemanticTemplateReferenceRow {
  const resolution = site.resolution;
  const dependencyKinds = [...new Set(
    site.observedDependencies.map((dependency) => dependency.occurrence.dependencyKind),
  )].sort();
  return {
    referenceKind: SemanticTemplateReferenceKind.TemplateUsage,
    name: selectedMemberName,
    definitionName: site.definitionName,
    bindingKind: site.bindingKind,
    dependencyKinds,
    candidateReason,
    source: runtimeBindingExpressionAccessNameSource(store, site),
    targetSource,
    ...(handles ? {
      handles: {
        accessUseProductHandles: site.accessUses.map((accessUse) => accessUse.productHandle),
        accessOccurrenceHandle: resolution.occurrence.detailHandle,
        accessResolutionHandle: resolution.detailHandle,
        observedDependencyProductHandles: site.observedDependencies.map(
          (dependency) => dependency.productHandle,
        ),
        expressionProductHandle: resolution.expressionProductHandle,
        bindingProductHandle: resolution.bindingProductHandle,
        sourceAddressHandle: runtimeBindingExpressionReferenceHandle(site),
        targetSourceAddressHandle: matchedTarget?.declarationSourceAddressHandle ?? null,
      },
    } : {}),
  };
}

/**
 * In rows[index], the keyed operation borrows the key expression's span. Only the
 * independently resolved scope read owns the identifier. Pair by syntax and rendered
 * context, never by spelling or by an equal offset in another use of a shared view.
 */
function computedKeyLookups(
  store: KernelStore,
  resolutions: readonly RuntimeBindingExpressionAccessResolution[],
): ReadonlySet<RuntimeBindingExpressionAccessResolution> {
  const computed = new Set<RuntimeBindingExpressionAccessResolution>();
  const indexed = new Map<ExpressionAstNode, RuntimeBindingExpressionAccessResolution[]>();
  for (const lookup of resolutions) {
    const node = lookup.occurrence.expression;
    if (node.$kind !== 'AccessKeyed' || node.key.$kind !== 'AccessScope') continue;
    if (lookup.targetResolution === RuntimeExpressionAccessTargetResolution.Finite) {
      // The selected property may even have the same spelling as the variable. Keep its
      // reference at the whole lookup so rename cannot replace the variable as a property.
      computed.add(lookup);
    } else if (lookup.targetResolution === RuntimeExpressionAccessTargetResolution.IndexSignature) {
      // A string-capable index can still reach the key member itself, e.g. $this[key].
      const owner = lookup.targetLinks.length === 1 ? lookup.targetLinks[0]!.authorityProductHandle : null;
      const shape = owner == null ? null : store.productDetails.read(TypeSystemProductDetails.TypeShape, owner);
      if (shape?.indexedAccessKeyKind !== CheckerIndexedAccessKeyKind.Number) continue;
      const lookups = indexed.get(node.key) ?? [];
      lookups.push(lookup);
      indexed.set(node.key, lookups);
    }
  }
  if (indexed.size === 0) return computed;
  for (const key of resolutions) {
    const lookups = indexed.get(key.occurrence.expression);
    if (lookups == null || !isProvenNumericScopeKey(store, key)) continue;
    const name = describeAddress(store, key.nameSourceAddressHandle);
    for (const lookup of lookups) {
      if (key.expressionProductHandle === lookup.expressionProductHandle
        && key.bindingProductHandle === lookup.bindingProductHandle
        && key.contextKind === lookup.contextKind
        && key.scopeProductHandle === lookup.scopeProductHandle
        && sourceReferencesMatchExactSpan(name, describeAddress(store, lookup.nameSourceAddressHandle))) {
        computed.add(lookup);
      }
    }
  }
  return computed;
}

function isProvenNumericScopeKey(store: KernelStore, key: RuntimeBindingExpressionAccessResolution): boolean {
  const node = key.occurrence.expression;
  if (node.$kind !== 'AccessScope' || key.lexicalLocal || key.scopeProductHandle == null
    || key.targetResolution !== RuntimeExpressionAccessTargetResolution.Exact || key.targetLinks.length !== 1) return false;
  const target = key.targetLinks[0]!;
  if (semanticExactSourceReference(describeAddress(store, target.declarationSourceAddressHandle)) == null) return false;
  const scope = store.readProductDetail(ConfigurationProductDetails.BindingScope, key.scopeProductHandle);
  const slot = scope?.locate(node.name.name, node.ancestor).slot;
  if (slot == null || slot.sourceAddressHandle !== target.declarationSourceAddressHandle) return false;
  const slotType = slot.targetType?.productHandle == null ? null
    : store.readProductDetail(TypeSystemProductDetails.TypeShape, slot.targetType.productHandle);
  const keyType = slotType?.carrier?.type ?? bindingContextSlotTargetTypeSourceMember(store, slot)?.carrier?.valueType;
  return keyType != null && exclusivelyNumericKey(keyType);
}

function runtimeBindingExpressionReferenceHandle(site: TemplateRuntimeExpressionAccessSite): AddressHandle | null {
  const { resolution } = site;
  return site.computedKey ? resolution.sourceAddressHandle
    : resolution.nameSourceAddressHandle ?? resolution.sourceAddressHandle;
}

function runtimeBindingExpressionAccessNameSource(
  store: KernelStore,
  site: TemplateRuntimeExpressionAccessSite,
): SemanticSourceReference | null {
  return semanticExactSourceReference(describeAddress(store, runtimeBindingExpressionReferenceHandle(site)));
}

function runtimeBindingExpressionAccessIsUnprovenSameNameCandidate(
  store: KernelStore,
  site: TemplateRuntimeExpressionAccessSite,
  selectedMemberName: string,
  authoredTextForSource: (source: SemanticSourceReference | null) => string | null,
): boolean {
  if (site.computedKey || runtimeBindingExpressionAccessCandidateReason(site.resolution) == null) {
    return false;
  }
  return authoredTextForSource(
    runtimeBindingExpressionAccessNameSource(store, site),
  ) === selectedMemberName;
}

function runtimeBindingExpressionAccessCandidateReason(
  resolution: RuntimeBindingExpressionAccessResolution,
): SemanticTemplateReferenceCandidateReason | null {
  switch (resolution.targetResolution) {
    case RuntimeExpressionAccessTargetResolution.Open:
      return SemanticTemplateReferenceCandidateReason.TargetOpen;
    case RuntimeExpressionAccessTargetResolution.IndexSignature:
      return SemanticTemplateReferenceCandidateReason.IndexSignatureTarget;
    case RuntimeExpressionAccessTargetResolution.Exact:
    case RuntimeExpressionAccessTargetResolution.Finite:
    case RuntimeExpressionAccessTargetResolution.Missing:
      return null;
  }
}

function unprovenRuntimeBindingExpressionAccessContainsCursor(
  store: KernelStore,
  site: TemplateRuntimeExpressionAccessSite,
  selectedMemberName: string,
  cursor: NonNullable<SemanticAppQuery['cursor']>,
  authoredTextForSource: (source: SemanticSourceReference | null) => string | null,
): boolean {
  const source = runtimeBindingExpressionAccessNameSource(store, site);
  return runtimeBindingExpressionAccessIsUnprovenSameNameCandidate(
    store,
    site,
    selectedMemberName,
    authoredTextForSource,
  ) && semanticSourceReferenceContainsFileOffset(source, cursor.filePath, cursor.offset);
}

function templateReferenceRowKey(row: SemanticTemplateReferenceRow): string {
  return JSON.stringify([
    row.referenceKind, row.source?.path, row.source?.start, row.source?.end,
    row.targetSource?.path, row.targetSource?.start, row.targetSource?.end,
  ]);
}

function uniqueTemplateReferenceRows(
  rows: readonly SemanticTemplateReferenceRow[],
): readonly SemanticTemplateReferenceRow[] {
  const seen = new Set<string>();
  const unique: SemanticTemplateReferenceRow[] = [];
  for (const row of rows) {
    const key = templateReferenceRowKey(row);
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    unique.push(row);
  }
  return unique;
}

function uniqueSortedTemplateReferenceRows(
  rows: readonly SemanticTemplateReferenceRow[],
): readonly SemanticTemplateReferenceRow[] {
  return [...uniqueTemplateReferenceRows(rows)].sort(compareTemplateReferenceRows);
}

function compareTemplateReferenceRows(
  left: SemanticTemplateReferenceRow,
  right: SemanticTemplateReferenceRow,
): number {
  return (left.source?.path ?? '').localeCompare(right.source?.path ?? '')
    || (left.source?.start ?? -1) - (right.source?.start ?? -1)
    || left.referenceKind.localeCompare(right.referenceKind);
}

function sourceReferencesMatchExactSpan(
  left: SemanticSourceReference | null,
  right: SemanticSourceReference | null,
): boolean {
  const leftExact = semanticExactSourceReference(left);
  const rightExact = semanticExactSourceReference(right);
  return leftExact?.path != null
    && rightExact?.path != null
    && semanticSourceReferenceMatchesFilePath(leftExact, rightExact.path)
    && semanticSourceReferenceMatchesFilePath(rightExact, leftExact.path)
    && leftExact.start === rightExact.start
    && leftExact.end === rightExact.end;
}

function sourceReferenceLooksTypeScript(
  source: SemanticSourceReference | null,
): boolean {
  const path = source?.path?.toLowerCase() ?? '';
  return path.endsWith('.ts')
    || path.endsWith('.tsx')
    || path.endsWith('.js')
    || path.endsWith('.jsx')
    || path.endsWith('.mts')
    || path.endsWith('.cts')
    || path.endsWith('.mjs')
    || path.endsWith('.cjs');
}

function uniqueTemplateInlayHintRows(
  rows: readonly SemanticTemplateInlayHintRow[],
): readonly SemanticTemplateInlayHintRow[] {
  const seen = new Set<string>();
  const unique: SemanticTemplateInlayHintRow[] = [];
  for (const row of rows) {
    const key = [
      row.source?.path ?? '',
      row.source?.start ?? '',
      row.source?.end ?? '',
      row.hintKind,
      row.targetProperty,
      row.authoredMode,
      row.effectiveMode,
    ].join(':');
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    unique.push(row);
  }
  return unique;
}

function templateInlayHintRows(
  store: KernelStore,
  resource: TemplateResourceEmission,
  handles: boolean,
): readonly SemanticTemplateInlayHintRow[] {
  const attributesByProduct = new Map(resource.compilation.html.attributes.map((attribute) => [attribute.productHandle, attribute]));
  const nestedSyntaxByProduct = new Map(resource.compilation.bindingCommandLowering.attributeSyntaxes
    .map((syntax) => [syntax.productHandle, syntax]));
  const segmentByBindingSource = new Map<AddressHandle, typeof resource.compilation.bindingCommandLowering.multiBindingSegments[number]>();
  for (const segment of resource.compilation.bindingCommandLowering.multiBindingSegments) {
    const syntax = nestedSyntaxByProduct.get(segment.syntaxProductHandle) ?? null;
    for (const sourceAddressHandle of [segment.sourceAddressHandle, syntax?.sourceAddressHandle ?? null]) {
      if (sourceAddressHandle != null) {
        segmentByBindingSource.set(sourceAddressHandle, segment);
      }
    }
  }
  return resourceLocalRuntimeBindings(store, resource)
    .flatMap((binding): readonly SemanticTemplateInlayHintRow[] => {
      if (!(binding instanceof PropertyBinding)) {
        return [];
      }
      const authoredMode = authoredTemplateBindingMode(binding);
      const effectiveMode = resource.runtimeAnalysis.expressionResourcePlan.effectivePropertyBindingMode(binding);
      if (authoredMode === effectiveMode || effectiveMode === TemplateBindingMode.Default) {
        return [];
      }
      const effectiveModeLabel = templateBindingModeLabel(effectiveMode);
      if (effectiveModeLabel == null) {
        return [];
      }
      const attribute = binding.attribute?.productHandle == null
        ? null
        : attributesByProduct.get(binding.attribute.productHandle) ?? null;
      const segment = binding.sourceAddressHandle == null
        ? null
        : segmentByBindingSource.get(binding.sourceAddressHandle) ?? null;
      const nestedSyntax = segment == null
        ? null
        : nestedSyntaxByProduct.get(segment.syntaxProductHandle) ?? null;
      const sourceAddressHandle = nestedSyntax?.nameSourceAddressHandle ?? attribute?.nameAddressHandle ?? null;
      const source = describeAddress(store, sourceAddressHandle);
      if (source?.start == null || source.end == null) {
        return [];
      }
      const attributeSourceAddressHandle = nestedSyntax?.sourceAddressHandle
        ?? attribute?.sourceAddressHandle
        ?? binding.attribute?.addressHandle
        ?? null;
      return [{
        hintKind: SemanticTemplateInlayHintKind.BindingModeResolution,
        definitionName: resource.compilation.definition.name,
        bindingKind: binding.bindingKind,
        targetProperty: binding.target,
        authoredMode,
        effectiveMode,
        effectiveModeLabel,
        source,
        attributeSource: describeAddress(store, attributeSourceAddressHandle),
        bindingSource: describeAddress(store, binding.sourceAddressHandle),
        ...(handles ? {
          handles: {
            bindingProductHandle: binding.productHandle,
            instructionProductHandle: binding.instructionProductHandle,
            attributeProductHandle: attribute?.productHandle ?? binding.attribute?.productHandle ?? null,
            sourceAddressHandle,
            attributeSourceAddressHandle,
            bindingSourceAddressHandle: binding.sourceAddressHandle,
          },
        } : {}),
      }];
    });
}

function authoredTemplateBindingMode(binding: PropertyBinding): TemplateBindingMode {
  switch (binding.command?.name) {
    case BuiltInBindingCommandName.Bind:
      return TemplateBindingMode.Default;
    case BuiltInBindingCommandName.OneTime:
      return TemplateBindingMode.OneTime;
    case BuiltInBindingCommandName.ToView:
      return TemplateBindingMode.ToView;
    case BuiltInBindingCommandName.FromView:
      return TemplateBindingMode.FromView;
    case BuiltInBindingCommandName.TwoWay:
      return TemplateBindingMode.TwoWay;
    default:
      return binding.bindingMode;
  }
}

function templateBindingModeLabel(mode: TemplateBindingMode): string | null {
  switch (mode) {
    case TemplateBindingMode.OneTime:
      return 'oneTime';
    case TemplateBindingMode.ToView:
      return 'toView';
    case TemplateBindingMode.FromView:
      return 'fromView';
    case TemplateBindingMode.TwoWay:
      return 'twoWay';
    default:
      return null;
  }
}

function templateCompilationRows(
  store: KernelStore,
  resources: readonly TemplateResourceEmission[],
  compilationLane: TemplateCompilationLane,
  handles: boolean,
): readonly SemanticTemplateCompilationRow[] {
  return resources.map((resource): SemanticTemplateCompilationRow => {
    return {
      compilationLane,
      analysisDepth: resource.runtimeAnalysis.analysisDepth,
      definitionName: resource.compilation.definition.name,
      compilerWorld: compilerWorldLabel(store, resource.compilation.compilerWorld),
      templateSourceKind: resource.compilation.unit.templateSource.sourceKind,
      htmlNodes: resource.compilation.html.nodes.length,
      htmlAttributes: resource.compilation.html.attributes.length,
      recoveries: resource.compilation.html.recoveries.length,
      attributeSyntaxes: resource.compilation.authoredAttributeSyntaxes.length,
      classifications: resource.compilation.attributeClassification.classifications.length,
      valueSites: resource.compilation.valueSites.sites.length + resource.compilation.bindingCommandLowering.valueSites.length,
      expressionParses: resource.compilation.valueSites.parses.length
        + resource.compilation.bindingCommandLowering.expressionParses.length,
      bindingCommandLowerings: resource.compilation.bindingCommandLowering.lowerings.length
        + resource.compilation.bindingCommandLowering.multiBindingLowerings.length,
      instructions: resource.compilation.compiledTemplate.instructions.length,
      compiledTemplates: resource.compilation.compiledTemplate.compiledTemplates.length,
      generatedCompiledTemplates: resource.compilation.compiledTemplate.compiledTemplates.length - 1,
      rootRenderTargets: resource.compilation.compiledTemplate.compiledTemplate.targets.length,
      allRenderTargets: resource.compilation.compiledTemplate.readAllRenderTargets().length,
      compiledTemplateState: resource.compilation.compiledTemplate.compiledTemplate.state,
      compiledTemplateHasSlots: resource.compilation.compiledTemplate.compiledTemplate.hasSlots,
      compiledTemplateNeedsCompile: resource.compilation.compiledTemplate.compiledTemplate.needsCompile,
      contentProjectionDefinitions: resource.compilation.compiledTemplate.instructions.reduce(
        (count, instruction) => count + (
          instruction instanceof HydrateElementInstruction
            ? instruction.projections.length
            : 0
        ),
        0,
      ),
      runtimeControllers: resource.runtimeAnalysis.readRuntimeControllers().length,
      runtimeChildContainers: resource.runtimeAnalysis.readRuntimeChildContainers().length,
      runtimeChildContextResolverSlots: resource.runtimeAnalysis.readRuntimeChildContextResolverSlots().length,
      ...templateBindingCounts(new ResourceLocalBindings(store, resource)),
      bindingScopes: resource.runtimeAnalysis.scopes.readScopes().length,
      openSeams: resource.compilation.compiledTemplate.openSeams.length
        + resource.runtimeAnalysis.readOpenSeams().length,
      source: describeAddress(
        store,
        resource.compilation.definition.template?.addressHandle ?? resource.compilation.definition.sourceAddressHandle,
      ),
      ...(handles ? {
        handles: {
          definitionProductHandle: resource.compilation.definition.productHandle,
          compilerWorldProductHandle: resource.compilation.compilerWorld.world.productHandle,
          rootCompiledTemplateProductHandle: resource.compilation.compiledTemplate.compiledTemplate.productHandle,
          compiledTemplateProductHandles: resource.compilation.compiledTemplate.compiledTemplates.map((template) =>
            template.productHandle
          ),
          sourceAddressHandle: resource.compilation.definition.template?.addressHandle
            ?? resource.compilation.definition.sourceAddressHandle,
        },
      } : {}),
    };
  });
}
