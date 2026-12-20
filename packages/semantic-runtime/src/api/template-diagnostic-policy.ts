import type { ExpressionAstNode } from '../expression/ast.js';
import {
  TemplateCompletionSiteKind,
  type TemplateCompletionCursorContext,
} from '../inquiry/template-completion.js';
import type { ProductHandle } from '../kernel/handles.js';
import type { KernelStore } from '../kernel/store.js';
import {
  type RuntimeBindingDataFlow,
  RuntimeBindingDataFlowSourceAssignmentKind,
  RuntimeBindingDataFlowSourceAssignmentReasonKind,
  RuntimeBindingDataFlowTypeMismatchKind,
  RuntimeBindingValueChannelKind,
} from '../observation/runtime-binding-observation.js';
import {
  bindingDataFlowDirectionIncludesSourceToTarget,
  bindingDataFlowDirectionIncludesTargetToSource,
} from '../observation/binding-data-flow-direction.js';
import { runtimeAssignmentTargetAstForExpression } from '../expression/runtime-assignment.js';
import {
  bindingExpressionAstForProduct,
  bindingExpressionAstForProductChain,
} from '../template/expression-parse-product.js';
import {
  type RuntimeBindingScopeIssue,
  RuntimeBindingScopeIssueCertainty,
  RuntimeBindingScopeIssueKind,
} from '../template/runtime-binding-scope-issue.js';
import {
  type RuntimeBindingIssue,
  RuntimeBindingIssueKind,
} from '../template/runtime-binding-issue.js';
import {
  type RuntimeBindingBehaviorIssue,
  RuntimeBindingBehaviorIssueKind,
} from '../template/runtime-binding-behavior.js';
import {
  type RuntimeValueConverterIssue,
  RuntimeValueConverterIssueKind,
} from '../template/runtime-value-converter.js';
import type { RuntimeBindingTargetAccess } from '../template/runtime-binding.js';
import { HtmlRecoveryKind } from '../template/html-ir.js';
import {
  type RuntimeControllerIssue,
  RuntimeControllerIssueKind,
} from '../template/runtime-controller-issue.js';
import {
  type RuntimeRendererIssue,
  RuntimeRendererIssueKind,
} from '../template/runtime-renderer-issue.js';
import { TypeSystemProductDetails } from '../type-system/product-details.js';
import { checkerTypeShapeHasUnresolvedBase, checkerTypeShapeIsDefinitelyNullish } from '../type-system/checker-related-types.js';
import {
  CheckerTypeMemberKind,
  CheckerTypeShapeKind,
  type CheckerTypeReference,
} from '../type-system/type-shape.js';
import {
  RuntimeAstFrameworkErrorCode,
  RuntimeHtmlAstFrameworkErrorCode,

} from '../type-system/framework-error-code.js';
import {
  RuntimeHtmlObservationFrameworkErrorCode,
  RuntimeObservationFrameworkErrorCode,
} from '../observation/framework-error-code.js';
import type { RouterIssueModel } from '../router/model.js';
import {
  routerIssueDiagnosticAuthority,
  routerIssueDiagnosticRepairProjection,
} from './router-diagnostic-policy.js';
import {
  FrameworkCapabilityAdmissionState,
  FrameworkCapabilityAvailabilityState,
  FrameworkCapabilityDemandKind,
  FrameworkCapabilityDemandSiteKind,
  type FrameworkCapabilityDemand,
} from '../framework/capability-demand.js';
import { traceNameForFrameworkRegistrationKind } from '../registration/framework-registration-manifest.js';
import {
  CheckerExpressionTypeOpenKind,
  type CheckerExpressionTypeOpenSubject,
} from '../type-system/expression-type-evaluation.js';
import type {
  SemanticTemplateCursorDiagnosticRow,
  SemanticTemplateCursorInfoResult,
  SemanticTemplateCursorMemberRow,
  SemanticTemplateCursorSuggestionActionTargetRow,
  SemanticTemplateCursorSuggestionRow,
  SemanticTemplateCursorSuggestionValueTypeSource,
  SemanticTemplateDiagnosticRow,
} from './contracts.js';
import {
  describeAddress,
  isExternalDependencySourceReference,
  sourceReferenceForParserSpan,
  type SemanticSourceReference,
} from './source-reference.js';

export function cursorDiagnosticRows(
  store: KernelStore,
  siteKind: TemplateCompletionSiteKind | `${TemplateCompletionSiteKind}`,
  missingInputs: readonly string[],
  selectedMemberName: string | null,
  selectedMember: SemanticTemplateCursorMemberRow | null,
  selectedScopeSlotResolved: boolean,
  memberOwnerType: SemanticTemplateCursorInfoResult['memberOwnerType'],
  memberOwnerTypeProductHandle: TemplateCompletionCursorContext['query']['memberOwnerTypeProductHandle'],
  memberOwnerTypeOpenSubject: CheckerExpressionTypeOpenSubject | null,
  source: SemanticTemplateCursorDiagnosticRow['source'],
  expectedValueTypeDisplay: string | null = null,
  expectedValueTypeSource: SemanticTemplateCursorSuggestionValueTypeSource | null = null,
): readonly SemanticTemplateCursorDiagnosticRow[] {
  if (siteKind !== TemplateCompletionSiteKind.ExpressionMember || selectedMemberName == null) {
    return [];
  }

  const ownerType = readOwnerType(store, memberOwnerTypeProductHandle);
  if (ownerType == null) {
    if (selectedScopeSlotResolved) {
      return [];
    }
    return missingOwnerTypeDiagnostic(
      store,
      missingInputs,
      source,
      selectedMemberName,
      memberOwnerType,
      memberOwnerTypeOpenSubject,
      expectedValueTypeDisplay,
      expectedValueTypeSource,
    );
  }

  if (selectedMember?.memberKind === CheckerTypeMemberKind.IndexSignature) {
    return [indexSignatureOwnerDiagnostic(source, selectedMemberName, selectedMember, memberOwnerType)];
  }
  if (ownerType.shapeKind === CheckerTypeShapeKind.Any) {
    return [anyOwnerDiagnostic(
      source,
      selectedMemberName,
      memberOwnerType,
      expectedValueTypeDisplay,
      expectedValueTypeSource,
    )];
  }
  if (ownerType.members.length === 0 && selectedMember == null && noMembersOwnerTypeIsWeak(ownerType.shapeKind)) {
    return [emptyOwnerDiagnostic(
      source,
      selectedMemberName,
      memberOwnerType,
      expectedValueTypeDisplay,
      expectedValueTypeSource,
    )];
  }
  if (selectedMember == null) {
    // No property lookup takes place on a null receiver. Strict-mode failures
    // belong to the runtime-expression check; optional access may be valid.
    if (checkerTypeShapeHasUnresolvedBase(ownerType) || checkerTypeShapeIsDefinitelyNullish(ownerType)) return [];
    return [missingMemberDiagnostic(
      source,
      selectedMemberName,
      ownerType.shapeKind,
      memberOwnerType,
      expectedValueTypeDisplay,
      expectedValueTypeSource,
    )];
  }
  return [];
}

export function bindingSourceAssignmentDiagnosticKind(
  sourceAssignmentKind: RuntimeBindingDataFlowSourceAssignmentKind | null,
): SemanticTemplateCursorDiagnosticRow['diagnosticKind'] | null {
  switch (sourceAssignmentKind) {
    case RuntimeBindingDataFlowSourceAssignmentKind.RuntimeAssignableWithTypeScriptStrictness:
      return 'binding-source-assignment-strictness';
    case RuntimeBindingDataFlowSourceAssignmentKind.RuntimeUnassignable:
      return 'binding-source-assignment-runtime-noop';
    case RuntimeBindingDataFlowSourceAssignmentKind.FrameworkManagedReadOnly:
      return 'binding-source-assignment-framework-managed';
    default:
      return null;
  }
}

export function bindingSourceAssignmentReasonKinds(
  dataFlow: RuntimeBindingDataFlow,
): readonly RuntimeBindingDataFlowSourceAssignmentReasonKind[] {
  return dataFlow.sourceAssignmentReasonKinds.length === 0
    ? [RuntimeBindingDataFlowSourceAssignmentReasonKind.SourceUnresolved]
    : dataFlow.sourceAssignmentReasonKinds;
}

export function bindingSourceAssignmentDiagnostic(
  store: KernelStore,
  dataFlow: RuntimeBindingDataFlow,
  reasonKinds: readonly RuntimeBindingDataFlowSourceAssignmentReasonKind[],
  diagnosticKind: SemanticTemplateCursorDiagnosticRow['diagnosticKind'],
  source: NonNullable<SemanticTemplateDiagnosticRow['source']>,
): SemanticTemplateCursorDiagnosticRow {
  const primaryReasonKind = reasonKinds[0]
    ?? RuntimeBindingDataFlowSourceAssignmentReasonKind.SourceUnresolved;
  const runtimeNoop = diagnosticKind === 'binding-source-assignment-runtime-noop';
  const frameworkManaged = diagnosticKind === 'binding-source-assignment-framework-managed';
  const frameworkErrorCode = bindingSourceAssignmentFrameworkErrorCode(reasonKinds);
  const frameworkRuntimeError = frameworkErrorCode != null;
  const ownerType = dataFlow.sourceAssignmentTargetType ?? dataFlow.sourceType ?? null;
  const ownerSource = describeAddress(
    store,
    dataFlow.sourceAssignmentTargetSourceAddressHandle
      ?? ownerType?.sourceAddressHandle
      ?? null,
  );
  const valueTypeDisplay = dataFlow.targetValueType?.display ?? dataFlow.targetPropertyType?.display ?? null;
  const suggestion = bindingSourceAssignmentSuggestion(
    dataFlow,
    source,
    ownerSource,
    reasonKinds,
    runtimeNoop,
    frameworkManaged,
    valueTypeDisplay,
  );

  return {
    diagnosticKind,
    diagnosticAuthority: frameworkRuntimeError
      ? 'framework-error-code'
      : frameworkManaged
      ? 'semantic-authoring-policy'
      : runtimeNoop
      ? 'framework-runtime-behavior'
      : 'semantic-runtime-product',
    frameworkErrorCode,
    severity: frameworkRuntimeError ? 'error' : 'warning',
    summary: bindingSourceAssignmentSummary(dataFlow, runtimeNoop, frameworkManaged),
    missingInput: `binding-source-assignment:${primaryReasonKind}`,
    missingInputs: reasonKinds.map((reasonKind) => `binding-source-assignment:${reasonKind}`),
    source,
    selectedMemberName: dataFlow.sourceName,
    ownerTypeDisplay: ownerType?.display ?? null,
    ownerTypeShapeKind: ownerType?.shapeKind ?? null,
    ownerTypeOrigin: ownerType?.origin ?? null,
    suggestion: {
      suggestionKind: suggestion.suggestionKind,
      actionKind: suggestion.actionKind,
      actionTarget: suggestion.actionTarget,
      summary: suggestion.summary,
      targetMemberName: dataFlow.sourceName,
      ownerTypeDisplay: ownerType?.display ?? null,
      valueTypeDisplay,
      valueTypeSource: valueTypeDisplay == null ? null : suggestion.valueTypeSource,
    },
  };
}

function bindingSourceAssignmentFrameworkErrorCode(
  reasonKinds: readonly RuntimeBindingDataFlowSourceAssignmentReasonKind[],
): RuntimeAstFrameworkErrorCode | null {
  if (reasonKinds.includes(RuntimeBindingDataFlowSourceAssignmentReasonKind.HostAccessScopeAssignment)) {
    return RuntimeAstFrameworkErrorCode.AstNoAssignHost;
  }
  if (reasonKinds.includes(RuntimeBindingDataFlowSourceAssignmentReasonKind.NullishAssignment)) {
    return RuntimeAstFrameworkErrorCode.AstNullishAssignment;
  }
  return null;
}

