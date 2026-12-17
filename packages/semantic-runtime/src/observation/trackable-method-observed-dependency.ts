import ts from 'typescript';

import type { BindingContextSlot } from '../configuration/scope.js';
import type {
  CallMemberExpression,
  CallScopeExpression,
  ExpressionAstNode,
} from '../expression/ast.js';
import { aureliaArrayMethodSemanticsFor } from '../expression/array-method-semantics.js';
import {
  SourceFileRef,
  sourceSpanFromBounds,
  type SourceSpan,
} from '../expression/source-span.js';
import type { KernelStore } from '../kernel/store.js';
import type { KernelPublicationContext } from '../kernel/publication.js';
import {
  CheckerExpressionTypeEvaluationResultKind,
} from '../type-system/expression-type-evaluation.js';
import type {
  CheckerExpressionTypeEvaluationContext,
} from '../type-system/expression-type-context.js';
import type { CheckerExpressionTypeEvaluator } from '../type-system/expression-type-evaluator.js';
import {
  readCheckerTypeShape,
} from '../type-system/checker-type-shape-access.js';
import { readOrProjectCheckerTypeMembersInProjection } from '../type-system/checker-type-member-surface.js';
import { TypeSystemHotDetails } from '../type-system/product-details.js';
import type {
  CheckerTypeMember,
  CheckerTypeShape,
} from '../type-system/type-shape.js';
import {
  ComputedObservationDependencyMode,
} from './computed-observation.js';
import type { ComputedDependencyKeyRead } from './computed-dependency-config.js';
import {
  ProxyObservable,
} from './proxy-observable-dependency.js';
import {
  observedDependencyWithMemberSourceForCheckerType,
} from './observed-dependency-member-source.js';
import type { RuntimeObservedDependencyDraft } from './runtime-observed-dependency-draft.js';
import { ensureSourceFileAddressForCheckerNode } from '../type-system/declaration-source.js';
import {
  readTrackableMethodDependency,
  type ObservationImportVeto,
  sourceObservedAccessEffectsForTrackableDependencyKey,
} from './trackable-method-dependency-recognition.js';
import type { RuntimeTemplateArrayMethodPolicy } from '../runtime-expression/template-access-use-collector.js';
import type { RuntimeSourceObservedAccessSeedEffectDraft } from '../runtime-expression/source-observed-access-effect.js';

export interface RuntimeTrackableMethodObservedDependencyRequest {
  /** Checker expression request that owns source expression, runtime Scope, source address, and evaluator mode. */
  readonly checkerContext: CheckerExpressionTypeEvaluationContext;
  readonly store: KernelStore;
  readonly publication: KernelPublicationContext;
  readonly evaluator: CheckerExpressionTypeEvaluator;
  readonly canUseRuntimeArrayMethod: RuntimeTemplateArrayMethodPolicy | null;
  readonly observationImportVeto?: ObservationImportVeto;
}

/** One trackable method execution together with the exact template invocation that admits it. */
export interface RuntimeTrackableMethodObservedDependencyDraft {
  readonly declaration: ts.MethodDeclaration;
  readonly effects: readonly RuntimeSourceObservedAccessSeedEffectDraft[];
  readonly invocationSourceSpan: SourceSpan;
  readonly methodName: string;
}

interface RuntimeTrackableMethodDependencyDraft {
  readonly declaration: ts.MethodDeclaration;
  readonly effects: readonly RuntimeSourceObservedAccessSeedEffectDraft[];
}

/**
 * Collect dependencies that Aurelia adds when an observed template expression invokes a trackable source method.
 *
 * Ordinary expression reads stay in `connectable-observed-dependency.ts`; this pass adds method-declaration execution
 * dependencies for `@computed`/`@astTrack` methods only. Undecorated source-method bodies are not proxy-observed by
 * `astEvaluate`; model them as ordinary method calls plus their argument/receiver reads, not hidden body subscriptions.
 */
export function collectRuntimeTrackableMethodObservedDependencyDrafts(
  request: RuntimeTrackableMethodObservedDependencyRequest,
): readonly RuntimeTrackableMethodObservedDependencyDraft[] {
  const collector = new RuntimeTrackableMethodObservedDependencyCollector(request);
  collector.visit(request.checkerContext.expression);
  return collector.read();
}

class RuntimeTrackableMethodObservedDependencyCollector {
  private readonly rows: RuntimeTrackableMethodObservedDependencyDraft[] = [];

  constructor(private readonly request: RuntimeTrackableMethodObservedDependencyRequest) {}

  read(): readonly RuntimeTrackableMethodObservedDependencyDraft[] {
    return [...this.rows];
  }