export function bindingDataFlowFrameworkErrorDiagnostic(
  dataFlow: RuntimeBindingDataFlow,
  source: NonNullable<SemanticTemplateDiagnosticRow['source']>,
): SemanticTemplateCursorDiagnosticRow | null {
  if (dataFlow.frameworkErrorCode == null) {
    return null;
  }
  const frameworkErrorCode = dataFlow.frameworkErrorCode;
  const selectArrayOnSingleSelect =
    frameworkErrorCode === RuntimeHtmlObservationFrameworkErrorCode.SelectObserverArrayOnNonMultiSelect;
  const readonlyCollectionSize =
    frameworkErrorCode === RuntimeObservationFrameworkErrorCode.AssignReadonlySize;
  const readonlyComputedProperty =
    frameworkErrorCode === RuntimeObservationFrameworkErrorCode.AssignReadonlyComputedProperty;
  return {
    diagnosticKind: 'runtime-binding-framework-error',
    diagnosticAuthority: 'framework-error-code',
    frameworkErrorCode,
    severity: 'error',
    summary: selectArrayOnSingleSelect
      ? 'An array-valued source cannot update a non-multiple <select>.'
      : readonlyCollectionSize
        ? 'Map/Set size is read-only.'
        : readonlyComputedProperty
          ? 'A getter-only target property is read-only.'
          : 'The runtime cannot apply this binding data flow.',
    missingInput: `binding-data-flow:${frameworkErrorCode}`,
    missingInputs: [`binding-data-flow:${frameworkErrorCode}`],
    source,
    selectedMemberName: dataFlow.sourceName,
    ownerTypeDisplay: dataFlow.sourceType?.display ?? null,
    ownerTypeShapeKind: dataFlow.sourceType?.shapeKind ?? null,
    ownerTypeOrigin: dataFlow.sourceType?.origin ?? null,
    suggestion: {
      suggestionKind: 'fix-template-syntax',
      actionKind: 'rewrite-template-syntax',
      actionTarget: suggestionActionTarget('template-syntax', source, dataFlow.sourceName, null),
      summary: selectArrayOnSingleSelect
        ? 'Add the multiple attribute to the select or bind value to a scalar selection source.'
        : 'Align the binding target semantics with the source value shape.',
      targetMemberName: dataFlow.sourceName,
      ownerTypeDisplay: dataFlow.sourceType?.display ?? null,
      valueTypeDisplay: dataFlow.targetValueType?.display ?? dataFlow.targetPropertyType?.display ?? null,
      valueTypeSource: 'binding-target',
    },
  };
}

export function bindingDataFlowOpenDiagnostic(
  store: KernelStore,
  dataFlow: RuntimeBindingDataFlow,
  source: NonNullable<SemanticTemplateDiagnosticRow['source']>,
): SemanticTemplateCursorDiagnosticRow | null {
  if (
    dataFlow.openReason == null
    || dataFlow.valueChannel?.channelKind !== RuntimeBindingValueChannelKind.SelectMultipleOptionValues
    || dataFlow.targetToSourceAssignable !== null
  ) {
    return null;
  }
  const ownerType = dataFlow.sourceAssignmentTargetType ?? dataFlow.sourceType ?? null;
  const ownerSource = describeAddress(
    store,
    dataFlow.sourceAssignmentTargetSourceAddressHandle
      ?? ownerType?.sourceAddressHandle
      ?? null,
  );
  const valueTypeDisplay = dataFlow.targetValueType?.display ?? dataFlow.targetPropertyType?.display ?? null;
  return {
    diagnosticKind: 'binding-source-runtime-branch-open',
    diagnosticAuthority: 'framework-runtime-behavior',
    frameworkErrorCode: null,
    severity: 'warning',
    summary: dataFlow.openReason,
    missingInput: 'binding-value-channel:select-multiple-source-open',
    missingInputs: ['binding-value-channel:select-multiple-source-open'],
    source,
    selectedMemberName: dataFlow.sourceName,
    ownerTypeDisplay: ownerType?.display ?? null,
    ownerTypeShapeKind: ownerType?.shapeKind ?? null,
    ownerTypeOrigin: ownerType?.origin ?? null,
    suggestion: {
      suggestionKind: 'align-assignment-type',
      actionKind: 'change-member-type',
      actionTarget: suggestionActionTarget(
        'owner-type',
        ownerSource ?? source,
        dataFlow.sourceName,
        ownerType?.display ?? null,
      ),
      summary: 'Initialize the multi-select source as an array or separate nullable loading state from the selected-value collection.',
      targetMemberName: dataFlow.sourceName,
      ownerTypeDisplay: ownerType?.display ?? null,
      valueTypeDisplay,
      valueTypeSource: valueTypeDisplay == null ? null : 'binding-target',
    },
  };
}

export function bindingDataFlowDiagnostics(
  store: KernelStore,
  dataFlow: RuntimeBindingDataFlow,
  source: NonNullable<SemanticTemplateDiagnosticRow['source']>,
): readonly SemanticTemplateCursorDiagnosticRow[] {
  const diagnostics: SemanticTemplateCursorDiagnosticRow[] = [];
  const targetAssignmentDiagnostic = bindingTargetAssignmentDiagnostic(dataFlow, source);
  if (targetAssignmentDiagnostic != null) {
    diagnostics.push(targetAssignmentDiagnostic);
  }
  const assignmentDiagnosticKind = bindingSourceAssignmentDiagnosticKind(dataFlow.sourceAssignmentKind);
  if (assignmentDiagnosticKind != null) {
    diagnostics.push(bindingSourceAssignmentDiagnostic(
      store,
      dataFlow,
      bindingSourceAssignmentReasonKinds(dataFlow),
      assignmentDiagnosticKind,
      source,
    ));
  }
  const runtimeDiagnostic = expressionRuntimeEvaluationDiagnosticForDataFlow(store, dataFlow, source);
  if (runtimeDiagnostic != null) {
    diagnostics.push(runtimeDiagnostic);
  }
  const frameworkDiagnostic = bindingDataFlowFrameworkErrorDiagnostic(dataFlow, source);
  if (frameworkDiagnostic != null) {
    diagnostics.push(frameworkDiagnostic);
  }
  const openDiagnostic = bindingDataFlowOpenDiagnostic(store, dataFlow, source);
  if (openDiagnostic != null) {
    diagnostics.push(openDiagnostic);
  }
  return diagnostics;
}

function bindingTargetAssignmentDiagnostic(
  dataFlow: RuntimeBindingDataFlow,
  source: NonNullable<SemanticTemplateDiagnosticRow['source']>,
): SemanticTemplateCursorDiagnosticRow | null {
  if (!bindingDataFlowDirectionIncludesSourceToTarget(dataFlow.direction)
    || dataFlow.sourceToTargetAssignable !== false) {
    return null;
  }
  const nullish = dataFlow.sourceToTargetTypeMismatchKinds.includes(
    RuntimeBindingDataFlowTypeMismatchKind.SourceNullishToRequiredTarget,
  );
  const sourceTypeDisplay = dataFlow.sourceType?.display ?? null;
  const targetTypeDisplay = dataFlow.targetValueType?.display ?? dataFlow.targetPropertyType?.display ?? null;
  const targetProperty = dataFlow.targetAccess?.targetProperty ?? 'unknown';
  const missingInput = nullish
    ? 'binding-target-assignment:source-nullish-to-required-target'
    : 'binding-target-assignment:source-to-target-type-mismatch';
  return {
    diagnosticKind: 'binding-target-assignment-strictness',
    diagnosticAuthority: 'semantic-runtime-product',
    frameworkErrorCode: null,
    severity: 'warning',
    summary: nullish
      ? `Binding source type ${sourceTypeDisplay ?? 'unknown'} may be nullish, but target '${targetProperty}' requires ${targetTypeDisplay ?? 'a non-nullish value'}.`
      : `Binding source type ${sourceTypeDisplay ?? 'unknown'} is not assignable to target '${targetProperty}' of type ${targetTypeDisplay ?? 'unknown'}.`,
    missingInput,
    missingInputs: [missingInput],
    source,
    selectedMemberName: dataFlow.sourceName,
    ownerTypeDisplay: sourceTypeDisplay,
    ownerTypeShapeKind: dataFlow.sourceType?.shapeKind ?? null,
    ownerTypeOrigin: dataFlow.sourceType?.origin ?? null,
    suggestion: {
      suggestionKind: nullish ? 'guard-nullish-expression' : 'align-assignment-type',
      actionKind: 'rewrite-expression',
      actionTarget: suggestionActionTarget('expression', source, dataFlow.sourceName, targetTypeDisplay),
      summary: nullish
        ? 'Guard or default the nullable source before binding it to this required target.'
        : 'Convert or retarget the binding expression so its value satisfies the target contract.',
      targetMemberName: dataFlow.sourceName,
      ownerTypeDisplay: sourceTypeDisplay,
      valueTypeDisplay: targetTypeDisplay,
      valueTypeSource: targetTypeDisplay == null ? null : 'binding-target',
    },
  };
}

export function bindingDataFlowDiagnosticSource(
  store: KernelStore,
  dataFlow: RuntimeBindingDataFlow,
): NonNullable<SemanticTemplateDiagnosticRow['source']> | null {
  const assignment = bindingDataFlowDirectionIncludesTargetToSource(dataFlow.direction);
  const expression = assignment
    ? sourceAssignmentDiagnosticExpression(store, dataFlow)
    : runtimeDataFlowExpression(store, dataFlow);
  const span = expression?.span ?? null;
  if (span?.file == null) {
    return null;
  }
  return sourceReferenceForParserSpan(
    span.file.path,
    span,
    assignment ? 'binding-source-assignment' : 'binding-source-expression',
  );
}

function expressionRuntimeEvaluationDiagnosticForDataFlow(
  store: KernelStore,
  dataFlow: RuntimeBindingDataFlow,
  source: NonNullable<SemanticTemplateDiagnosticRow['source']>,
): SemanticTemplateCursorDiagnosticRow | null {
  const frameworkErrorCode = runtimeAstFrameworkErrorCodeForDataFlow(store, dataFlow);
  if (frameworkErrorCode == null) {
    return null;
  }
  const expression = dataFlow.sourceTypeOpenExpression;
  const span = expression?.$kind === 'BindingBehavior' || expression?.$kind === 'ValueConverter'
    ? expression.name.span
    : expression?.span;
  return expressionRuntimeEvaluationErrorDiagnostic(
    frameworkErrorCode,
    dataFlow.sourceTypeOpenReason ?? 'The TypeChecker projection reached a runtime expression-evaluation failure.',
    span?.file == null ? source : sourceReferenceForParserSpan(span.file.path, span, 'expression'),
    runtimeAstSelectedMemberName(store, dataFlow),
  );
}

function runtimeAstFrameworkErrorCodeForDataFlow(
  store: KernelStore,
  dataFlow: RuntimeBindingDataFlow,
): RuntimeAstFrameworkErrorCode | RuntimeHtmlAstFrameworkErrorCode | null {
  switch (dataFlow.sourceTypeOpenKind) {
    case CheckerExpressionTypeOpenKind.HostContextNotFound:
      return RuntimeAstFrameworkErrorCode.AstHostNotFound;
    case CheckerExpressionTypeOpenKind.MissingValueConverterResource:
      return RuntimeHtmlAstFrameworkErrorCode.AstConverterNotFound;
    case CheckerExpressionTypeOpenKind.MissingBindingBehaviorResource:
      return RuntimeHtmlAstFrameworkErrorCode.AstBehaviorNotFound;
    case CheckerExpressionTypeOpenKind.DuplicateBindingBehavior:
      return RuntimeHtmlAstFrameworkErrorCode.AstBehaviorDuplicated;
    case CheckerExpressionTypeOpenKind.NullishMemberAccess:
      return dataFlow.strictBinding === true ? RuntimeAstFrameworkErrorCode.AstNullishMemberAccess : null;
    case CheckerExpressionTypeOpenKind.NullishKeyedAccess:
      return dataFlow.strictBinding === true ? RuntimeAstFrameworkErrorCode.AstNullishKeyedAccess : null;
    case CheckerExpressionTypeOpenKind.NullishCallTarget:
      return dataFlow.strictBinding === true
        ? runtimeAstCallTargetFrameworkErrorCode(store, dataFlow)
        : null;
    case CheckerExpressionTypeOpenKind.IncrementInConnectableEvaluation:
      return bindingDataFlowDirectionIncludesSourceToTarget(dataFlow.direction)
        ? RuntimeAstFrameworkErrorCode.AstIncrementInfiniteLoop
        : null;
  }
  if (
    dataFlow.sourceTypeOpenKind !== CheckerExpressionTypeOpenKind.UnsupportedCallTarget
    && dataFlow.sourceTypeOpenKind !== CheckerExpressionTypeOpenKind.UnsupportedConstruct
  ) {
    return null;
  }
  const expression = runtimeAstDiagnosticExpression(store, dataFlow);
  if (expression == null) {
    return null;
  }
  switch (expression.$kind) {
    case 'CallScope':
    case 'CallMember':
      return RuntimeAstFrameworkErrorCode.AstNameIsNotAFunction;
    case 'TaggedTemplate':
      return RuntimeAstFrameworkErrorCode.AstTaggedNotAFunction;
    case 'CallFunction':
    case 'CallGlobal':
    case 'New':
      return RuntimeAstFrameworkErrorCode.AstNotAFunction;
    default:
      return dataFlow.sourceTypeOpenKind === CheckerExpressionTypeOpenKind.UnsupportedConstruct
        ? RuntimeAstFrameworkErrorCode.AstNotAFunction
        : null;
  }
}

function runtimeAstCallTargetFrameworkErrorCode(
  store: KernelStore,
  dataFlow: RuntimeBindingDataFlow,
): RuntimeAstFrameworkErrorCode | null {
  const expression = runtimeAstDiagnosticExpression(store, dataFlow);
  switch (expression?.$kind) {
    case 'CallScope':
    case 'CallMember':
      return RuntimeAstFrameworkErrorCode.AstNameIsNotAFunction;
    case 'CallFunction':
    case 'CallGlobal':
      return RuntimeAstFrameworkErrorCode.AstNotAFunction;
    default:
      return null;
  }
}

function runtimeAstSelectedMemberName(
  store: KernelStore,
  dataFlow: RuntimeBindingDataFlow,
): string | null {
  const expression = runtimeAstDiagnosticExpression(store, dataFlow);
  switch (expression?.$kind) {
    case 'CallScope':
    case 'CallMember':
    case 'CallGlobal':
      return expression.name.name;
    case 'BindingBehavior':
    case 'ValueConverter':
      return expression.name.name;
    default:
      return dataFlow.sourceName;
  }
}

function sourceAssignmentDiagnosticExpression(
  store: KernelStore,
  dataFlow: RuntimeBindingDataFlow,
): ExpressionAstNode | null {
  const expression = runtimeDataFlowExpression(store, dataFlow);
  return expression == null ? null : runtimeAssignmentTargetAstForExpression(expression);
}

function runtimeAstDiagnosticExpression(
  store: KernelStore,
  dataFlow: RuntimeBindingDataFlow,
): ExpressionAstNode | null {
  if (dataFlow.sourceTypeOpenExpression != null) return dataFlow.sourceTypeOpenExpression;
  const ast = runtimeDataFlowExpression(store, dataFlow);
  return ast == null
    ? null
    : runtimeAstDiagnosticExpressionForOpenKind(ast, dataFlow.sourceTypeOpenKind);
}

function runtimeDataFlowExpression(
  store: KernelStore,
  dataFlow: RuntimeBindingDataFlow,
): ExpressionAstNode | null {
  return dataFlow.expressionChainIndex == null
    ? bindingExpressionAstForProduct(store, dataFlow.expressionProductHandle)
    : bindingExpressionAstForProductChain(
        store,
        dataFlow.expressionProductHandle,
        dataFlow.expressionChainIndex,
      );
}

function runtimeAstDiagnosticExpressionForOpenKind(
  ast: ExpressionAstNode,
  openKind: RuntimeBindingDataFlow['sourceTypeOpenKind'],
): ExpressionAstNode {
  switch (openKind) {
    case CheckerExpressionTypeOpenKind.MissingValueConverterResource:
      return firstRuntimeAstExpressionKind(ast, 'ValueConverter') ?? ast;
    case CheckerExpressionTypeOpenKind.MissingBindingBehaviorResource:
    case CheckerExpressionTypeOpenKind.DuplicateBindingBehavior:
      return firstRuntimeAstExpressionKind(ast, 'BindingBehavior') ?? ast;
    default:
      return unwrapRuntimeAstDiagnosticExpression(ast);
  }
}

function firstRuntimeAstExpressionKind(
  expression: ExpressionAstNode,
  kind: 'BindingBehavior' | 'ValueConverter',
): ExpressionAstNode | null {
  let current: ExpressionAstNode = expression;
  for (;;) {
    const wrapper = runtimeAstResourceWrapper(current);
    if (wrapper == null) {
      return null;
    }
    if (wrapper.$kind === kind) {
      return wrapper;
    }
    current = wrapper.expression;
  }
}

function unwrapRuntimeAstDiagnosticExpression(expression: ExpressionAstNode): ExpressionAstNode {
  let current: ExpressionAstNode = expression;
  for (;;) {
    const wrapper = runtimeAstResourceWrapper(current);
    if (wrapper == null) {
      return current;
    }
    current = wrapper.expression;
  }
}

type RuntimeAstResourceWrapper = Extract<
  ExpressionAstNode,
  { readonly $kind: 'BindingBehavior' | 'ValueConverter' }
>;

function runtimeAstResourceWrapper(
  expression: ExpressionAstNode,
): RuntimeAstResourceWrapper | null {
  return expression.$kind === 'BindingBehavior' || expression.$kind === 'ValueConverter'
    ? expression
    : null;
}

export function expressionParseErrorDiagnostic(
  message: string,
  frameworkErrorCode: string | null,
  source: NonNullable<SemanticTemplateDiagnosticRow['source']>,
): SemanticTemplateCursorDiagnosticRow {
  return {
    diagnosticKind: 'expression-parse-error',
    diagnosticAuthority: frameworkErrorCode == null
      ? 'semantic-authoring-policy'
      : 'framework-error-code',
    frameworkErrorCode,
    severity: 'error',
    summary: diagnosticSentence(message),
    missingInput: frameworkErrorCode == null
      ? 'expression-parse:unmapped'
      : `expression-parse:${frameworkErrorCode}`,
    missingInputs: [
      frameworkErrorCode == null
        ? 'expression-parse:unmapped'
        : `expression-parse:${frameworkErrorCode}`,
    ],
    source,
    selectedMemberName: null,
    ownerTypeDisplay: null,
    ownerTypeShapeKind: null,
    ownerTypeOrigin: null,
    suggestion: {
      suggestionKind: 'fix-expression-syntax',
      actionKind: 'rewrite-expression',
      actionTarget: suggestionActionTarget('expression', source, null, null),
      summary: 'Rewrite the expression so it matches Aurelia expression parser grammar for this binding context.',
      targetMemberName: null,
      ownerTypeDisplay: null,
      valueTypeDisplay: null,
      valueTypeSource: null,
    },
  };
}

/** Actionable Aurelia-owned authored-markup recovery in either supported template language mode. */
export function htmlRecoveryDiagnostic(
  recoveryKind: HtmlRecoveryKind,
  message: string,
  source: NonNullable<SemanticTemplateDiagnosticRow['source']>,
): SemanticTemplateCursorDiagnosticRow {
  return {
    diagnosticKind: 'html-syntax-recovery',
    diagnosticAuthority: 'semantic-authoring-policy',
    frameworkErrorCode: null,
    severity: htmlRecoveryDiagnosticSeverity(recoveryKind),
    summary: diagnosticSentence(message),
    missingInput: `html-recovery:${recoveryKind}`,
    missingInputs: [`html-recovery:${recoveryKind}`],
    source,
    selectedMemberName: null,
    ownerTypeDisplay: null,
    ownerTypeShapeKind: null,
    ownerTypeOrigin: null,
    suggestion: {
      suggestionKind: 'fix-template-syntax',
      actionKind: 'rewrite-template-syntax',
      actionTarget: suggestionActionTarget('template-syntax', source, null, null),
      summary: htmlRecoverySuggestion(recoveryKind),
      targetMemberName: null,
      ownerTypeDisplay: null,
      valueTypeDisplay: null,
      valueTypeSource: null,
    },
  };
}

function htmlRecoveryDiagnosticSeverity(
  recoveryKind: HtmlRecoveryKind,
): SemanticTemplateCursorDiagnosticRow['severity'] {
  switch (recoveryKind) {
    case HtmlRecoveryKind.MissingEndTag:
    case HtmlRecoveryKind.DuplicateAttribute:
    case HtmlRecoveryKind.MalformedComment:
    case HtmlRecoveryKind.NonVoidSelfClosing:
      return 'warning';
    default:
      return 'error';
  }
}

function htmlRecoverySuggestion(recoveryKind: HtmlRecoveryKind): string {
  switch (recoveryKind) {
    case HtmlRecoveryKind.MissingEndTag:
      return 'Close the element explicitly so the browser and Aurelia compiler receive the intended tree.';
    case HtmlRecoveryKind.UnexpectedEndTag:
      return 'Remove the closing tag or make it match the currently open element.';
    case HtmlRecoveryKind.UnterminatedStartTag:
      return 'Close the start tag with > before authoring child content.';
    case HtmlRecoveryKind.UnterminatedEndTag:
      return 'Close the end tag with >.';
    case HtmlRecoveryKind.NonVoidSelfClosing:
      return 'Use an explicit closing tag for non-void HTML elements so following siblings keep their intended parent.';
    case HtmlRecoveryKind.UnterminatedAttribute:
      return 'Close the quoted attribute value before authoring later attributes or child markup.';
    case HtmlRecoveryKind.MissingAttributeValue:
      return 'Add an attribute value after =, or remove = for a boolean attribute.';
    case HtmlRecoveryKind.InvalidAttribute:
      return 'Give the attribute a valid authored name.';
    case HtmlRecoveryKind.UnterminatedComment:
      return 'Close the HTML comment with --> so later template content remains visible.';
    case HtmlRecoveryKind.MalformedComment:
      return 'Use <!-- ... --> for a well-formed HTML comment.';
    case HtmlRecoveryKind.UnterminatedCdata:
      return 'Close the foreign-content CDATA section with ]]>.';
    case HtmlRecoveryKind.DuplicateAttribute:
      return 'Remove or merge the duplicate attribute; the browser keeps only one value.';
    case HtmlRecoveryKind.InvalidDoctype:
      return 'Close or rewrite the declaration so it has one valid > delimiter.';
    case HtmlRecoveryKind.NestingLimitExceeded:
      return 'Reduce element nesting or extract nested markup into a child component so the template stays within the supported analysis depth.';
    default:
      return 'Rewrite the malformed markup so browser parsing has one unambiguous result.';
  }
}

export function templateCompilerErrorDiagnostic(
  message: string,
  frameworkErrorCode: string | null,
  source: NonNullable<SemanticTemplateDiagnosticRow['source']>,
  severity: SemanticTemplateDiagnosticRow['severity'] = 'error',
): SemanticTemplateCursorDiagnosticRow {
  return {
    diagnosticKind: 'template-compiler-error',
    diagnosticAuthority: frameworkErrorCode == null
      ? 'semantic-authoring-policy'
      : 'framework-error-code',
    frameworkErrorCode,
    severity,
    summary: templateCompilerDiagnosticSentence(message),
    missingInput: frameworkErrorCode == null
      ? 'template-compiler:unmapped'
      : `template-compiler:${frameworkErrorCode}`,
    missingInputs: [
      frameworkErrorCode == null
        ? 'template-compiler:unmapped'
        : `template-compiler:${frameworkErrorCode}`,
    ],
    source,
    selectedMemberName: null,
    ownerTypeDisplay: null,
    ownerTypeShapeKind: null,
    ownerTypeOrigin: null,
    suggestion: {
      suggestionKind: 'fix-template-syntax',
      actionKind: 'rewrite-template-syntax',
      actionTarget: suggestionActionTarget('template-syntax', source, null, null),
      summary: 'Rewrite the authored template syntax so it matches Aurelia template compiler grammar.',
      targetMemberName: null,
      ownerTypeDisplay: null,
      valueTypeDisplay: null,
      valueTypeSource: null,
    },
  };
}

export function frameworkCapabilityDemandDiagnostic(
  demand: FrameworkCapabilityDemand,
  source: NonNullable<SemanticTemplateDiagnosticRow['source']>,
  configurationSources: readonly NonNullable<SemanticTemplateDiagnosticRow['source']>[] = [],
): SemanticTemplateCursorDiagnosticRow {
  const capabilityLabel = frameworkCapabilityDemandLabel(demand);
  const moduleName = demand.recommendedModuleName ?? demand.candidateModuleNames[0] ?? null;
  const availabilitySummary = demand.availabilityState === FrameworkCapabilityAvailabilityState.EvidenceFound
    ? `Availability evidence was found for ${moduleName ?? 'a candidate package'}.`
    : 'No local manifest or import evidence was found for a package that provides this capability.';
  if (demand.admissionState === FrameworkCapabilityAdmissionState.ConfiguredOut) {
    return {
      diagnosticKind: 'framework-capability-configured-out',
      diagnosticAuthority: 'semantic-authoring-policy',
      frameworkErrorCode: null,
      severity: 'error',
      summary: `${frameworkCapabilityDemandSiteLabel(demand)} "${demand.authoredName}" uses ${capabilityLabel}, but the admitted app configuration excludes that surface.`,
      missingInput: demand.requiredCapability,
      missingInputs: [demand.requiredCapability],
      source,
      relatedInformation: configurationSources.map((configurationSource) => ({
        message: 'This configuration excludes the demanded framework surface.',
        source: configurationSource,
      })),
      selectedMemberName: demand.authoredName,
      ownerTypeDisplay: null,
      ownerTypeShapeKind: null,
      ownerTypeOrigin: null,
      suggestion: {
        suggestionKind: 'configure-framework-capability',
        actionKind: 'configure-framework-capability',
        actionTarget: suggestionActionTarget(
          'framework-capability',
          configurationSources.length === 1 ? configurationSources[0]! : null,
          demand.requiredCapability,
          moduleName,
        ),
        summary: frameworkCapabilityConfigurationSuggestion(demand),
        targetMemberName: demand.requiredCapability,
        ownerTypeDisplay: null,
        valueTypeDisplay: moduleName,
        valueTypeSource: null,
      },
    };
  }
  return {
    diagnosticKind: 'framework-capability-not-registered',
    diagnosticAuthority: 'semantic-authoring-policy',
    frameworkErrorCode: null,
    severity: 'error',
    summary: `${frameworkCapabilityDemandSiteLabel(demand)} "${demand.authoredName}" uses ${capabilityLabel}, but that framework capability is not registered in this app world.`,
    missingInput: demand.requiredCapability,
    missingInputs: [demand.requiredCapability],
    source,
    selectedMemberName: demand.authoredName,
    ownerTypeDisplay: null,
    ownerTypeShapeKind: null,
    ownerTypeOrigin: null,
    suggestion: {
      suggestionKind: 'register-framework-capability',
      actionKind: 'register-framework-capability',
      actionTarget: suggestionActionTarget(
        'framework-capability',
        source,
        demand.requiredCapability,
        moduleName,
      ),
      summary: `${frameworkCapabilityRegistrationSuggestion(demand, moduleName)} ${availabilitySummary}`,
      targetMemberName: demand.requiredCapability,
      ownerTypeDisplay: null,
      valueTypeDisplay: moduleName,
      valueTypeSource: null,
    },
  };
}