  visit(expression: ExpressionAstNode | null): void {
    if (expression == null) {
      return;
    }
    switch (expression.$kind) {
      case 'CallScope':
        this.recordCallScope(expression);
        expression.args.forEach((arg) => this.visit(arg));
        return;
      case 'CallMember':
        this.recordCallMember(expression);
        this.visit(expression.object);
        expression.args.forEach((arg) => this.visitCallMemberArgument(expression, arg));
        return;
      case 'CallFunction':
        this.visit(expression.func);
        expression.args.forEach((arg) => this.visit(arg));
        return;
      case 'AccessMember':
      case 'AccessKeyed':
        this.visit(expression.object);
        if (expression.$kind === 'AccessKeyed') {
          this.visit(expression.key);
        }
        return;
      case 'Paren':
      case 'Unary':
        this.visit(expression.expression);
        return;
      case 'BindingBehavior':
        this.visit(expression.expression);
        return;
      case 'ValueConverter':
        this.visit(expression.expression);
        expression.args.forEach((arg) => this.visit(arg));
        return;
      case 'Assign':
        this.visit(expression.target);
        this.visit(expression.value);
        return;
      case 'Conditional':
        this.visit(expression.condition);
        this.visit(expression.yes);
        this.visit(expression.no);
        return;
      case 'Binary':
        this.visit(expression.left);
        this.visit(expression.right);
        return;
      case 'ArrayLiteral':
        expression.elements.forEach((element) => this.visit(element));
        return;
      case 'ObjectLiteral':
        expression.values.forEach((value) => this.visit(value));
        return;
      case 'Template':
      case 'Interpolation':
        expression.expressions.forEach((part) => this.visit(part));
        return;
      case 'TaggedTemplate':
        this.visit(expression.func);
        expression.expressions.forEach((part) => this.visit(part));
        return;
      case 'New':
        this.visit(expression.func);
        expression.args.forEach((arg) => this.visit(arg));
        return;
      case 'ForOfStatement':
        this.visit(expression.iterable);
        return;
      case 'DestructuringAssignment':
        this.visit(expression.source);
        return;
      case 'BindingPatternDefault':
        this.visit(expression.default);
        return;
      case 'AccessScope':
      case 'AccessGlobal':
      case 'AccessThis':
      case 'AccessBoundary':
      case 'ArrowFunction':
      case 'BindingIdentifier':
      case 'BindingPatternHole':
      case 'CallGlobal':
      case 'Custom':
      case 'Identifier':
      case 'PrimitiveLiteral':
      case 'ArrayBindingPattern':
      case 'ObjectBindingPattern':
        return;
    }
    const exhaustive: never = expression;
    return exhaustive;
  }

  private recordCallScope(expression: CallScopeExpression): void {
    const lookup = this.request.checkerContext.scope.locate(expression.name.name, expression.ancestor);
    const slotMember = checkerTypeMemberForSlot(this.request.publication, lookup.slot);
    if (slotMember != null && this.recordTrackableTypeMember(slotMember, expression, expression.name.name)) {
      return;
    }
    const ownerType = readCheckerTypeShape(this.request.publication, lookup.context?.contextType ?? null);
    this.recordTrackableMember(ownerType, expression.name.name, expression);
  }

  private visitCallMemberArgument(
    call: CallMemberExpression,
    argument: ExpressionAstNode,
  ): void {
    const semantics = aureliaArrayMethodSemanticsFor(call.name.name);
    const synchronous = argument.$kind === 'ArrowFunction'
      && semantics?.callbackParameterShape != null
      && (this.request.canUseRuntimeArrayMethod?.(
        call,
        this.request.checkerContext.expression,
      ) ?? true);
    this.visit(synchronous && argument.$kind === 'ArrowFunction'
      ? argument.body
      : argument);
  }

  private recordCallMember(expression: CallMemberExpression): void {
    const ownerEvaluation = this.request.evaluator.evaluate(this.request.checkerContext.child(
      expression.object,
      `trackable-owner:${expression.span.start}`,
    ));
    const ownerType = ownerEvaluation.kind === CheckerExpressionTypeEvaluationResultKind.Type
      ? ownerEvaluation.typeShape
      : null;
    this.recordCallableMember(ownerType, expression);
  }

  private recordCallableMember(
    ownerType: CheckerTypeShape | null,
    expression: CallMemberExpression,
  ): void {
    const member = ownerType == null
      ? null
      : readOrProjectCheckerTypeMembersInProjection(
        this.request.evaluator.projector,
        ownerType,
        ownerType.productHandle ?? `${this.request.checkerContext.localKey}:trackable-method-owner`,
      ).find((candidate) => candidate.name === expression.name.name) ?? null;
    if (member == null) {
      return;
    }
    const trackableDependency = trackableDependenciesForMember(
      this.request.store,
      this.request.publication,
      member,
      this.request.observationImportVeto,
    );
    if (trackableDependency != null) {
      this.add(trackableDependency, expression, expression.name.name);
    }
  }

  private recordTrackableMember(
    ownerType: CheckerTypeShape | null,
    methodName: string,
    invocation: CallScopeExpression,
  ): void {
    const member = ownerType == null
      ? null
      : readOrProjectCheckerTypeMembersInProjection(
        this.request.evaluator.projector,
        ownerType,
        ownerType.productHandle ?? `${this.request.checkerContext.localKey}:trackable-method-owner`,
      ).find((candidate) => candidate.name === methodName) ?? null;
    if (member != null) {
      this.recordTrackableTypeMember(member, invocation, methodName);
    }
  }