export function runtimeControllerIssueDiagnostic(
  issue: RuntimeControllerIssue,
  source: NonNullable<SemanticTemplateDiagnosticRow['source']>,
): SemanticTemplateCursorDiagnosticRow {
  const suggestion = runtimeControllerIssueSuggestion(issue);
  return {
    diagnosticKind: 'runtime-controller-framework-error',
    diagnosticAuthority: 'framework-error-code',
    frameworkErrorCode: issue.frameworkErrorCode,
    severity: 'error',
    summary: diagnosticSentence(issue.message),
    missingInput: issue.frameworkErrorCode == null
      ? `runtime-controller:${issue.issueKind}`
      : `runtime-controller:${issue.frameworkErrorCode}`,
    missingInputs: [
      issue.frameworkErrorCode == null
        ? `runtime-controller:${issue.issueKind}`
        : `runtime-controller:${issue.frameworkErrorCode}`,
    ],
    source,
    selectedMemberName: null,
    ownerTypeDisplay: null,
    ownerTypeShapeKind: null,
    ownerTypeOrigin: null,
    suggestion: {
      suggestionKind: 'fix-template-syntax',
      actionKind: 'rewrite-template-syntax',
      actionTarget: suggestionActionTarget('template-syntax', source, null, null),
      summary: suggestion,
      targetMemberName: null,
      ownerTypeDisplay: null,
      valueTypeDisplay: null,
      valueTypeSource: null,
    },
  };
}

function runtimeControllerIssueSuggestion(issue: RuntimeControllerIssue): string {
  switch (issue.issueKind) {
    case RuntimeControllerIssueKind.ElementResourceNotFound:
    case RuntimeControllerIssueKind.AttributeResourceNotFound:
    case RuntimeControllerIssueKind.AttributeTemplateControllerResourceNotFound:
      return 'Register the referenced resource in the app/resource scope or rewrite the template to use an available resource name.';
    case RuntimeControllerIssueKind.ViewFactoryProviderNotReady:
      return 'Inject IViewFactory only from template-controller view models, or move this resource to an API that does not require a nested view factory.';
    case RuntimeControllerIssueKind.RepeatInvalidKeyBindingCommand:
    case RuntimeControllerIssueKind.RepeatInvalidContextualBindingCommand:
    case RuntimeControllerIssueKind.RepeatExtraneousBinding:
      return 'Use only supported repeat options: static key/contextual values or key.bind/contextual.bind.';
    case RuntimeControllerIssueKind.AuComposeInvalidScopeBehavior:
      return 'Use an au-compose scopeBehavior value supported by Aurelia.';
    case RuntimeControllerIssueKind.AuComposeComponentNameNotFound:
      return 'Register the named custom element in the parent component scope or use an available au-compose component name.';
    case RuntimeControllerIssueKind.AuComposeInvalidFlushMode:
      return 'Use an au-compose flushMode value supported by Aurelia.';
    case RuntimeControllerIssueKind.ElseWithoutIf:
      return 'Place else immediately after an if template controller in the same rendered child-controller sequence.';
    case RuntimeControllerIssueKind.SwitchInvalidUsage:
      return 'Place case/default-case under the synthetic view created by a parent switch template controller.';
    case RuntimeControllerIssueKind.SwitchNoMultipleDefault:
      return 'Keep at most one default-case for each switch template controller.';
    case RuntimeControllerIssueKind.PortalInvalidInsertPosition:
      return 'Use one of the DOM InsertPosition values supported by Aurelia portal.';
    case RuntimeControllerIssueKind.PortalQueryEmpty:
    case RuntimeControllerIssueKind.PortalNoTarget:
      return 'Provide a non-empty portal target when strict target resolution is enabled.';
    case RuntimeControllerIssueKind.PromiseInvalidUsage:
      return 'Place pending/then/catch under the synthetic view created by a parent promise.resolve template controller.';
    case RuntimeControllerIssueKind.ControllerPropertyNotCoercible:
    case RuntimeControllerIssueKind.ControllerPropertyNoChangeHandler:
      return 'Adjust the bindable setter/callback shape so Aurelia can install the required runtime observer support.';
    default:
      return 'Rewrite the authored template/controller input so it matches Aurelia runtime semantics.';
  }
}

export function runtimeBindingIssueDiagnostic(
  issue: RuntimeBindingIssue,
  source: NonNullable<SemanticTemplateDiagnosticRow['source']>,
): SemanticTemplateCursorDiagnosticRow {
  return {
    diagnosticKind: 'runtime-binding-framework-error',
    diagnosticAuthority: 'framework-error-code',
    frameworkErrorCode: issue.frameworkErrorCode,
    severity: 'error',
    summary: diagnosticSentence(issue.message),
    missingInput: issue.frameworkErrorCode == null
      ? `runtime-binding:${issue.issueKind}`
      : `runtime-binding:${issue.frameworkErrorCode}`,
    missingInputs: [
      issue.frameworkErrorCode == null
        ? `runtime-binding:${issue.issueKind}`
        : `runtime-binding:${issue.frameworkErrorCode}`,
    ],
    source,
    selectedMemberName: null,
    ownerTypeDisplay: null,
    ownerTypeShapeKind: null,
    ownerTypeOrigin: null,
    suggestion: {
      suggestionKind: 'fix-template-syntax',
      actionKind: 'rewrite-template-syntax',
      actionTarget: suggestionActionTarget('template-syntax', source, null, null),
      summary: runtimeBindingIssueSuggestion(issue),
      targetMemberName: null,
      ownerTypeDisplay: null,
      valueTypeDisplay: null,
      valueTypeSource: null,
    },
  };
}

function runtimeBindingIssueSuggestion(issue: RuntimeBindingIssue): string {
  switch (issue.issueKind) {
    case RuntimeBindingIssueKind.TranslationKeyNotFound:
      return 'Add a t or t.bind translation key on the same element, or remove the t-params binding.';
    case RuntimeBindingIssueKind.TranslationParameterAlreadyExists:
      return 'Keep only one t-params.bind parameter binding on a translated element.';
    case RuntimeBindingIssueKind.TranslationKeyInvalid:
      return 'Make the translation key expression evaluate to a string before i18n runs.';
    case RuntimeBindingIssueKind.SpreadScopeContextMissing:
    case RuntimeBindingIssueKind.SpreadTemplateControllerUnsupported:
      return 'Rewrite the captured attribute or spread transfer so the runtime SpreadBinding can admit it.';
    default:
      return 'Rewrite the authored binding input so it matches Aurelia runtime binding semantics.';
  }
}

export function runtimeRendererIssueDiagnostic(
  issue: RuntimeRendererIssue,
  source: NonNullable<SemanticTemplateDiagnosticRow['source']>,
  selectedMemberName: string | null,
): SemanticTemplateCursorDiagnosticRow {
  return {
    diagnosticKind: 'runtime-renderer-framework-error',
    diagnosticAuthority: 'framework-error-code',
    frameworkErrorCode: issue.frameworkErrorCode,
    severity: 'error',
    summary: diagnosticSentence(issue.message),
    missingInput: issue.frameworkErrorCode == null
      ? `runtime-renderer:${issue.issueKind}`
      : `runtime-renderer:${issue.frameworkErrorCode}`,
    missingInputs: [
      issue.frameworkErrorCode == null
        ? `runtime-renderer:${issue.issueKind}`
        : `runtime-renderer:${issue.frameworkErrorCode}`,
    ],
    source,
    selectedMemberName,
    ownerTypeDisplay: null,
    ownerTypeShapeKind: null,
    ownerTypeOrigin: null,
    suggestion: {
      suggestionKind: 'fix-template-syntax',
      actionKind: 'rewrite-template-syntax',
      actionTarget: suggestionActionTarget('template-syntax', source, selectedMemberName, null),
      summary: runtimeRendererIssueSuggestion(issue),
      targetMemberName: selectedMemberName,
      ownerTypeDisplay: null,
      valueTypeDisplay: null,
      valueTypeSource: null,
    },
  };
}

function runtimeRendererIssueSuggestion(issue: RuntimeRendererIssue): string {
  switch (issue.issueKind) {
    case RuntimeRendererIssueKind.NotSupportedViewRefApi:
      return 'Use element.ref, controller.ref, component.ref, or a named custom-element/custom-attribute ref target instead of view.ref.';
    case RuntimeRendererIssueKind.RefHostIsNotCustomElement:
      return 'Use controller.ref or component.ref only on a custom element host, or use element.ref for ordinary DOM elements.';
    case RuntimeRendererIssueKind.NamedRefHostIsNotCustomElement:
      return 'Use a ref target that matches a custom attribute on this element, or place the named custom-element ref on that custom element host.';
    case RuntimeRendererIssueKind.RefTargetNotFound:
      return 'Use element.ref, controller.ref, component.ref, or a ref target that matches a custom element or custom attribute controller on the same element.';
    case RuntimeRendererIssueKind.SpreadingInvalidTarget:
      return 'Use spread value syntax only for custom-element bindable spreading, such as ...$bindables or $bindables.spread on a custom element.';
    default:
      return 'Rewrite the authored template instruction so it matches Aurelia renderer semantics.';
  }
}

export function runtimeBindingBehaviorIssueDiagnostic(
  issue: RuntimeBindingBehaviorIssue,
  source: NonNullable<SemanticTemplateDiagnosticRow['source']>,
): SemanticTemplateCursorDiagnosticRow {
  const selectedMemberName = issue.issueKind === RuntimeBindingBehaviorIssueKind.ResourceNotFound
    || issue.issueKind === RuntimeBindingBehaviorIssueKind.DuplicateApplication
    ? issue.application.behaviorName
    : null;
  const expressionSuggestion = issue.frameworkErrorCode === RuntimeHtmlAstFrameworkErrorCode.AstBehaviorNotFound
    || issue.frameworkErrorCode === RuntimeHtmlAstFrameworkErrorCode.AstBehaviorDuplicated
    ? expressionRuntimeEvaluationSuggestion(issue.frameworkErrorCode, source, selectedMemberName)
    : null;
  const suggestion = expressionSuggestion?.summary ?? runtimeBindingBehaviorIssueSuggestion(issue);
  return {
    diagnosticKind: 'runtime-binding-behavior-framework-error',
    diagnosticAuthority: 'framework-error-code',
    frameworkErrorCode: issue.frameworkErrorCode,
    severity: 'error',
    summary: diagnosticSentence(issue.message),
    missingInput: issue.frameworkErrorCode == null
      ? `runtime-binding-behavior:${issue.issueKind}`
      : `runtime-binding-behavior:${issue.frameworkErrorCode}`,
    missingInputs: [
      issue.frameworkErrorCode == null
        ? `runtime-binding-behavior:${issue.issueKind}`
        : `runtime-binding-behavior:${issue.frameworkErrorCode}`,
    ],
    source,
    selectedMemberName,
    ownerTypeDisplay: null,
    ownerTypeShapeKind: null,
    ownerTypeOrigin: null,
    suggestion: {
      suggestionKind: expressionSuggestion?.suggestionKind ?? 'fix-template-syntax',
      actionKind: expressionSuggestion?.actionKind ?? 'rewrite-template-syntax',
      actionTarget: expressionSuggestion?.actionTarget
        ?? suggestionActionTarget('template-syntax', source, null, null),
      summary: suggestion,
      targetMemberName: selectedMemberName,
      ownerTypeDisplay: null,
      valueTypeDisplay: null,
      valueTypeSource: null,
    },
  };
}

function runtimeBindingBehaviorIssueSuggestion(issue: RuntimeBindingBehaviorIssue): string {
  switch (issue.issueKind) {
    case RuntimeBindingBehaviorIssueKind.ResourceNotFound:
      return 'Register or import a binding behavior with this name into the compiler resource scope.';
    case RuntimeBindingBehaviorIssueKind.DuplicateApplication:
      return 'Remove the duplicate binding behavior application or combine its arguments into one application.';
    case RuntimeBindingBehaviorIssueKind.BindingAlreadyHasRateLimited:
      return 'Keep only one rate-limiting behavior on this binding, or combine the behavior arguments into one rate limiter.';
    case RuntimeBindingBehaviorIssueKind.BindingAlreadyHasTargetSubscriber:
      return 'Keep only one target-subscriber binding behavior on this binding, or combine the subscriber behavior into one custom binding behavior.';
    case RuntimeBindingBehaviorIssueKind.AttrInvalidBinding:
      return 'Use attr only on property bindings that can route through AttributeBindingBehavior.';
    case RuntimeBindingBehaviorIssueKind.SelfInvalidUsage:
      return 'Use self only on listener bindings created by trigger or capture.';
    case RuntimeBindingBehaviorIssueKind.SignalInvalidUsage:
      return 'Move signal to a binding with a handleChange method, such as a property binding.';
    case RuntimeBindingBehaviorIssueKind.SignalNoSignals:
      return "Pass a signal name, for example & signal:'refresh'.";
    case RuntimeBindingBehaviorIssueKind.UpdateTriggerInvalidUsage:
      return 'Use updateTrigger only when the property updates the model through a two-way or from-view binding.';
    case RuntimeBindingBehaviorIssueKind.UpdateTriggerNoTriggers:
      return "Pass the event that should update the model, for example & updateTrigger:'blur'.";
    case RuntimeBindingBehaviorIssueKind.UpdateTriggerNodePropertyNotObservable:
      return 'This property has no event-backed observer. Use an observable input property or remove updateTrigger.';
    case RuntimeBindingBehaviorIssueKind.ValidateInvalidBindingType:
      return 'Apply validate to a property binding, not to an event listener or interpolation.';
    case RuntimeBindingBehaviorIssueKind.ValidateInvalidBindingTarget:
      return 'Bind the validated property on a DOM node or custom-element view model.';
    case RuntimeBindingBehaviorIssueKind.ValidateInvalidTriggerName:
      return 'Use one of the ValidationTrigger names: manual, blur, focusout, change, changeOrBlur, or changeOrFocusout.';
    case RuntimeBindingBehaviorIssueKind.ValidateInvalidController:
      return 'Pass nullish or a ValidationController instance as the second validate argument.';
    case RuntimeBindingBehaviorIssueKind.ValidateExtraneousArguments:
      return 'Keep validate arguments to trigger, controller, and rules.';
    case RuntimeBindingBehaviorIssueKind.ValidationControllerUnknownExpression:
      return 'Bind validate to a property path rooted in the binding scope, such as person.name or person[addressKey].';
  }
}

export function runtimeValueConverterIssueDiagnostic(
  issue: RuntimeValueConverterIssue,
  source: NonNullable<SemanticTemplateDiagnosticRow['source']>,
): SemanticTemplateCursorDiagnosticRow {
  const selectedMemberName = issue.issueKind === RuntimeValueConverterIssueKind.ResourceNotFound
    ? issue.application.converterName
    : null;
  const expressionSuggestion = issue.frameworkErrorCode === RuntimeHtmlAstFrameworkErrorCode.AstConverterNotFound
    ? expressionRuntimeEvaluationSuggestion(issue.frameworkErrorCode, source, selectedMemberName)
    : null;
  return {
    diagnosticKind: 'runtime-value-converter-framework-error',
    diagnosticAuthority: 'framework-error-code',
    frameworkErrorCode: issue.frameworkErrorCode,
    severity: 'error',
    summary: diagnosticSentence(issue.message),
    missingInput: `runtime-value-converter:${issue.frameworkErrorCode}`,
    missingInputs: [`runtime-value-converter:${issue.frameworkErrorCode}`],
    source,
    selectedMemberName,
    ownerTypeDisplay: null,
    ownerTypeShapeKind: null,
    ownerTypeOrigin: null,
    suggestion: {
      suggestionKind: expressionSuggestion?.suggestionKind ?? 'register-di-service',
      actionKind: expressionSuggestion?.actionKind ?? 'register-service',
      actionTarget: expressionSuggestion?.actionTarget
        ?? suggestionActionTarget('service', source, 'ISanitizer', null),
      summary: expressionSuggestion?.summary
        ?? 'Register an app ISanitizer implementation before using the built-in sanitize value converter.',
      targetMemberName: expressionSuggestion == null ? 'ISanitizer' : selectedMemberName,
      ownerTypeDisplay: null,
      valueTypeDisplay: null,
      valueTypeSource: null,
    },
  };
}

export function expressionRuntimeEvaluationErrorDiagnostic(
  frameworkErrorCode: RuntimeAstFrameworkErrorCode | RuntimeHtmlAstFrameworkErrorCode,
  message: string,
  source: NonNullable<SemanticTemplateDiagnosticRow['source']>,
  selectedMemberName: string | null,
): SemanticTemplateCursorDiagnosticRow {
  const suggestion = expressionRuntimeEvaluationSuggestion(frameworkErrorCode, source, selectedMemberName);
  return {
    diagnosticKind: 'expression-runtime-evaluation-error',
    diagnosticAuthority: 'framework-error-code',
    frameworkErrorCode,
    severity: 'error',
    summary: diagnosticSentence(message),
    missingInput: `runtime-ast:${frameworkErrorCode}`,
    missingInputs: [`runtime-ast:${frameworkErrorCode}`],
    source,
    selectedMemberName,
    ownerTypeDisplay: null,
    ownerTypeShapeKind: null,
    ownerTypeOrigin: null,
    suggestion: {
      suggestionKind: suggestion.suggestionKind,
      actionKind: suggestion.actionKind,
      actionTarget: suggestion.actionTarget,
      summary: suggestion.summary,
      targetMemberName: selectedMemberName,
      ownerTypeDisplay: null,
      valueTypeDisplay: null,
      valueTypeSource: null,
    },
  };
}

export function openRepeatLocalDiagnostic(
  rootName: string,
  source: NonNullable<SemanticTemplateDiagnosticRow['source']>,
): SemanticTemplateCursorDiagnosticRow {
  const missingInput = 'framework-rule:repeat-array-adjacent-of';
  return {
    diagnosticKind: 'binding-source-runtime-branch-open',
    diagnosticAuthority: 'framework-runtime-behavior',
    frameworkErrorCode: null,
    severity: 'information',
    summary: `Cannot verify whether repeat assigns "${rootName}" without spaces around "of". Check the installed parser or use spaces around "of".`,
    missingInput,
    missingInputs: [missingInput],
    source,
    selectedMemberName: rootName,
    ownerTypeDisplay: null,
    ownerTypeShapeKind: null,
    ownerTypeOrigin: null,
    suggestion: null,
  };
}

export function missingExpressionRootDiagnostic(
  rootName: string,
  source: NonNullable<SemanticTemplateDiagnosticRow['source']>,
  sharedViewOwner?: string,
  missingAncestor?: number,
): SemanticTemplateCursorDiagnosticRow {
  return {
    diagnosticKind: 'missing-expression-member',
    diagnosticAuthority: 'semantic-authoring-policy',
    frameworkErrorCode: null,
    severity: 'error',
    summary: missingAncestor == null
      ? `Template expression root "${rootName}" is not available on ${sharedViewOwner == null ? 'the current binding scope' : `component <${sharedViewOwner}>`}.`
      : `There is no parent scope at depth ${missingAncestor} for "${rootName}" in this binding.`,
    missingInput: 'expression-member:selected-member-missing',
    missingInputs: ['expression-member:selected-member-missing'],
    source,
    selectedMemberName: rootName,
    ownerTypeDisplay: null,
    ownerTypeShapeKind: null,
    ownerTypeOrigin: null,
    suggestion: missingAncestor != null ? {
      suggestionKind: 'fix-expression-syntax',
      actionKind: 'rewrite-expression',
      actionTarget: suggestionActionTarget('expression', source, rootName, null),
      summary: 'Check the number of $parent qualifiers and the scopes created by the surrounding template.',
      targetMemberName: rootName,
      ownerTypeDisplay: null,
      valueTypeDisplay: null,
      valueTypeSource: null,
    } : {
      suggestionKind: 'declare-explicit-member',
      actionKind: 'declare-member',
      actionTarget: suggestionActionTarget('expression', source, rootName, null),
      summary: 'Declare this member on the binding context or fix the expression name.',
      targetMemberName: rootName,
      ownerTypeDisplay: null,
      valueTypeDisplay: null,
      valueTypeSource: null,
    },
  };
}

export function unsupportedExpressionGlobalDiagnostic(
  globalName: string,
  source: NonNullable<SemanticTemplateDiagnosticRow['source']>,
): SemanticTemplateCursorDiagnosticRow {
  return {
    diagnosticKind: 'unsupported-expression-global',
    diagnosticAuthority: 'semantic-authoring-policy',
    frameworkErrorCode: null,
    severity: 'error',
    summary: `Aurelia expression syntax does not admit host global "${globalName}" as an expression global in this template.`,
    missingInput: 'expression-global:not-admitted',
    missingInputs: ['expression-global:not-admitted'],
    source,
    selectedMemberName: globalName,
    ownerTypeDisplay: null,
    ownerTypeShapeKind: null,
    ownerTypeOrigin: null,
    suggestion: {
      suggestionKind: 'fix-expression-syntax',
      actionKind: 'rewrite-expression',
      actionTarget: suggestionActionTarget('expression', source, globalName, null),
      summary: 'Move the host-global use into a view-model method/member or use an Aurelia-admitted expression global.',
      targetMemberName: globalName,
      ownerTypeDisplay: null,
      valueTypeDisplay: null,
      valueTypeSource: null,
    },
  };
}

function expressionRuntimeEvaluationSuggestion(
  frameworkErrorCode: RuntimeAstFrameworkErrorCode | RuntimeHtmlAstFrameworkErrorCode,
  source: NonNullable<SemanticTemplateDiagnosticRow['source']>,
  selectedMemberName: string | null,
): Pick<SemanticTemplateCursorSuggestionRow, 'suggestionKind' | 'actionKind' | 'actionTarget' | 'summary'> {
  switch (frameworkErrorCode) {
    case RuntimeAstFrameworkErrorCode.AstHostNotFound:
      return {
        suggestionKind: 'resolve-runtime-boundary',
        actionKind: 'declare-runtime-boundary',
        actionTarget: suggestionActionTarget('runtime-boundary', source, '$host', null),
        summary: 'Use $host only in a template scope that supplies the Aurelia host context, such as an au-slot boundary.',
      };
    case RuntimeHtmlAstFrameworkErrorCode.AstConverterNotFound:
      return {
        suggestionKind: 'register-resource',
        actionKind: 'register-resource',
        actionTarget: suggestionActionTarget('resource', source, selectedMemberName, 'value-converter'),
        summary: 'Register or import a value converter with this name into the compiler resource scope.',
      };
    case RuntimeHtmlAstFrameworkErrorCode.AstBehaviorNotFound:
      return {
        suggestionKind: 'register-resource',
        actionKind: 'register-resource',
        actionTarget: suggestionActionTarget('resource', source, selectedMemberName, 'binding-behavior'),
        summary: 'Register or import a binding behavior with this name into the compiler resource scope.',
      };
    case RuntimeHtmlAstFrameworkErrorCode.AstBehaviorDuplicated:
      return {
        suggestionKind: 'remove-duplicate-binding-behavior',
        actionKind: 'rewrite-expression',
        actionTarget: suggestionActionTarget('expression', source, selectedMemberName, null),
        summary: 'Remove the duplicate binding behavior application or combine the behavior arguments into one application.',
      };
    case RuntimeAstFrameworkErrorCode.AstNullishMemberAccess:
    case RuntimeAstFrameworkErrorCode.AstNullishKeyedAccess:
      return {
        suggestionKind: 'guard-nullish-expression',
        actionKind: 'rewrite-expression',
        actionTarget: suggestionActionTarget('expression', source, selectedMemberName, null),
        summary: 'Guard the nullish owner with optional chaining, a fallback, or a template controller that narrows the value before access.',
      };
    case RuntimeAstFrameworkErrorCode.AstIncrementInfiniteLoop:
      return {
        suggestionKind: 'avoid-observed-increment',
        actionKind: 'rewrite-expression',
        actionTarget: suggestionActionTarget('expression', source, selectedMemberName, null),
        summary: 'Move the increment into an event handler or method so observed source-to-target evaluation does not mutate while collecting dependencies.',
      };
    default:
      return {
        suggestionKind: 'use-callable-expression',
        actionKind: 'rewrite-expression',
        actionTarget: suggestionActionTarget('expression', source, selectedMemberName, null),
        summary: 'Rewrite the expression so the runtime call target is callable in this binding scope.',
      };
  }
}