  private recordTrackableTypeMember(
    member: CheckerTypeMember,
    invocation: CallScopeExpression | CallMemberExpression,
    methodName: string,
  ): boolean {
    const dependency = trackableDependenciesForMember(
      this.request.store,
      this.request.publication,
      member,
      this.request.observationImportVeto,
    );
    if (dependency != null) {
      this.add(dependency, invocation, methodName);
    }
    return dependency != null;
  }

  private add(
    dependency: RuntimeTrackableMethodDependencyDraft,
    invocation: CallScopeExpression | CallMemberExpression,
    methodName: string,
  ): void {
    this.rows.push({
      declaration: dependency.declaration,
      effects: dependency.effects,
      invocationSourceSpan: invocation.span,
      methodName,
    });
  }
}

function checkerTypeMemberForSlot(
  publication: KernelPublicationContext,
  slot: BindingContextSlot | null,
): CheckerTypeMember | null {
  if (slot?.targetTypeMemberHandle == null) {
    return null;
  }
  return publication.readHotDetail(TypeSystemHotDetails.TypeMember, slot.targetTypeMemberHandle) ?? null;
}

function trackableDependenciesForMember(
  store: KernelStore,
  publication: KernelPublicationContext,
  member: CheckerTypeMember,
  veto: ObservationImportVeto | undefined,
): RuntimeTrackableMethodDependencyDraft | null {
  const carrier = member.carrier;
  if (carrier == null) {
    return null;
  }
  const method = carrier.declarations.find(ts.isMethodDeclaration) ?? null;
  if (method == null) {
    return null;
  }
  const dependency = readTrackableMethodDependency(method, carrier.checker, veto);
  if (dependency == null || dependency === 'unverified-provider' || dependency.dependencyMode === ComputedObservationDependencyMode.Disabled) {
    return null;
  }
  if (dependency.dependencyMode === ComputedObservationDependencyMode.ProxyAutoTrack) {
    return {
      declaration: method,
      effects: methodBodyProxyEffects(store, publication, method, carrier.checker, veto),
    };
  }
  const sourceFileAddressHandle = ensureSourceFileAddressForCheckerNode(
    publication,
    carrier.checker,
    method.getSourceFile(),
  ).handle;
  const receiverType = member.ownerType.productHandle == null
    ? null
    : readCheckerTypeShape(publication, member.ownerType)?.carrier?.type ?? null;
  return {
    declaration: method,
    effects: [
      ...dependency.dependencyKeyReads.flatMap((key) => trackableDependencyKeyEffects(
        publication,
        carrier.checker,
        receiverType,
        sourceFileAddressHandle,
        method,
        key,
      )),
      ...dependency.dependencyFunctions.flatMap((fn) =>
        ProxyObservable.collectObservedAccessEffectDrafts(
          fn,
          ProxyObservable.typeContextForChecker(carrier.checker, store, publication, veto),
        )
      ),
    ],
  };
}

function methodBodyProxyEffects(
  store: KernelStore,
  publication: KernelPublicationContext,
  method: ts.MethodDeclaration,
  checker: ts.TypeChecker,
  veto: ObservationImportVeto | undefined,
): readonly RuntimeSourceObservedAccessSeedEffectDraft[] {
  return ProxyObservable.collectObservedAccessEffectDrafts(
    method,
    ProxyObservable.typeContextForChecker(checker, store, publication, veto),
    {
      rootNames: ['this'],
      parameterRootNames: true,
    },
  );
}

function trackableDependencyKeyEffects(
  publication: KernelPublicationContext,
  checker: ts.TypeChecker,
  receiverType: ts.Type | null,
  sourceFileAddressHandle: ReturnType<typeof ensureSourceFileAddressForCheckerNode>['handle'],
  method: ts.MethodDeclaration,
  dependency: ComputedDependencyKeyRead,
): readonly RuntimeSourceObservedAccessSeedEffectDraft[] {
  const sourceFile = method.getSourceFile();
  const start = dependency.start ?? method.getStart(sourceFile);
  const end = dependency.end ?? method.end;
  const sourceText = sourceFile.text.slice(start, end);
  const quoted = sourceText.startsWith("'") || sourceText.startsWith('"') || sourceText.startsWith('`');
  const baseSpan = sourceSpanFromBounds(
    start + (quoted ? 1 : 0),
    end - (quoted ? 1 : 0),
    new SourceFileRef(sourceFileAddressHandle, sourceFile.fileName),
  );
  return sourceObservedAccessEffectsForTrackableDependencyKey({
    dependency,
    baseSpan,
    projectDependency: (draft) => ({
      ...trackableReceiverDependencyDraft(publication, checker, receiverType, draft),
      sourceFileAddressHandle,
    }),
  });
}

function trackableReceiverDependencyDraft<TDraft extends RuntimeObservedDependencyDraft>(
  publication: KernelPublicationContext,
  checker: ts.TypeChecker,
  receiverType: ts.Type | null,
  draft: TDraft,
): TDraft {
  return observedDependencyWithMemberSourceForCheckerType(
    publication,
    checker,
    receiverType,
    draft,
  );
}