export function runtimeBindingScopeIssueDiagnostic(
  issue: RuntimeBindingScopeIssue,
  source: NonNullable<SemanticTemplateDiagnosticRow['source']>,
): SemanticTemplateCursorDiagnosticRow {
  if (issue.issueKind === RuntimeBindingScopeIssueKind.RepeatNonIterable) {
    return repeatNonIterableDiagnostic(issue, source);
  }
  if (issue.issueKind === RuntimeBindingScopeIssueKind.UnsupportedRepeatDeclaration) {
    return unsupportedRepeatDeclarationDiagnostic(issue, source);
  }
  if (issue.issueKind === RuntimeBindingScopeIssueKind.WithNullBindingContext) {
    return withNullBindingContextDiagnostic(issue, source);
  }
  const destructuringSuggestion = runtimeBindingScopeIssueDestructuringSuggestion(issue.issueKind);
  return {
    diagnosticKind: 'runtime-binding-scope-framework-error',
    diagnosticAuthority: 'framework-error-code',
    frameworkErrorCode: issue.frameworkErrorCode,
    severity: issue.certainty === RuntimeBindingScopeIssueCertainty.Definite ? 'error' : 'warning',
    summary: diagnosticSentence(issue.message),
    missingInput: issue.frameworkErrorCode == null
      ? `runtime-binding-scope:${issue.issueKind}`
      : `runtime-binding-scope:${issue.frameworkErrorCode}`,
    missingInputs: [
      issue.frameworkErrorCode == null
        ? `runtime-binding-scope:${issue.issueKind}`
        : `runtime-binding-scope:${issue.frameworkErrorCode}`,
    ],
    source,
    selectedMemberName: null,
    ownerTypeDisplay: issue.sourceType?.display ?? null,
    ownerTypeShapeKind: issue.sourceType?.shapeKind ?? null,
    ownerTypeOrigin: issue.sourceType?.origin ?? null,
    suggestion: {
      suggestionKind: destructuringSuggestion.suggestionKind,
      actionKind: 'rewrite-expression',
      actionTarget: suggestionActionTarget('expression', source, null, issue.sourceType?.display ?? null),
      summary: destructuringSuggestion.summary,
      targetMemberName: null,
      ownerTypeDisplay: issue.sourceType?.display ?? null,
      valueTypeDisplay: null,
      valueTypeSource: null,
    },
  };
}

function runtimeBindingScopeIssueDestructuringSuggestion(
  issueKind: RuntimeBindingScopeIssueKind,
): {
  readonly suggestionKind: 'guard-nullish-expression' | 'use-safe-destructuring-source';
  readonly summary: string;
} {
  switch (issueKind) {
    case RuntimeBindingScopeIssueKind.RepeatObjectBindingNullish:
      return {
        suggestionKind: 'guard-nullish-expression',
        summary: 'Guard or narrow nullish repeat items before projecting object-pattern locals.',
      };
    case RuntimeBindingScopeIssueKind.ArrayRestNonArray:
      return {
        suggestionKind: 'use-safe-destructuring-source',
        summary: 'Use an Array-valued repeat item before applying an array rest declaration, or guard the repeat with template control flow.',
      };
    default:
      return {
        suggestionKind: 'use-safe-destructuring-source',
        summary: 'Ensure the repeat item is compatible with the object or array declaration before destructuring, or guard the repeat with template control flow.',
      };
  }
}

function unsupportedRepeatDeclarationDiagnostic(
  issue: RuntimeBindingScopeIssue,
  source: NonNullable<SemanticTemplateDiagnosticRow['source']>,
): SemanticTemplateCursorDiagnosticRow {
  return {
    diagnosticKind: 'unsupported-repeat-declaration',
    diagnosticAuthority: 'framework-runtime-behavior',
    frameworkErrorCode: null,
    severity: 'error',
    summary: diagnosticSentence(issue.message),
    missingInput: 'virtual-repeat-declaration:binding-pattern-runtime-unsupported',
    missingInputs: ['virtual-repeat-declaration:binding-pattern-runtime-unsupported'],
    source,
    selectedMemberName: null,
    ownerTypeDisplay: null,
    ownerTypeShapeKind: null,
    ownerTypeOrigin: null,
    suggestion: {
      suggestionKind: 'fix-template-syntax',
      actionKind: 'rewrite-template-syntax',
      actionTarget: suggestionActionTarget('template-syntax', source, null, null),
      summary: 'Use one virtual-repeat local and access the repeated value through that local.',
      targetMemberName: null,
      ownerTypeDisplay: null,
      valueTypeDisplay: null,
      valueTypeSource: null,
    },
  };
}

function withNullBindingContextDiagnostic(
  issue: RuntimeBindingScopeIssue,
  source: NonNullable<SemanticTemplateDiagnosticRow['source']>,
): SemanticTemplateCursorDiagnosticRow {
  const definite = issue.certainty === RuntimeBindingScopeIssueCertainty.Definite;
  return {
    diagnosticKind: 'template-controller-null-binding-context',
    diagnosticAuthority: 'framework-runtime-behavior',
    frameworkErrorCode: null,
    severity: definite ? 'error' : 'warning',
    summary: definite
      ? 'Aurelia with receives null as its child binding context; ordinary scope lookup will throw before reaching the parent scope.'
      : 'Aurelia with can receive null as its child binding context; ordinary scope lookup will then throw before reaching the parent scope.',
    missingInput: 'with-binding-context:reachable-null',
    missingInputs: ['with-binding-context:reachable-null'],
    source,
    selectedMemberName: null,
    ownerTypeDisplay: issue.sourceType?.display ?? null,
    ownerTypeShapeKind: issue.sourceType?.shapeKind ?? null,
    ownerTypeOrigin: issue.sourceType?.origin ?? null,
    suggestion: {
      suggestionKind: 'guard-nullish-expression',
      actionKind: 'rewrite-expression',
      actionTarget: suggestionActionTarget('expression', source, null, issue.sourceType?.display ?? null),
      summary: 'Guard or narrow the value before entering with; unlike undefined, null is not replaced with an empty binding context.',
      targetMemberName: null,
      ownerTypeDisplay: issue.sourceType?.display ?? null,
      valueTypeDisplay: null,
      valueTypeSource: null,
    },
  };
}

export function routerIssueDiagnostic(
  issue: RouterIssueModel,
  source: NonNullable<SemanticTemplateDiagnosticRow['source']>,
): SemanticTemplateCursorDiagnosticRow {
  const repair = routerIssueDiagnosticRepairProjection(issue, source);
  return {
    diagnosticKind: 'router-framework-error',
    diagnosticAuthority: routerIssueDiagnosticAuthority(issue),
    frameworkErrorCode: issue.frameworkErrorCode,
    severity: issue.severity,
    summary: diagnosticSentence(issue.message),
    missingInput: repair?.missingInput ?? null,
    missingInputs: repair?.missingInputs ?? [],
    source,
    selectedMemberName: null,
    ownerTypeDisplay: null,
    ownerTypeShapeKind: null,
    ownerTypeOrigin: null,
    suggestion: repair?.suggestion ?? null,
  };
}

function repeatNonIterableDiagnostic(
  issue: RuntimeBindingScopeIssue,
  source: NonNullable<SemanticTemplateDiagnosticRow['source']>,
): SemanticTemplateCursorDiagnosticRow {
  return {
    diagnosticKind: 'runtime-binding-scope-framework-error',
    diagnosticAuthority: 'framework-error-code',
    frameworkErrorCode: issue.frameworkErrorCode,
    severity: issue.certainty === RuntimeBindingScopeIssueCertainty.Definite ? 'error' : 'warning',
    summary: diagnosticSentence(issue.message),
    missingInput: issue.frameworkErrorCode == null
      ? `runtime-repeat:${issue.issueKind}`
      : `runtime-repeat:${issue.frameworkErrorCode}`,
    missingInputs: [
      issue.frameworkErrorCode == null
        ? `runtime-repeat:${issue.issueKind}`
        : `runtime-repeat:${issue.frameworkErrorCode}`,
    ],
    source,
    selectedMemberName: null,
    ownerTypeDisplay: issue.sourceType?.display ?? null,
    ownerTypeShapeKind: issue.sourceType?.shapeKind ?? null,
    ownerTypeOrigin: issue.sourceType?.origin ?? null,
    suggestion: {
      suggestionKind: 'use-repeatable-source',
      actionKind: 'rewrite-expression',
      actionTarget: suggestionActionTarget('expression', source, null, issue.sourceType?.display ?? null),
      summary: 'Use an array, set, map, number, nullish guard, or a source with an app-registered repeatable handler.',
      targetMemberName: null,
      ownerTypeDisplay: issue.sourceType?.display ?? null,
      valueTypeDisplay: null,
      valueTypeSource: null,
    },
  };
}

export function bindingTargetAccessFrameworkErrorDiagnostic(
  targetAccess: RuntimeBindingTargetAccess,
  source: NonNullable<SemanticTemplateDiagnosticRow['source']>,
): SemanticTemplateCursorDiagnosticRow | null {
  if (targetAccess.frameworkErrorCode == null) {
    return null;
  }
  return {
    diagnosticKind: 'binding-target-access-framework-error',
    diagnosticAuthority: 'framework-error-code',
    frameworkErrorCode: targetAccess.frameworkErrorCode,
    severity: 'error',
    summary: targetAccess.diagnosticReason == null
      ? 'The runtime could not resolve a target observer for this binding target.'
      : diagnosticSentence(targetAccess.diagnosticReason),
    missingInput: `binding-target-access:${targetAccess.frameworkErrorCode}`,
    missingInputs: [`binding-target-access:${targetAccess.frameworkErrorCode}`],
    source,
    selectedMemberName: targetAccess.targetProperty,
    ownerTypeDisplay: targetAccess.targetType?.display ?? null,
    ownerTypeShapeKind: null,
    ownerTypeOrigin: targetAccess.targetType?.origin ?? null,
    suggestion: bindingTargetAccessFrameworkErrorSuggestion(targetAccess, source),
  };
}

function bindingTargetAccessFrameworkErrorSuggestion(
  targetAccess: RuntimeBindingTargetAccess,
  source: NonNullable<SemanticTemplateDiagnosticRow['source']>,
): SemanticTemplateCursorSuggestionRow | null {
  if (targetAccess.frameworkErrorCode !== RuntimeHtmlObservationFrameworkErrorCode.NodeObserverStrategyNotFound) {
    return null;
  }
  return {
    suggestionKind: 'configure-node-observer',
    actionKind: 'configure-observer',
    actionTarget: suggestionActionTarget(
      'observer-config',
      source,
      targetAccess.targetProperty,
      targetAccess.targetType?.display ?? null,
    ),
    summary:
      `Configure NodeObserverLocator.useConfig(...) for '${targetAccess.targetProperty}' or change the binding target to a framework-supported observable property/attribute.`,
    targetMemberName: targetAccess.targetProperty,
    ownerTypeDisplay: targetAccess.targetType?.display ?? null,
    valueTypeDisplay: targetAccess.propertyType?.display ?? null,
    valueTypeSource: 'binding-target',
  };
}

type BindingSourceAssignmentSuggestionPolicy = {
  readonly suggestionKind: SemanticTemplateCursorSuggestionRow['suggestionKind'];
  readonly actionKind: SemanticTemplateCursorSuggestionRow['actionKind'];
  readonly actionTarget: SemanticTemplateCursorSuggestionActionTargetRow;
  readonly summary: string;
  readonly valueTypeSource: SemanticTemplateCursorSuggestionValueTypeSource | null;
};

function bindingSourceAssignmentSuggestion(
  dataFlow: RuntimeBindingDataFlow,
  source: NonNullable<SemanticTemplateDiagnosticRow['source']>,
  ownerSource: SemanticSourceReference | null,
  reasonKinds: readonly RuntimeBindingDataFlowSourceAssignmentReasonKind[],
  runtimeNoop: boolean,
  frameworkManaged: boolean,
  valueTypeDisplay: string | null,
): BindingSourceAssignmentSuggestionPolicy {
  if (frameworkManaged) {
    return {
      suggestionKind: 'use-assignable-expression',
      actionKind: 'rewrite-expression',
      actionTarget: suggestionActionTarget('expression', source, dataFlow.sourceName, null),
      summary: 'Bind writeback to an app-owned writable member instead of Aurelia-managed contextual state.',
      valueTypeSource: null,
    };
  }
  if (runtimeNoop) {
    if (reasonKinds.includes(RuntimeBindingDataFlowSourceAssignmentReasonKind.NullishAssignment)) {
      return {
        suggestionKind: 'guard-nullish-expression',
        actionKind: 'rewrite-expression',
        actionTarget: suggestionActionTarget('expression', source, dataFlow.sourceName, null),
        summary: 'Initialize or guard the nullish owner before writing through the member or keyed assignment target.',
        valueTypeSource: null,
      };
    }
    return {
      suggestionKind: 'use-assignable-expression',
      actionKind: 'rewrite-expression',
      actionTarget: suggestionActionTarget('expression', source, dataFlow.sourceName, null),
      summary: 'Use an assignable Aurelia expression such as a scope, member, keyed, value-converter, or binding-behavior target.',
      valueTypeSource: null,
    };
  }

  if (bindingSourceAssignmentHasMissingMember(reasonKinds)) {
    return {
      suggestionKind: 'declare-assignable-member',
      actionKind: 'declare-member',
      actionTarget: bindingSourceAssignmentActionTarget(dataFlow, source, ownerSource, true),
      summary: 'Declare the assigned source on the view-model, state, or template scope type so TypeScript and Aurelia runtime assignment agree.',
      valueTypeSource: valueTypeDisplay == null ? null : 'assignment-target',
    };
  }

  if (bindingSourceAssignmentHasReadonlySource(reasonKinds)) {
    return {
      suggestionKind: 'make-source-writable',
      actionKind: 'change-member-mutability',
      actionTarget: bindingSourceAssignmentActionTarget(dataFlow, source, ownerSource, false),
      summary: 'Make the source member writable, add a setter, or bind writeback to a writable state slot.',
      valueTypeSource: valueTypeDisplay == null ? null : 'assignment-target',
    };
  }

  if (reasonKinds.includes(RuntimeBindingDataFlowSourceAssignmentReasonKind.TargetToSourceTypeMismatch)) {
    return {
      suggestionKind: 'align-assignment-type',
      actionKind: 'change-member-type',
      actionTarget: bindingSourceAssignmentActionTarget(dataFlow, source, ownerSource, false),
      summary: bindingSourceAssignmentTypeMismatchSummary(dataFlow),
      valueTypeSource: valueTypeDisplay == null ? null : 'assignment-target',
    };
  }

  return {
    suggestionKind: 'inspect-owner-type',
    actionKind: 'inspect-owner-type',
    actionTarget: bindingSourceAssignmentActionTarget(dataFlow, source, ownerSource, false),
    summary: 'Inspect the source and owner type before choosing whether app source, runtime policy, or semantic substrate should change.',
    valueTypeSource: valueTypeDisplay == null ? null : 'assignment-target',
  };
}

function bindingSourceAssignmentTypeMismatchSummary(
  dataFlow: RuntimeBindingDataFlow,
): string {
  switch (dataFlow.valueChannel?.channelKind) {
    case RuntimeBindingValueChannelKind.SelectSingleOptionValue:
      return 'Align the source member type with the single-select option domain; use model.bind for non-string domain values or type the source for the string/null value channel emitted by option value attributes.';
    case RuntimeBindingValueChannelKind.SelectMultipleOptionValues:
    case RuntimeBindingValueChannelKind.SelectDynamicOptionValue:
      return 'Align the source member type with the select observer collection domain; make option model/value types explicit when the selected values are not ordinary DOM strings.';
    case RuntimeBindingValueChannelKind.CheckedRadioValue:
      return 'Align the source member type with the radio model/value domain; use model.bind for non-string radio values or type the source for the string value channel emitted by value attributes.';
    case RuntimeBindingValueChannelKind.CheckedCollectionMembership:
      return 'Align the collection element type with the checked model/value domain so membership writeback is TypeScript-visible.';
    case RuntimeBindingValueChannelKind.CheckedMapKeyedBoolean:
      return 'Align the map key type with the checked model/value domain so keyed boolean writeback is TypeScript-visible.';
    case RuntimeBindingValueChannelKind.RawProperty:
      return bindingDataFlowTargetProperty(dataFlow) === 'value'
        ? 'Align the source member type with the target value property; native value observers commonly write strings even when the control visually represents another domain.'
        : 'Align the source member type with the value written by the target observer, or narrow the target value channel.';
    default:
      return 'Align the source member type with the value written by the target observer, or narrow the target value channel.';
  }
}

function bindingDataFlowTargetProperty(
  dataFlow: RuntimeBindingDataFlow,
): string | null {
  return dataFlow.targetAccess?.targetProperty
    ?? dataFlow.targetOperation?.targetProperty
    ?? null;
}

function bindingSourceAssignmentHasMissingMember(
  reasonKinds: readonly RuntimeBindingDataFlowSourceAssignmentReasonKind[],
): boolean {
  return reasonKinds.includes(RuntimeBindingDataFlowSourceAssignmentReasonKind.ScopeSlotMissingTypeCheckerMember)
    || reasonKinds.includes(RuntimeBindingDataFlowSourceAssignmentReasonKind.OwnerMemberNotProjected)
    || reasonKinds.includes(RuntimeBindingDataFlowSourceAssignmentReasonKind.SourceMemberDeclarationMissing);
}

function bindingSourceAssignmentHasReadonlySource(
  reasonKinds: readonly RuntimeBindingDataFlowSourceAssignmentReasonKind[],
): boolean {
  return reasonKinds.includes(RuntimeBindingDataFlowSourceAssignmentReasonKind.SourceMemberReadonly)
    || reasonKinds.includes(RuntimeBindingDataFlowSourceAssignmentReasonKind.SourceMemberGetterWithoutSetter);
}

function readOwnerType(
  store: KernelStore,
  productHandle: ProductHandle | null,
) {
  return productHandle == null
    ? null
    : store.productDetails.read(TypeSystemProductDetails.TypeShape, productHandle);
}

function memberOwnerTypeActionSource(
  memberOwnerType: SemanticTemplateCursorInfoResult['memberOwnerType'],
): SemanticTemplateCursorDiagnosticRow['source'] {
  if (memberOwnerType?.source?.role === 'type'
    || memberOwnerType?.shapeKind === CheckerTypeShapeKind.Any
    || memberOwnerType?.shapeKind === CheckerTypeShapeKind.Unknown) {
    return memberOwnerType.source ?? memberOwnerType.declarationSource ?? null;
  }
  if (isExternalDependencySourceReference(memberOwnerType?.declarationSource ?? null)) {
    return memberOwnerType?.source ?? memberOwnerType?.declarationSource ?? null;
  }
  return memberOwnerType?.declarationSource ?? memberOwnerType?.source ?? null;
}

function missingOwnerTypeDiagnostic(
  store: KernelStore,
  missingInputs: readonly string[],
  source: SemanticTemplateCursorDiagnosticRow['source'],
  selectedMemberName: string,
  memberOwnerType: SemanticTemplateCursorInfoResult['memberOwnerType'],
  memberOwnerTypeOpenSubject: CheckerExpressionTypeOpenSubject | null,
  expectedValueTypeDisplay: string | null,
  expectedValueTypeSource: SemanticTemplateCursorSuggestionValueTypeSource | null,
): readonly SemanticTemplateCursorDiagnosticRow[] {
  const missingInput = expressionMemberOwnerTypeMissingInput(missingInputs);
  if (missingInput == null) {
    return [];
  }
  const missingScopeSlot = missingInput === 'expression-member-owner-type:missing-slot-type';
  const subjectTarget = missingOwnerSubjectActionTarget(store, memberOwnerTypeOpenSubject);
  const actionTarget = missingScopeSlot && subjectTarget != null
    ? subjectTarget
    : missingScopeSlot
      ? suggestionActionTarget('scope-slot', source, selectedMemberName, null)
      : ownerTypeOrExpressionActionTarget(memberOwnerType, source, selectedMemberName);
  return [weakOwnerDiagnostic(
    missingInput,
    expressionMemberOwnerTypeMissingSummary(missingInput),
    source,
    selectedMemberName,
    memberOwnerType,
    {
      suggestionKind: missingScopeSlot ? 'declare-scope-slot-type' : 'inspect-owner-type',
      actionKind: missingScopeSlot ? 'declare-scope-slot' : 'inspect-owner-type',
      actionTarget,
      summary: missingScopeSlot
        ? 'Declare or infer the template scope slot type so member access can be checked and navigated.'
        : 'Check whether the member owner expression can be typed by the current template scope and TypeChecker project.',
      targetMemberName: selectedMemberName,
      ownerTypeDisplay: memberOwnerType?.display ?? null,
      valueTypeDisplay: expectedValueTypeDisplay,
      valueTypeSource: expectedValueTypeDisplay == null ? null : expectedValueTypeSource,
    },
  )];
}

function indexSignatureOwnerDiagnostic(
  source: SemanticTemplateCursorDiagnosticRow['source'],
  selectedMemberName: string,
  selectedMember: SemanticTemplateCursorMemberRow,
  memberOwnerType: SemanticTemplateCursorInfoResult['memberOwnerType'],
): SemanticTemplateCursorDiagnosticRow {
  return weakOwnerDiagnostic(
    'expression-member-owner-type:index-signature-only',
    'Member access is backed by an index signature, so completion cannot enumerate concrete property names.',
    source,
    selectedMemberName,
    memberOwnerType,
    {
      suggestionKind: 'declare-explicit-member',
      actionKind: 'declare-member',
      actionTarget: ownerTypeOrExpressionActionTarget(memberOwnerType, source, selectedMemberName),
      summary: 'Declare a typed property on the owner type, or replace the broad index-signature record with an interface that includes this member.',
      targetMemberName: selectedMemberName,
      ownerTypeDisplay: memberOwnerType?.display ?? null,
      valueTypeDisplay: selectedMember.typeDisplay,
      valueTypeSource: selectedMember.typeDisplay == null ? null : 'selected-member',
    },
  );
}

function anyOwnerDiagnostic(
  source: SemanticTemplateCursorDiagnosticRow['source'],
  selectedMemberName: string,
  memberOwnerType: SemanticTemplateCursorInfoResult['memberOwnerType'],
  expectedValueTypeDisplay: string | null,
  expectedValueTypeSource: SemanticTemplateCursorSuggestionValueTypeSource | null,
): SemanticTemplateCursorDiagnosticRow {
  return weakOwnerDiagnostic(
    'expression-member-owner-type:any',
    'Member access is backed by any, so the runtime can evaluate it but semantic tooling cannot prove the member surface.',
    source,
    selectedMemberName,
    memberOwnerType,
    {
      suggestionKind: 'replace-any-owner',
      actionKind: 'replace-owner-type',
      actionTarget: ownerTypeOrExpressionActionTarget(memberOwnerType, source, selectedMemberName),
      summary: 'Replace the any-typed owner with a named interface or class so template tooling can project members.',
      targetMemberName: selectedMemberName,
      ownerTypeDisplay: memberOwnerType?.display ?? null,
      valueTypeDisplay: expectedValueTypeDisplay,
      valueTypeSource: expectedValueTypeDisplay == null ? null : expectedValueTypeSource,
    },
  );
}

function emptyOwnerDiagnostic(
  source: SemanticTemplateCursorDiagnosticRow['source'],
  selectedMemberName: string,
  memberOwnerType: SemanticTemplateCursorInfoResult['memberOwnerType'],
  expectedValueTypeDisplay: string | null,
  expectedValueTypeSource: SemanticTemplateCursorSuggestionValueTypeSource | null,
): SemanticTemplateCursorDiagnosticRow {
  return weakOwnerDiagnostic(
    'expression-member-owner-type:no-members',
    'The owner type has no projected members at this cursor, so the selected member cannot be validated or navigated.',
    source,
    selectedMemberName,
    memberOwnerType,
    {
      suggestionKind: 'inspect-owner-type',
      actionKind: 'inspect-owner-type',
      actionTarget: ownerTypeOrExpressionActionTarget(memberOwnerType, source, selectedMemberName),
      summary: 'Check whether the owner expression has the intended declared type and whether that type is visible to the TypeChecker.',
      targetMemberName: selectedMemberName,
      ownerTypeDisplay: memberOwnerType?.display ?? null,
      valueTypeDisplay: expectedValueTypeDisplay,
      valueTypeSource: expectedValueTypeDisplay == null ? null : expectedValueTypeSource,
    },
  );
}

/** A quoted key is a read-site advisory, not a declaration or rename target. */
export function missingLiteralMemberDiagnostic(
  name: string,
  owner: CheckerTypeReference,
): SemanticTemplateCursorDiagnosticRow {
  return {
    ...missingMemberDiagnostic(null, name, owner.shapeKind, null, null, null),
    summary: `Key ${JSON.stringify(name)} is not projected on the owner type. Check the property name and the type of the receiver.`,
    ownerTypeDisplay: owner.display,
    ownerTypeOrigin: owner.origin,
    suggestion: null,
  };
}

function missingMemberDiagnostic(
  source: SemanticTemplateCursorDiagnosticRow['source'],
  selectedMemberName: string,
  ownerTypeShapeKind: CheckerTypeShapeKind,
  memberOwnerType: SemanticTemplateCursorInfoResult['memberOwnerType'],
  expectedValueTypeDisplay: string | null,
  expectedValueTypeSource: SemanticTemplateCursorSuggestionValueTypeSource | null,
): SemanticTemplateCursorDiagnosticRow {
  const declareMember = missingMemberCanBeDeclared(ownerTypeShapeKind);
  return {
    diagnosticKind: 'missing-expression-member',
    diagnosticAuthority: 'semantic-authoring-policy',
    frameworkErrorCode: null,
    severity: 'warning',
    summary: `Member "${selectedMemberName}" is not projected on the owner type, so semantic tooling cannot validate or navigate it.`,
    missingInput: 'expression-member:selected-member-missing',
    missingInputs: ['expression-member:selected-member-missing'],
    source,
    selectedMemberName,
    ownerTypeDisplay: memberOwnerType?.display ?? null,
    ownerTypeShapeKind: memberOwnerType?.shapeKind ?? ownerTypeShapeKind,
    ownerTypeOrigin: memberOwnerType?.origin ?? null,
    suggestion: {
      suggestionKind: declareMember ? 'declare-explicit-member' : 'inspect-owner-type',
      actionKind: declareMember ? 'declare-member' : 'inspect-owner-type',
      actionTarget: ownerTypeOrExpressionActionTarget(memberOwnerType, source, selectedMemberName),
      summary: declareMember
        ? 'Declare this member on the owner type, or change the expression so it targets the type that actually owns the member.'
        : 'Inspect the owner expression type; the member may belong on a callback return type, model type, or different expression.',
      targetMemberName: selectedMemberName,
      ownerTypeDisplay: memberOwnerType?.display ?? null,
      valueTypeDisplay: expectedValueTypeDisplay,
      valueTypeSource: expectedValueTypeDisplay == null ? null : expectedValueTypeSource,
    },
  };
}

function missingMemberCanBeDeclared(ownerTypeShapeKind: CheckerTypeShapeKind): boolean {
  switch (ownerTypeShapeKind) {
    case CheckerTypeShapeKind.Class:
    case CheckerTypeShapeKind.Interface:
    case CheckerTypeShapeKind.Object:
      return true;
    default:
      return false;
  }
}

function noMembersOwnerTypeIsWeak(ownerTypeShapeKind: CheckerTypeShapeKind): boolean {
  switch (ownerTypeShapeKind) {
    case CheckerTypeShapeKind.Any:
    case CheckerTypeShapeKind.Unknown:
    case CheckerTypeShapeKind.TypeParameter:
    case CheckerTypeShapeKind.Unclassified:
      return true;
    default:
      return false;
  }
}

function bindingSourceAssignmentSummary(
  dataFlow: RuntimeBindingDataFlow,
  runtimeNoop: boolean,
  frameworkManaged: boolean,
): string {
  return dataFlow.sourceAssignmentReason
    ?? (frameworkManaged
      ? 'The binding source is framework-managed contextual state and is not an author-owned assignment target.'
      : runtimeNoop
      ? 'Aurelia runtime assignment does not update the binding source for this expression shape.'
      : 'Binding assignment is accepted by Aurelia runtime semantics, but TypeScript cannot prove the source write.');
}

function bindingSourceAssignmentActionTarget(
  dataFlow: RuntimeBindingDataFlow,
  source: NonNullable<SemanticTemplateDiagnosticRow['source']>,
  ownerSource: SemanticSourceReference | null,
  preferScopeSlot: boolean,
): SemanticTemplateCursorSuggestionActionTargetRow {
  if (ownerSource == null && preferScopeSlot) {
    return suggestionActionTarget('scope-slot', source, dataFlow.sourceName, null);
  }
  return suggestionActionTarget(
    'owner-type',
    ownerSource,
    dataFlow.sourceName,
    dataFlow.sourceAssignmentTargetType?.display ?? dataFlow.sourceType?.display ?? null,
  );
}

function expressionMemberOwnerTypeMissingInput(
  missingInputs: readonly string[],
): string | null {
  return missingInputs.find((missingInput) =>
    missingInput.startsWith('expression-member-owner-type:')
  ) ?? null;
}

function expressionMemberOwnerTypeMissingSummary(
  missingInput: string,
): string {
  if (missingInput === 'expression-member-owner-type:missing-slot-type') {
    return 'The member owner comes from a template scope slot whose TypeScript type is not available, so the selected member cannot be validated or navigated.';
  }
  return 'The member owner expression could not be typed, so the selected member cannot be validated or navigated.';
}

function missingOwnerSubjectActionTarget(
  store: KernelStore,
  subject: CheckerExpressionTypeOpenSubject | null,
): SemanticTemplateCursorSuggestionActionTargetRow | null {
  if (subject?.subjectKind !== 'scope-slot') {
    return null;
  }
  return suggestionActionTarget(
    'scope-slot',
    describeAddress(store, subject.sourceAddressHandle),
    subject.name,
    subject.typeReference?.display ?? null,
  );
}

function weakOwnerDiagnostic(
  missingInput: string,
  summary: string,
  source: SemanticTemplateCursorDiagnosticRow['source'],
  selectedMemberName: string,
  memberOwnerType: SemanticTemplateCursorInfoResult['memberOwnerType'],
  suggestion: NonNullable<SemanticTemplateCursorDiagnosticRow['suggestion']>,
): SemanticTemplateCursorDiagnosticRow {
  return {
    diagnosticKind: 'weak-expression-member-owner',
    diagnosticAuthority: 'semantic-authoring-policy',
    frameworkErrorCode: null,
    severity: 'information',
    summary,
    missingInput,
    missingInputs: [missingInput],
    source,
    selectedMemberName,
    ownerTypeDisplay: memberOwnerType?.display ?? null,
    ownerTypeShapeKind: memberOwnerType?.shapeKind ?? null,
    ownerTypeOrigin: memberOwnerType?.origin ?? null,
    suggestion,
  };
}

function ownerTypeOrExpressionActionTarget(
  memberOwnerType: SemanticTemplateCursorInfoResult['memberOwnerType'],
  expressionSource: SemanticSourceReference | null,
  memberName: string | null,
): SemanticTemplateCursorSuggestionActionTargetRow {
  const ownerSource = memberOwnerTypeActionSource(memberOwnerType);
  return ownerSource == null
    ? suggestionActionTarget('expression', expressionSource, memberName, memberOwnerType?.display ?? null)
    : suggestionActionTarget('owner-type', ownerSource, memberName, memberOwnerType?.display ?? null);
}

function frameworkCapabilityDemandLabel(demand: FrameworkCapabilityDemand): string {
  switch (demand.demandKind) {
    case FrameworkCapabilityDemandKind.RuntimeHtmlDefaultBindingSyntax:
      return 'Aurelia default attribute binding syntax';
    case FrameworkCapabilityDemandKind.RuntimeHtmlShortHandBindingSyntax:
      return 'Aurelia shorthand binding syntax';
    case FrameworkCapabilityDemandKind.RuntimeHtmlDefaultBindingLanguage:
      return 'Aurelia default binding commands';
    case FrameworkCapabilityDemandKind.RuntimeHtmlDefaultResources:
      return 'Aurelia runtime-html default resources';
    case FrameworkCapabilityDemandKind.I18nDefaultResources:
      return 'Aurelia i18n default resources';
    case FrameworkCapabilityDemandKind.I18nTranslationSyntax:
      return 'Aurelia i18n translation syntax';
    case FrameworkCapabilityDemandKind.ValidationHtmlDefaultResources:
      return 'Aurelia validation-html default resources';
    case FrameworkCapabilityDemandKind.ValidationServiceResolvers:
      return 'Aurelia validation service resolvers';
    case FrameworkCapabilityDemandKind.RouterDefaultResources:
      return 'Aurelia router default resources';
    case FrameworkCapabilityDemandKind.UiVirtualizationDefaultResources:
      return 'Aurelia UI virtualization default resources';
    case FrameworkCapabilityDemandKind.StateDefaultResources:
      return 'Aurelia state default resources';
    case FrameworkCapabilityDemandKind.StateBindingSyntax:
      return 'Aurelia state binding syntax';
    case FrameworkCapabilityDemandKind.DialogServiceResolvers:
      return 'Aurelia dialog service resolvers';
  }
}

function frameworkCapabilityDemandSiteLabel(demand: FrameworkCapabilityDemand): string {
  switch (demand.siteKind) {
    case FrameworkCapabilityDemandSiteKind.TemplateElement:
      return 'Element';
    case FrameworkCapabilityDemandSiteKind.TemplateAttribute:
      return 'Attribute';
    case FrameworkCapabilityDemandSiteKind.TemplateValueConverter:
      return 'Value converter';
    case FrameworkCapabilityDemandSiteKind.TemplateBindingBehavior:
      return 'Binding behavior';
    case FrameworkCapabilityDemandSiteKind.SourceServiceApi:
      return 'Source service API';
  }
}

function frameworkCapabilityRegistrationSuggestion(
  demand: FrameworkCapabilityDemand,
  moduleName: string | null,
): string {
  const registrationNames = demand.requiredRegistrationKinds.map(traceNameForFrameworkRegistrationKind);
  const registrationName = registrationNames.length === 0
    ? 'a provider for this capability'
    : registrationNames.join(' or ');
  switch (demand.demandKind) {
    case FrameworkCapabilityDemandKind.RuntimeHtmlShortHandBindingSyntax:
      return moduleName == null
        ? 'Register ShortHandBindingSyntax with the app container.'
        : `Register ShortHandBindingSyntax from ${moduleName} with the app container.`;
    case FrameworkCapabilityDemandKind.RuntimeHtmlDefaultBindingSyntax:
    case FrameworkCapabilityDemandKind.RuntimeHtmlDefaultBindingLanguage:
    case FrameworkCapabilityDemandKind.RuntimeHtmlDefaultResources:
    case FrameworkCapabilityDemandKind.I18nDefaultResources:
    case FrameworkCapabilityDemandKind.I18nTranslationSyntax:
    case FrameworkCapabilityDemandKind.ValidationHtmlDefaultResources:
    case FrameworkCapabilityDemandKind.ValidationServiceResolvers:
    case FrameworkCapabilityDemandKind.RouterDefaultResources:
    case FrameworkCapabilityDemandKind.UiVirtualizationDefaultResources:
    case FrameworkCapabilityDemandKind.DialogServiceResolvers:
      return moduleName == null
        ? `Register ${registrationName} with the app container.`
        : `Register ${registrationName} from ${moduleName} with the app container.`;
    case FrameworkCapabilityDemandKind.StateDefaultResources:
    case FrameworkCapabilityDemandKind.StateBindingSyntax:
      return moduleName == null
        ? 'Initialize StateDefaultConfiguration with app state, then register the returned configuration with the app container.'
        : `Initialize StateDefaultConfiguration from ${moduleName} with app state, then register the returned configuration with the app container.`;
  }
}

function frameworkCapabilityConfigurationSuggestion(
  demand: FrameworkCapabilityDemand,
): string {
  switch (demand.demandKind) {
    case FrameworkCapabilityDemandKind.I18nTranslationSyntax:
      return `Include "${demand.authoredName.replace(/\.bind$/u, '')}" in I18nConfiguration.translationAttributeAliases.`;
    case FrameworkCapabilityDemandKind.ValidationHtmlDefaultResources:
      if (demand.authoredName === 'validation-errors.bind' || demand.authoredName === 'validation-errors') {
        return 'Enable ValidationHtmlConfiguration.UseSubscriberCustomAttribute.';
      }
      if (demand.authoredName === 'validation-container') {
        return 'Provide a non-empty ValidationHtmlConfiguration.SubscriberCustomElementTemplate.';
      }
      return 'Enable the demanded validation-html resource in ValidationHtmlConfiguration.';
    default:
      return `Change the admitted framework configuration so it includes "${demand.authoredName}".`;
  }
}

function templateCompilerDiagnosticSentence(message: string): string {
  const detail = message.trim()
    .replace(/^Template compilation error:\s*/u, '')
    .replace(/^Template compilation error in\s+/u, 'In ');
  return diagnosticSentence(detail.length === 0
    ? detail
    : `${detail[0]!.toUpperCase()}${detail.slice(1)}`);
}

function diagnosticSentence(message: string): string {
  const trimmed = message.trim();
  if (trimmed.length === 0) {
    return 'The diagnostic producer did not provide a message.';
  }
  const withoutTrailingPeriods = trimmed.replace(/\.+$/u, '');
  return /[!?]$/u.test(withoutTrailingPeriods)
    ? withoutTrailingPeriods
    : `${withoutTrailingPeriods}.`;
}

function suggestionActionTarget(
  targetKind: SemanticTemplateCursorSuggestionActionTargetRow['targetKind'],
  source: SemanticSourceReference | null,
  memberName: string | null,
  typeDisplay: string | null,
): SemanticTemplateCursorSuggestionActionTargetRow {
  return {
    targetKind,
    source,
    memberName,
    typeDisplay,
  };
}
