import ts from 'typescript';

import { auLink } from '../kernel/au-link.js';
import type { AddressHandle } from '../kernel/handles.js';
import type { KernelStore } from '../kernel/store.js';
import type { KernelPublicationContext } from '../kernel/publication.js';
import {
  ComputedObservationDependencyMode,
} from './computed-observation.js';
import type { ComputedDependencyKeyRead } from './computed-dependency-config.js';
import {
  readImportedExportName,
  readSourceImportBindings,
  type SourceImportBindings,
} from '../evaluation/import-bindings.js';
import {
  isNestedExecutionBoundary,
  TypeScriptAccessMode,
  typescriptAccessModeForExpression,
  unwrapExpression,
} from '../evaluation/ts-syntax.js';
import { RuntimeObservedDependencyKind } from './runtime-observed-dependency.js';
import {
  RuntimeProxyCollectionMethodSet,
  RuntimeProxyCollectionReceiverKind,
  runtimeProxyCollectionCallbackObservationPolicy,
  runtimeProxyCollectionReceiverCanUseMethod,
  runtimeProxyInterceptedCollectionMethods,
  runtimeProxyIteratorMethodName,
  runtimeProxyObservedCollectionMethods,
  runtimeProxyWrappedCallResultMethods,
} from './runtime-collection-method-semantics.js';
import {
  checkerArrayOrTupleType,
  checkerBaseTypes,
  checkerCollectionSymbolName,
  checkerNullishType,
} from '../type-system/checker-related-types.js';
import {
  checkerPropertySymbol,
  symbolForExpression,
} from '../type-system/checker-node-helpers.js';
import type { TypeSystemProject } from '../type-system/project.js';
import { ensureSourceFileAddressForCheckerNode } from '../type-system/declaration-source.js';
import {
  type RuntimeObservedDependencyDraft,
  runtimeObservedDependencyOccurrenceKey,
} from './runtime-observed-dependency-draft.js';
import {
  observedDependencyWithMemberSourceForCheckerType,
  observedMemberSourceFields,
  observedMemberSourceForCheckerSymbol,
  type RuntimeObservedMemberSourceProjection,
} from './observed-dependency-member-source.js';
import {
  readTrackableMethodDependency,
  type ObservationImportVeto,
  sourceObservedAccessEffectsForTrackableDependencyKey,
} from './trackable-method-dependency-recognition.js';
import type {
  RuntimeSourceObservedAccessSeedEffectDraft,
  RuntimeTypeScriptObservedAccessReference,
} from '../runtime-expression/source-observed-access-effect.js';
import {
  RuntimeExpressionAccessForm,
  RuntimeExpressionAccessRole,
} from '../runtime-expression/runtime-expression-access-use.js';
import {
  SourceFileRef,
  sourceSpanFromBounds,
} from '../expression/source-span.js';

export interface RuntimeProxyObservedDependencyTypeContext {
  readonly observationImportVeto?: ObservationImportVeto;
  readonly checker: ts.TypeChecker;
  readonly store: KernelStore;
  readonly publication: KernelPublicationContext;
  readProgramNode<TNode extends ts.Node>(node: TNode): TNode | null;
}

export interface RuntimeProxyObservedDependencyCollectionOptions {
  readonly rootNames?: readonly string[];
  readonly parameterRootNames?: boolean;
  readonly trackableMethodStack?: ReadonlySet<ts.MethodDeclaration>;
}

const proxyOwnKeysLengthMemberName = 'length';
const aureliaNowrapDecoratorModules = new Set([
  'aurelia',
  '@aurelia/runtime',
]);
const aureliaNowrapDecoratorExports = new Set([
  'nowrap',
]);
const nowrapImportBindings = new WeakMap<ts.SourceFile, SourceImportBindings>();

/** Conservative TypeScript-body projection of ProxyObservable property and collection dependency reads. */
@auLink('runtime:ProxyObservable')
export class ProxyObservable {
  static typeContextForTypeSystem(
    typeSystem: TypeSystemProject | null,
    store: KernelStore,
    publication: KernelPublicationContext,
    observationImportVeto?: ObservationImportVeto,
  ): RuntimeProxyObservedDependencyTypeContext | null {
    return typeSystem == null
      ? null
      : {
        checker: typeSystem.checker,
        observationImportVeto,
        store,
        publication,
        readProgramNode: (node) => typeSystem.readProgramNode(node),
      };
  }

  static typeContextForChecker(
    checker: ts.TypeChecker,
    store: KernelStore,
    publication: KernelPublicationContext,
    observationImportVeto?: ObservationImportVeto,
  ): RuntimeProxyObservedDependencyTypeContext {
    return {
      checker,
      observationImportVeto,
      store,
      publication,
      readProgramNode: (node) => node,
    };
  }

  /** Preserve the inducing TypeScript operation together with every source-side observation effect. */
  static collectObservedAccessEffectDrafts(
    declaration: ts.FunctionLikeDeclaration,
    typeContext: RuntimeProxyObservedDependencyTypeContext | null = null,
    options: RuntimeProxyObservedDependencyCollectionOptions = {},
  ): readonly RuntimeSourceObservedAccessSeedEffectDraft[] {
    const sourceFile = declaration.getSourceFile();
    const rootNames = proxyObservedRootNamesForDeclaration(declaration, options);
    if (rootNames.size === 0) {
      return [];
    }
    const dependencies = new RuntimeProxyObservedDependencyDraftCollector(
      sourceFile,
      rootNames,
      typeContext,
      new Map(),
      options.trackableMethodStack ?? new Set(),
    );
    dependencies.visit(functionBodyOrExpression(declaration));
    return dependencies.readEffects();
  }
}

function proxyObservedRootNamesForDeclaration(
  declaration: ts.FunctionLikeDeclaration,
  options: RuntimeProxyObservedDependencyCollectionOptions,
): ReadonlySet<string> {
  const rootNames = new Set(options.rootNames ?? []);
  if (options.parameterRootNames === true) {
    for (const parameter of declaration.parameters) {
      if (ts.isIdentifier(parameter.name)) {
        rootNames.add(parameter.name.text);
      }
    }
  } else if (rootNames.size === 0) {
    const firstParameter = declaration.parameters[0]?.name;
    if (firstParameter != null && ts.isIdentifier(firstParameter)) {
      rootNames.add(firstParameter.text);
    }
  }
  return rootNames;
}

function functionBodyOrExpression(
  declaration: ts.FunctionLikeDeclaration,
): ts.Node | null {
  return declaration.body ?? null;
}

class RuntimeProxyObservedDependencyDraftCollector {
  private readonly rows = new Map<string, RuntimeSourceObservedAccessSeedEffectDraft>();
  private readonly aliases = new Map<string, PropertyChain>();
  private readonly rootNames: Set<string>;
  private readonly sourceFileAddressHandle: AddressHandle | null;

  constructor(
    private readonly sourceFile: ts.SourceFile,
    rootNames: ReadonlySet<string>,
    private readonly typeContext: RuntimeProxyObservedDependencyTypeContext | null = null,
    aliases: ReadonlyMap<string, PropertyChain> = new Map(),
    private readonly trackableMethodStack: ReadonlySet<ts.MethodDeclaration> = new Set(),
  ) {
    this.rootNames = new Set(rootNames);
    this.sourceFileAddressHandle = typeContext == null
      ? null
      : ensureSourceFileAddressForCheckerNode(typeContext.publication, typeContext.checker, sourceFile).handle;
    for (const [name, chain] of aliases) {
      this.aliases.set(name, chain);
    }
  }

  read(): readonly RuntimeObservedDependencyDraft[] {
    return this.readEffects().map((effect) => effect.dependency);
  }

  readEffects(): readonly RuntimeSourceObservedAccessSeedEffectDraft[] {
    return [...this.rows.values()].sort((leftEffect, rightEffect) => {
      const left = leftEffect.dependency;
      const right = rightEffect.dependency;
      return (
      `${left.spanStart ?? -1}:${left.dependencyKind}:${left.sourceName ?? ''}:${left.methodName ?? ''}`
        .localeCompare(`${right.spanStart ?? -1}:${right.dependencyKind}:${right.sourceName ?? ''}:${right.methodName ?? ''}`)
      );
    });
  }

  visit(node: ts.Node | null): void {
    if (node == null) {
      return;
    }
    if (isNestedExecutionBoundary(node)) {
      return;
    }
    if (ts.isCallExpression(node)) {
      this.visitCallExpression(node);
      return;
    }
    if (ts.isForOfStatement(node)) {
      this.visitForOfStatement(node);
      return;
    }
    if (ts.isForInStatement(node)) {
      this.visitForInStatement(node);
      return;
    }
    if (ts.isSpreadElement(node)) {
      this.visitSpreadElement(node);
      return;
    }
    if (ts.isVariableDeclaration(node)) {
      this.visitVariableDeclaration(node);
      return;
    }
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      if (typescriptAccessModeForExpression(node) !== TypeScriptAccessMode.Write) {
        this.recordPropertyChain(node);
      }
    }
    ts.forEachChild(node, (child) => this.visit(child));
  }

  private visitVariableDeclaration(node: ts.VariableDeclaration): void {
    if (node.initializer == null) {
      return;
    }
    const initializer = this.propertyChainForExpression(node.initializer);
    if (initializer == null) {
      this.visit(node.initializer);
      return;
    }
    // Local aliases keep dependency functions readable while still spending the original proxy read.
    if (ts.isIdentifier(node.name)) {
      this.visit(node.initializer);
      if (propertyChainValueCanBeProxyWrapped(initializer)) {
        this.aliases.set(node.name.text, aliasChain(initializer));
      }
      return;
    }
    if (ts.isObjectBindingPattern(node.name)) {
      this.visit(node.initializer);
      this.recordObjectBindingPatternAliases(node.name, initializer, node.initializer);
      return;
    }
    if (ts.isArrayBindingPattern(node.name)) {
      this.visit(node.initializer);
      const iteration = this.proxyObservedForOfIterationForExpression(node.initializer);
      if (iteration != null) {
        this.recordCollectionRead(
          iteration.receiver,
          iteration.methodName,
          iteration.spanNode,
          observedAccessReferenceForIteration(iteration),
        );
        this.addProxyWrappableRootNamesForBindingName(node.name);
      }
      return;
    }
    this.visit(node.initializer);
  }

  private recordObjectBindingPatternAliases(
    pattern: ts.ObjectBindingPattern,
    owner: PropertyChain,
    ownerExpression: ts.Expression,
  ): void {
    for (const element of pattern.elements) {
      if (!ts.isIdentifier(element.name)) {
        continue;
      }
      const propertyName = bindingElementPropertyName(element);
      if (propertyName == null) {
        continue;
      }
      const chain: PropertyChain = {
        rootName: owner.rootName,
        segments: [
          ...owner.segments,
          {
            name: propertyName,
            start: element.name.getStart(this.sourceFile),
            end: element.name.end,
            nameStart: element.name.getStart(this.sourceFile),
            nameEnd: element.name.end,
            memberSource: null,
            access: observedMemberReadReference(
              element.name,
              element.name,
              RuntimeExpressionAccessForm.Member,
            ),
            skipObservation: propertyExpressionHasNowrapDecorator(this.typeContext, ownerExpression, propertyName),
            valueCanBeProxyWrapped: this.bindingNameCanBeProxyWrapped(element.name),
          },
        ],
        start: element.name.getStart(this.sourceFile),
        end: element.name.end,
        observedSegmentStartIndex: owner.segments.length,
        rootCanBeProxyWrapped: owner.rootCanBeProxyWrapped,
      };
      this.recordPropertyChainForResolvedChain(chain);
      if (propertyChainValueCanBeProxyWrapped(chain)) {
        this.aliases.set(element.name.text, aliasChain(chain));
      }
    }
  }

  private visitCallExpression(node: ts.CallExpression): void {
    const callee = node.expression;
    // Private dispatch never passes through the proxy's method wrapper.
    if (ts.isPropertyAccessExpression(callee) && !ts.isPrivateIdentifier(callee.name)) {
      this.recordPropertyChain(callee.expression);
      const receiver = this.propertyChainForExpression(callee.expression);
      const usesInterceptedCollectionMethod = receiver != null
        && propertyChainValueCanBeProxyWrapped(receiver)
        && this.receiverCanUseProxyInterceptedCollectionMethod(callee.expression, callee.name.text);
      const trackableEffects = this.trackableMethodEffectsForCall(callee);

      if (
        receiver != null
        && propertyChainValueCanBeProxyWrapped(receiver)
        && (trackableEffects.length > 0 || !usesInterceptedCollectionMethod)
      ) {
        // Object proxy handlers observe the method property before invocation. Collection proxy handlers return
        // framework wrapper functions for intercepted methods instead, so those spend collection reads only.
        this.recordPropertyChain(callee);
      }

      if (trackableEffects.length > 0) {
        for (const effect of trackableEffects) {
          this.addEffect(effect);
        }
      } else if (
        receiver != null
        && propertyChainValueCanBeProxyWrapped(receiver)
        && !usesInterceptedCollectionMethod
      ) {
        for (const effect of this.ordinaryMethodEffectsForCall(callee, node, receiver)) {
          this.addEffect(effect);
        }
      }
      if (
        receiver != null &&
        propertyChainValueCanBeProxyWrapped(receiver) &&
        runtimeProxyObservedCollectionMethods.has(callee.name.text) &&
        this.receiverCanUseProxyObservedCollectionMethod(callee.expression, callee.name.text)
      ) {
        this.recordCollectionRead(
          receiver,
          callee.name.text,
          callee,
          observedMemberCallReference(callee),
        );
        this.visitCollectionCallbacks(callee.name.text, callee.expression, node.arguments);
      }
      this.visit(callee.expression);
      for (const argument of node.arguments) {
        this.visit(argument);
      }
      return;
    }
    if (ts.isElementAccessExpression(callee)) {
      this.recordPropertyChain(callee.expression);
      const key = unwrapChainExpression(callee.argumentExpression);
      if (ts.isStringLiteralLike(key) && runtimeProxyObservedCollectionMethods.has(key.text)) {
        const receiver = this.propertyChainForExpression(callee.expression);
        if (receiver && propertyChainValueCanBeProxyWrapped(receiver)
          && this.receiverCanUseProxyObservedCollectionMethod(callee.expression, key.text)) {
          this.recordCollectionRead(receiver, key.text, callee, {
            sourceNode: callee, nameNode: callee.argumentExpression,
            accessForm: RuntimeExpressionAccessForm.Keyed, role: RuntimeExpressionAccessRole.Call, operationName: key.text,
          });
          this.visitCollectionCallbacks(key.text, callee.expression, node.arguments);
        }
      }
      this.visit(callee.expression);
      this.visit(callee.argumentExpression);
      for (const argument of node.arguments) {
        this.visit(argument);
      }
      return;
    }
    ts.forEachChild(node, (child) => this.visit(child));
  }

  private visitForOfStatement(node: ts.ForOfStatement): void {
    const iteration = this.proxyObservedForOfIterationForExpression(node.expression);
    if (iteration == null) {
      this.visit(node.expression);
      this.visit(node.statement);
      return;
    }

    this.recordPropertyChain(iteration.receiverExpression);
    this.recordCollectionRead(
      iteration.receiver,
      iteration.methodName,
      iteration.spanNode,
      observedAccessReferenceForIteration(iteration),
    );

    const nestedRootNames = new Set(this.rootNames);
    for (const rootName of this.forOfProxyWrappableBindingRootNames(node.initializer)) {
      nestedRootNames.add(rootName);
    }
    const nested = new RuntimeProxyObservedDependencyDraftCollector(
      this.sourceFile,
      nestedRootNames,
      this.typeContext,
      this.aliases,
      this.trackableMethodStack,
    );
    nested.visit(node.statement);
    for (const effect of nested.readEffects()) {
      this.addEffect(effect);
    }
  }

  private visitForInStatement(node: ts.ForInStatement): void {
    const ownKeys = this.proxyObservedForInOwnKeysForExpression(node.expression);
    if (ownKeys == null) {
      this.visit(node.expression);
      this.visit(node.statement);
      return;
    }

    this.recordPropertyChain(ownKeys.receiverExpression);
    this.recordImplicitPropertyRead(
      ownKeys.receiver,
      proxyOwnKeysLengthMemberName,
      'ProxyOwnKeysLengthRead',
      ownKeys.spanNode,
      ownKeys.memberSource,
      observedAccessReferenceForExpression(ownKeys.receiverExpression),
    );
    this.visit(node.statement);
  }

  private visitSpreadElement(node: ts.SpreadElement): void {
    const iteration = this.proxyObservedForOfIterationForExpression(node.expression);
    if (iteration == null) {
      this.visit(node.expression);
      return;
    }

    this.recordPropertyChain(iteration.receiverExpression);
    this.recordCollectionRead(
      iteration.receiver,
      iteration.methodName,
      iteration.spanNode,
      observedAccessReferenceForIteration(iteration),
    );
  }

  private visitCollectionCallbacks(
    methodName: string,
    receiver: ts.Expression,
    args: ts.NodeArray<ts.Expression>,
  ): void {
    const callbackObservation = this.collectionCallbackObservationPolicy(methodName, receiver);
    if (!callbackObservation.visitCallback) {
      return;
    }
    const callback = args[0];
    if (callback == null || !(ts.isArrowFunction(callback) || ts.isFunctionExpression(callback))) {
      return;
    }
    const callbackRootNames = new Set(this.rootNames);
    for (const index of callbackObservation.wrappedParameterIndexes) {
      const callbackRoot = callback.parameters[index]?.name;
      if (callbackRoot != null) {
        for (const rootName of this.proxyWrappableBindingRootNames(callbackRoot)) {
          callbackRootNames.add(rootName);
        }
      }
    }
    const nested = new RuntimeProxyObservedDependencyDraftCollector(
      this.sourceFile,
      callbackRootNames,
      this.typeContext,
      this.aliases,
      this.trackableMethodStack,
    );
    nested.visit(callback.body);
    for (const effect of nested.readEffects()) {
      this.addEffect(effect);
    }
  }

  private recordPropertyChain(expression: ts.Expression): void {
    const chain = this.propertyChainForExpression(expression);
    if (chain == null) {
      return;
    }
    this.recordPropertyChainForResolvedChain(chain);
  }

  private recordPropertyChainForResolvedChain(chain: PropertyChain): void {
    if (chain.rootCanBeProxyWrapped === false) {
      return;
    }
    for (let index = 0; index < chain.segments.length; index += 1) {
      if (index < chain.observedSegmentStartIndex) {
        continue;
      }
      const segment = chain.segments[index] ?? null;
      if (propertyChainSegmentStopsProxyObservation(segment)) {
        return;
      }
      if (segment?.observed === false) {
        continue;
      }
      const sourceName = sourceNameForChain(chain, index + 1);
      this.add({
        dependencyKind: RuntimeObservedDependencyKind.ProxyPropertyRead,
        expressionKind: 'ProxyPropertyAccess',
        sourceName,
        sourceRootName: chain.rootName,
        memberName: segment?.keyExpression == null ? segment?.name ?? null : null,
        keyExpression: segment?.keyExpression ?? null,
        methodName: null,
        ...observedMemberSourceFields(segment?.memberSource ?? null),
        sourceFileAddressHandle: this.sourceFileAddressHandle,
        memberNameSpanStart: segment?.nameStart ?? null,
        memberNameSpanEnd: segment?.nameEnd ?? null,
        spanStart: segment?.start ?? chain.start,
        spanEnd: segment?.end ?? chain.end,
      }, segment!.access);
      if (segment?.valueCanBeProxyWrapped === false) {
        return;
      }
    }
  }

  private recordCollectionRead(
    receiver: PropertyChain,
    methodName: string,
    spanNode: ts.Node,
    access: RuntimeTypeScriptObservedAccessReference,
  ): void {
    const observedMember = observedMemberSegmentForCollectionReceiver(receiver);
    this.add({
      dependencyKind: RuntimeObservedDependencyKind.ProxyCollectionRead,
      expressionKind: 'ProxyCollectionCall',
      sourceName: sourceNameForChain(receiver),
      sourceRootName: receiver.rootName,
      memberName: observedMember?.keyExpression == null ? observedMember?.name ?? null : null,
      keyExpression: null,
      methodName,
      ...observedMemberSourceFields(observedMember?.memberSource ?? null),
      sourceFileAddressHandle: this.sourceFileAddressHandle,
      memberNameSpanStart: observedMember?.keyExpression == null ? observedMember?.nameStart ?? null : null,
      memberNameSpanEnd: observedMember?.keyExpression == null ? observedMember?.nameEnd ?? null : null,
      spanStart: spanNode.getStart(this.sourceFile),
      spanEnd: spanNode.end,
    }, access);
  }

  private recordImplicitPropertyRead(
    receiver: PropertyChain,
    memberName: string,
    expressionKind: string,
    spanNode: ts.Node,
    memberSource: RuntimeObservedMemberSourceProjection | null,
    access: RuntimeTypeScriptObservedAccessReference,
  ): void {
    this.add({
      dependencyKind: RuntimeObservedDependencyKind.ProxyPropertyRead,
      expressionKind,
      sourceName: `${sourceNameForChain(receiver)}.${memberName}`,
      sourceRootName: receiver.rootName,
      memberName,
      keyExpression: null,
      methodName: null,
      ...observedMemberSourceFields(memberSource),
      sourceFileAddressHandle: this.sourceFileAddressHandle,
      memberNameSpanStart: spanNode.getStart(this.sourceFile),
      memberNameSpanEnd: spanNode.end,
      spanStart: spanNode.getStart(this.sourceFile),
      spanEnd: spanNode.end,
    }, access);
  }

  private add(
    row: RuntimeObservedDependencyDraft,
    access: RuntimeTypeScriptObservedAccessReference,
  ): void {
    this.addEffect({
      accessUse: { kind: 'typescript-node', reference: access },
      dependency: row,
    });
  }

  private addEffect(effect: RuntimeSourceObservedAccessSeedEffectDraft): void {
    const row = effect.dependency;
    const key = runtimeObservedDependencyOccurrenceKey(row);
    if (!this.rows.has(key)) {
      this.rows.set(key, effect);
    }
  }

  private propertyChainForExpression(expression: ts.Expression): PropertyChain | null {
    return propertyChainForExpression(expression, this.rootNames, this.aliases, this.typeContext);
  }

  private trackableMethodEffectsForCall(
    callee: ts.PropertyAccessExpression,
  ): readonly RuntimeSourceObservedAccessSeedEffectDraft[] {
    if (this.typeContext == null || this.propertyChainForExpression(callee.expression) == null) {
      return [];
    }
    const method = this.methodDeclarationForCallee(callee);
    if (method == null || this.trackableMethodStack.has(method)) {
      return [];
    }
    const dependency = readTrackableMethodDependency(method, this.typeContext.checker, this.typeContext.observationImportVeto);
    if (dependency == null || dependency === 'unverified-provider' || dependency.dependencyMode === ComputedObservationDependencyMode.Disabled) {
      return [];
    }
    if (dependency.dependencyMode === ComputedObservationDependencyMode.ProxyAutoTrack) {
      return ProxyObservable.collectObservedAccessEffectDrafts(
        method,
        ProxyObservable.typeContextForChecker(
          this.typeContext.checker,
          this.typeContext.store,
          this.typeContext.publication,
          this.typeContext.observationImportVeto,
        ),
        {
          rootNames: ['this'],
          parameterRootNames: true,
          trackableMethodStack: new Set([...this.trackableMethodStack, method]),
        },
      );
    }
    const sourceFileAddressHandle = ensureSourceFileAddressForCheckerNode(
      this.typeContext.publication,
      this.typeContext.checker,
      method.getSourceFile(),
    ).handle;
    const receiverType = this.checkerTypeForExpression(callee.expression);
    return [
      ...dependency.dependencyKeyReads.flatMap((key) =>
        this.trackableDependencyKeyEffects(callee, method, key, receiverType, sourceFileAddressHandle)
      ),
      ...dependency.dependencyFunctions.flatMap((fn) =>
        ProxyObservable.collectObservedAccessEffectDrafts(
          fn,
          ProxyObservable.typeContextForChecker(
            this.typeContext!.checker,
            this.typeContext!.store,
            this.typeContext!.publication,
            this.typeContext!.observationImportVeto,
          ),
        )
      ),
    ];
  }

  private ordinaryMethodEffectsForCall(
    callee: ts.PropertyAccessExpression,
    call: ts.CallExpression,
    receiver: PropertyChain,
  ): readonly RuntimeSourceObservedAccessSeedEffectDraft[] {
    if (this.typeContext == null) {
      return [];
    }
    const method = this.methodDeclarationForCallee(callee);
    if (method == null || this.trackableMethodStack.has(method) || readTrackableMethodDependency(method, this.typeContext.checker) != null) {
      return [];
    }
    const body = functionBodyOrExpression(method);
    if (body == null) {
      return [];
    }
    const aliases = new Map(this.aliases);
    aliases.set('this', aliasChain(receiver));
    method.parameters.forEach((parameter, index) => {
      if (!ts.isIdentifier(parameter.name)) {
        return;
      }
      const argument = call.arguments[index] ?? null;
      const argumentChain = argument == null ? null : this.propertyChainForExpression(argument);
      if (argumentChain != null && propertyChainValueCanBeProxyWrapped(argumentChain)) {
        aliases.set(parameter.name.text, aliasChain(argumentChain));
      }
    });
    const nested = new RuntimeProxyObservedDependencyDraftCollector(
      method.getSourceFile(),
      this.rootNames,
      this.typeContext,
      aliases,
      new Set([...this.trackableMethodStack, method]),
    );
    nested.visit(body);
    return nested.readEffects();
  }

  private trackableReceiverDependencyDraft<TDraft extends RuntimeObservedDependencyDraft>(
    draft: TDraft,
    receiverType: ts.Type | null,
  ): TDraft {
    const withSource = observedDependencyWithMemberSourceForCheckerType(
      this.typeContext!.publication,
      this.typeContext!.checker,
      receiverType,
      draft,
    );
    return withoutTemplateExpressionProjection(withSource);
  }

  private trackableDependencyKeyEffects(
    callee: ts.PropertyAccessExpression,
    method: ts.MethodDeclaration,
    dependency: ComputedDependencyKeyRead,
    receiverType: ts.Type | null,
    sourceFileAddressHandle: AddressHandle,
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
    const callSourceFile = callee.getSourceFile();
    const callSourceFileAddressHandle = ensureSourceFileAddressForCheckerNode(
      this.typeContext!.publication,
      this.typeContext!.checker,
      callSourceFile,
    ).handle;
    const callSource = sourceSpanFromBounds(
      callee.getStart(callSourceFile),
      callee.end,
      new SourceFileRef(callSourceFileAddressHandle, callSourceFile.fileName),
    );
    return sourceObservedAccessEffectsForTrackableDependencyKey({
      dependency,
      baseSpan,
      projectDependency: (draft) => ({
        ...this.trackableReceiverDependencyDraft(draft, receiverType),
        sourceFileAddressHandle,
      }),
      handoff: {
        sourceSpan: callSource,
        operationName: callee.name.text,
        coverageReason: 'A statically reached trackable method contributes this declared access, but runtime dispatch can select another implementation.',
      },
    });
  }

  private checkerTypeForExpression(
    expression: ts.Expression,
  ): ts.Type | null {
    return proxyTypeAtNode(this.typeContext, expression);
  }

  private methodDeclarationForCallee(
    callee: ts.PropertyAccessExpression,
  ): ts.MethodDeclaration | null {
    const programCallee = this.typeContext?.readProgramNode(callee) ?? null;
    if (programCallee == null) {
      return null;
    }
    const symbol = this.typeContext == null ? null : symbolForExpression(this.typeContext.checker, programCallee.name);
    const declaration = symbol?.declarations?.find(ts.isMethodDeclaration) ?? null;
    return declaration;
  }

  private receiverCanUseProxyObservedCollectionMethod(
    receiver: ts.Expression,
    methodName: string,
  ): boolean {
    if (this.typeContext == null) {
      return true;
    }
    const type = proxyTypeAtNode(this.typeContext, receiver);
    if (type == null) {
      return true;
    }
    return checkerTypeCanUseProxyObservedCollectionMethod(this.typeContext.checker, type, methodName);
  }

  private receiverCanUseProxyInterceptedCollectionMethod(
    receiver: ts.Expression,
    methodName: string,
  ): boolean {
    if (this.typeContext == null) {
      return runtimeProxyInterceptedCollectionMethods.has(methodName);
    }
    const type = proxyTypeAtNode(this.typeContext, receiver);
    if (type == null) {
      return runtimeProxyInterceptedCollectionMethods.has(methodName);
    }
    return checkerTypeCanUseProxyInterceptedCollectionMethod(this.typeContext.checker, type, methodName);
  }

  private collectionCallbackObservationPolicy(
    methodName: string,
    receiver: ts.Expression,
  ): { readonly visitCallback: boolean; readonly wrappedParameterIndexes: readonly number[] } {
    return runtimeProxyCollectionCallbackObservationPolicy(methodName, this.receiverProxyObservedCollectionKind(receiver));
  }

  private receiverProxyObservedCollectionKind(
    receiver: ts.Expression,
  ): RuntimeProxyCollectionReceiverKind {
    if (this.typeContext == null) {
      return RuntimeProxyCollectionReceiverKind.Unknown;
    }
    const type = proxyTypeAtNode(this.typeContext, receiver);
    if (type == null) {
      return RuntimeProxyCollectionReceiverKind.Unknown;
    }
    return checkerTypeProxyObservedCollectionKind(this.typeContext.checker, type);
  }

  private proxyObservedForOfIterationForExpression(
    expression: ts.Expression,
  ): ProxyObservedForOfIteration | null {
    const unwrapped = unwrapChainExpression(expression);
    if (ts.isCallExpression(unwrapped) && ts.isPropertyAccessExpression(unwrapped.expression)) {
      const methodName = unwrapped.expression.name.text;
      if (methodName !== 'keys' && methodName !== 'values' && methodName !== 'entries') {
        return null;
      }
      const receiver = this.propertyChainForExpression(unwrapped.expression.expression);
      return receiver != null
        && propertyChainValueCanBeProxyWrapped(receiver)
        && this.receiverCanUseProxyObservedCollectionMethod(unwrapped.expression.expression, methodName)
        ? {
          receiver,
          receiverExpression: unwrapped.expression.expression,
          methodName,
          spanNode: unwrapped.expression,
        }
        : null;
    }

    const receiver = this.propertyChainForExpression(unwrapped);
    return receiver != null
      && propertyChainValueCanBeProxyWrapped(receiver)
      && this.receiverCanUseProxyObservedForOf(unwrapped)
        ? {
          receiver,
          receiverExpression: unwrapped,
          methodName: runtimeProxyIteratorMethodName,
          spanNode: unwrapped,
        }
      : null;
  }

  private proxyObservedForInOwnKeysForExpression(
    expression: ts.Expression,
  ): ProxyObservedForInOwnKeys | null {
    const unwrapped = unwrapChainExpression(expression);
    const receiver = this.propertyChainForExpression(unwrapped);
    return receiver != null
      && propertyChainValueCanBeProxyWrapped(receiver)
      && this.receiverCanUseProxyObservedArrayOwnKeys(unwrapped)
      ? {
        receiver,
        receiverExpression: unwrapped,
        memberSource: observedMemberSourceForImplicitPropertyRead(
          this.typeContext,
          unwrapped,
          proxyOwnKeysLengthMemberName,
        ),
        spanNode: unwrapped,
      }
      : null;
  }

  private receiverCanUseProxyObservedForOf(
    receiver: ts.Expression,
  ): boolean {
    if (this.typeContext == null) {
      return true;
    }
    const type = proxyTypeAtNode(this.typeContext, receiver);
    if (type == null) {
      return true;
    }
    return runtimeProxyCollectionReceiverCanUseMethod(
      checkerTypeProxyObservedCollectionKind(this.typeContext.checker, type),
      runtimeProxyIteratorMethodName,
      RuntimeProxyCollectionMethodSet.Observed,
    );
  }

  private receiverCanUseProxyObservedArrayOwnKeys(
    receiver: ts.Expression,
  ): boolean {
    if (this.typeContext == null) {
      return true;
    }
    const type = proxyTypeAtNode(this.typeContext, receiver);
    if (type == null) {
      return true;
    }
    const kind = checkerTypeProxyObservedCollectionKind(this.typeContext.checker, type);
    return kind === RuntimeProxyCollectionReceiverKind.Array
      || kind === RuntimeProxyCollectionReceiverKind.Unknown;
  }

  private expressionCanBeProxyWrapped(
    expression: ts.Expression,
  ): boolean {
    return expressionCanBeProxyWrapped(this.typeContext, expression);
  }

  private bindingNameCanBeProxyWrapped(
    name: ts.BindingName,
  ): boolean {
    if (this.typeContext == null) {
      return true;
    }
    const type = proxyTypeAtNode(this.typeContext, name);
    if (type == null) {
      return true;
    }
    return checkerTypeCanBeProxyWrapped(this.typeContext.checker, type);
  }

  private proxyWrappableBindingRootNames(
    name: ts.BindingName,
  ): readonly string[] {
    if (ts.isIdentifier(name)) {
      return this.bindingNameCanBeProxyWrapped(name)
        ? [name.text]
        : [];
    }
    if (ts.isObjectBindingPattern(name)) {
      return name.elements.flatMap((element) => this.proxyWrappableBindingRootNames(element.name));
    }
    return name.elements.flatMap((element) =>
      ts.isOmittedExpression(element)
        ? []
        : this.proxyWrappableBindingRootNames(element.name)
    );
  }

  private forOfProxyWrappableBindingRootNames(
    initializer: ts.ForOfStatement['initializer'],
  ): readonly string[] {
    if (ts.isVariableDeclarationList(initializer)) {
      return initializer.declarations.flatMap((declaration) =>
        this.proxyWrappableBindingRootNames(declaration.name)
      );
    }
    return ts.isIdentifier(initializer) && this.bindingNameCanBeProxyWrapped(initializer)
      ? [initializer.text]
      : [];
  }

  private addProxyWrappableRootNamesForBindingName(
    name: ts.BindingName,
  ): void {
    for (const rootName of this.proxyWrappableBindingRootNames(name)) {
      this.rootNames.add(rootName);
    }
  }
}

interface PropertyChain {
  readonly rootName: string;
  readonly segments: readonly PropertyChainSegment[];
  readonly start: number;
  readonly end: number;
  readonly observedSegmentStartIndex: number;
  readonly rootCanBeProxyWrapped: boolean | null;
}

interface PropertyChainSegment {
  readonly name: string;
  readonly keyExpression?: string | null;
  readonly start: number;
  readonly end: number;
  readonly nameStart: number;
  readonly nameEnd: number;
  readonly memberSource: RuntimeObservedMemberSourceProjection | null;
  readonly access: RuntimeTypeScriptObservedAccessReference;
  readonly observed?: boolean;
  readonly skipObservation?: boolean;
  readonly valueCanBeProxyWrapped?: boolean | null;
}

function propertyChainForExpression(
  expression: ts.Expression,
  rootNames: ReadonlySet<string>,
  aliases: ReadonlyMap<string, PropertyChain>,
  typeContext: RuntimeProxyObservedDependencyTypeContext | null,
): PropertyChain | null {
  if (ts.isIdentifier(expression)) {
    const alias = aliases.get(expression.text);
    if (alias != null) {
      return {
        ...alias,
        start: expression.getStart(expression.getSourceFile()),
        end: expression.end,
        observedSegmentStartIndex: alias.segments.length,
      };
    }
    return rootNames.has(expression.text)
      ? {
        rootName: expression.text,
        segments: [],
        start: expression.getStart(expression.getSourceFile()),
        end: expression.end,
        observedSegmentStartIndex: 0,
        rootCanBeProxyWrapped: expressionCanBeProxyWrapped(typeContext, expression),
      }
      : null;
  }
  if (expression.kind === ts.SyntaxKind.ThisKeyword) {
    const alias = aliases.get('this');
    if (alias != null) {
      return {
        ...alias,
        start: expression.getStart(expression.getSourceFile()),
        end: expression.end,
        observedSegmentStartIndex: alias.segments.length,
      };
    }
    return rootNames.has('this')
      ? {
        rootName: 'this',
        segments: [],
        start: expression.getStart(expression.getSourceFile()),
        end: expression.end,
        observedSegmentStartIndex: 0,
        rootCanBeProxyWrapped: expressionCanBeProxyWrapped(typeContext, expression),
      }
      : null;
  }
  if (ts.isPropertyAccessExpression(expression)) {
    // Private slots have no property get trap. The visitor still visits the
    // receiver, so reads preceding the private access remain attributable.
    if (ts.isPrivateIdentifier(expression.name)) {
      return null;
    }
    const owner = propertyChainForExpression(expression.expression, rootNames, aliases, typeContext);
    return owner == null
      ? null
      : {
        rootName: owner.rootName,
        segments: [
          ...owner.segments,
          {
            name: expression.name.text,
            start: expression.getStart(expression.getSourceFile()),
            end: expression.end,
            nameStart: expression.name.getStart(expression.getSourceFile()),
            nameEnd: expression.name.end,
            memberSource: observedMemberSourceForPropertyAccess(typeContext, expression),
            access: observedMemberReadReference(expression, expression.name),
            skipObservation: propertyAccessHasNowrapDecorator(typeContext, expression),
            valueCanBeProxyWrapped: expressionCanBeProxyWrapped(typeContext, expression),
          },
        ],
        start: expression.getStart(expression.getSourceFile()),
        end: expression.end,
        observedSegmentStartIndex: owner.observedSegmentStartIndex,
        rootCanBeProxyWrapped: owner.rootCanBeProxyWrapped,
      };
  }
  if (ts.isElementAccessExpression(expression)) {
    const owner = propertyChainForExpression(expression.expression, rootNames, aliases, typeContext);
    const segment = propertyChainSegmentForElementAccess(typeContext, expression);
    return owner == null || segment == null
      ? null
      : {
        rootName: owner.rootName,
        segments: [
          ...owner.segments,
          segment,
        ],
        start: expression.getStart(expression.getSourceFile()),
        end: expression.end,
        observedSegmentStartIndex: owner.observedSegmentStartIndex,
        rootCanBeProxyWrapped: owner.rootCanBeProxyWrapped,
      };
  }
  if (ts.isCallExpression(expression)) {
    return proxyWrappedCallResultChainForExpression(expression, rootNames, aliases, typeContext);
  }
  if (ts.isParenthesizedExpression(expression) || ts.isNonNullExpression(expression)) {
    return propertyChainForExpression(expression.expression, rootNames, aliases, typeContext);
  }
  return null;
}

interface ProxyObservedForOfIteration {
  readonly receiver: PropertyChain;
  readonly receiverExpression: ts.Expression;
  readonly methodName: string;
  readonly spanNode: ts.Node;
}

interface ProxyObservedForInOwnKeys {
  readonly receiver: PropertyChain;
  readonly receiverExpression: ts.Expression;
  readonly memberSource: RuntimeObservedMemberSourceProjection | null;
  readonly spanNode: ts.Node;
}

function observedMemberReadReference(
  sourceNode: ts.Node,
  nameNode: ts.Node | null,
  accessForm: RuntimeExpressionAccessForm | null = null,
): RuntimeTypeScriptObservedAccessReference {
  return {
    sourceNode,
    nameNode,
    accessForm: accessForm ?? observedReadAccessForm(sourceNode),
    role: RuntimeExpressionAccessRole.Read,
    operationName: null,
  };
}

function observedMemberCallReference(
  callee: ts.PropertyAccessExpression,
): RuntimeTypeScriptObservedAccessReference {
  return {
    sourceNode: callee,
    nameNode: callee.name,
    accessForm: RuntimeExpressionAccessForm.MemberCall,
    role: RuntimeExpressionAccessRole.Call,
    operationName: callee.name.text,
  };
}

function observedAccessReferenceForExpression(
  expression: ts.Expression,
): RuntimeTypeScriptObservedAccessReference {
  const unwrapped = unwrapChainExpression(expression);
  if (ts.isCallExpression(unwrapped) && ts.isPropertyAccessExpression(unwrapped.expression)) {
    return observedMemberCallReference(unwrapped.expression);
  }
  if (ts.isPropertyAccessExpression(unwrapped)) {
    return observedMemberReadReference(unwrapped, unwrapped.name);
  }
  if (ts.isElementAccessExpression(unwrapped)) {
    return observedMemberReadReference(unwrapped, unwrapped.argumentExpression ?? unwrapped);
  }
  return observedMemberReadReference(unwrapped, unwrapped);
}

function observedAccessReferenceForIteration(
  iteration: ProxyObservedForOfIteration,
): RuntimeTypeScriptObservedAccessReference {
  return ts.isPropertyAccessExpression(iteration.spanNode)
    && iteration.spanNode !== iteration.receiverExpression
      ? observedMemberCallReference(iteration.spanNode)
      : observedAccessReferenceForExpression(iteration.receiverExpression);
}

function observedReadAccessForm(node: ts.Node): RuntimeExpressionAccessForm {
  if (ts.isPropertyAccessExpression(node)) {
    return RuntimeExpressionAccessForm.Member;
  }
  if (ts.isElementAccessExpression(node)) {
    return RuntimeExpressionAccessForm.Keyed;
  }
  if (node.kind === ts.SyntaxKind.ThisKeyword) {
    return RuntimeExpressionAccessForm.This;
  }
  return RuntimeExpressionAccessForm.Scope;
}

function aliasChain(
  chain: PropertyChain,
): PropertyChain {
  return {
    ...chain,
    observedSegmentStartIndex: chain.segments.length,
  };
}

function propertyChainSegmentStopsProxyObservation(
  segment: PropertyChainSegment | null,
): boolean {
  return segment?.skipObservation === true;
}

function propertyChainValueCanBeProxyWrapped(
  chain: PropertyChain,
): boolean {
  if (chain.rootCanBeProxyWrapped === false) {
    return false;
  }
  for (const segment of chain.segments) {
    if (segment.skipObservation === true || segment.valueCanBeProxyWrapped === false) {
      return false;
    }
  }
  return true;
}

function observedMemberSourceForPropertyAccess(
  typeContext: RuntimeProxyObservedDependencyTypeContext | null,
  expression: ts.PropertyAccessExpression,
): RuntimeObservedMemberSourceProjection | null {
  if (typeContext == null) {
    return null;
  }
  const programExpression = typeContext.readProgramNode(expression);
  if (programExpression == null) {
    return null;
  }
  const symbol = symbolForExpression(typeContext.checker, programExpression.name);
  return observedMemberSourceForCheckerSymbol(
    typeContext.publication,
    typeContext.checker,
    symbol,
  );
}

/** Reads a TypeChecker type through the admitted Program node before proxy-observation policy uses it. */
function proxyTypeAtNode(
  typeContext: RuntimeProxyObservedDependencyTypeContext | null,
  node: ts.Node,
): ts.Type | null {
  if (typeContext == null) {
    return null;
  }
  const programNode = typeContext.readProgramNode(node);
  return programNode == null ? null : typeContext.checker.getTypeAtLocation(programNode);
}

function observedMemberSourceForElementAccess(
  typeContext: RuntimeProxyObservedDependencyTypeContext | null,
  expression: ts.ElementAccessExpression,
  key: string,
): RuntimeObservedMemberSourceProjection | null {
  if (typeContext == null) {
    return null;
  }
  const ownerType = proxyTypeAtNode(typeContext, expression.expression);
  if (ownerType == null) {
    return null;
  }
  const symbol = checkerPropertySymbol(typeContext.checker, ownerType, key);
  return observedMemberSourceForCheckerSymbol(
    typeContext.publication,
    typeContext.checker,
    symbol,
  );
}

function propertyChainSegmentForElementAccess(
  typeContext: RuntimeProxyObservedDependencyTypeContext | null,
  expression: ts.ElementAccessExpression,
): PropertyChainSegment | null {
  const key = propertyKeyForElementAccess(expression.argumentExpression);
  if (key != null) {
    const nameNode = expression.argumentExpression ?? expression;
    return {
      name: key,
      keyExpression: null,
      start: expression.getStart(expression.getSourceFile()),
      end: expression.end,
      nameStart: nameNode.getStart(expression.getSourceFile()),
      nameEnd: nameNode.end,
      memberSource: observedMemberSourceForElementAccess(typeContext, expression, key),
      access: observedMemberReadReference(expression, nameNode),
      skipObservation: elementAccessHasNowrapProperty(typeContext, expression, key),
      valueCanBeProxyWrapped: expressionCanBeProxyWrapped(typeContext, expression),
    };
  }
  if (expression.argumentExpression == null) {
    return null;
  }
  const keyExpression = expression.argumentExpression.getText(expression.getSourceFile());
  return {
    name: `[${keyExpression}]`,
    keyExpression,
    start: expression.getStart(expression.getSourceFile()),
    end: expression.end,
    nameStart: expression.argumentExpression.getStart(expression.getSourceFile()),
    nameEnd: expression.argumentExpression.end,
    memberSource: null,
    access: observedMemberReadReference(expression, expression.argumentExpression),
    valueCanBeProxyWrapped: expressionCanBeProxyWrapped(typeContext, expression),
  };
}

function expressionCanBeProxyWrapped(
  typeContext: RuntimeProxyObservedDependencyTypeContext | null,
  expression: ts.Expression,
): boolean {
  if (typeContext == null) {
    return true;
  }
  const type = proxyTypeAtNode(typeContext, expression);
  if (type == null) {
    return true;
  }
  return checkerTypeCanBeProxyWrapped(typeContext.checker, type);
}

function propertyAccessHasNowrapDecorator(
  typeContext: RuntimeProxyObservedDependencyTypeContext | null,
  expression: ts.PropertyAccessExpression,
): boolean {
  if (typeContext == null) {
    return false;
  }
  const programExpression = typeContext.readProgramNode(expression);
  const symbol = programExpression == null
    ? null
    : symbolForExpression(typeContext.checker, programExpression.name);
  if (declarationsHaveNowrapDecorator(symbol?.declarations)) {
    return true;
  }
  const ownerType = proxyTypeAtNode(typeContext, expression.expression);
  if (ownerType == null) {
    return false;
  }
  return checkerTypePropertyHasNowrapDecorator(typeContext.checker, ownerType, expression.name.text);
}

function elementAccessHasNowrapProperty(
  typeContext: RuntimeProxyObservedDependencyTypeContext | null,
  expression: ts.ElementAccessExpression,
  key: string,
): boolean {
  if (typeContext == null) {
    return false;
  }
  const ownerType = proxyTypeAtNode(typeContext, expression.expression);
  if (ownerType == null) {
    return false;
  }
  return checkerTypePropertyHasNowrapDecorator(typeContext.checker, ownerType, key);
}

function propertyExpressionHasNowrapDecorator(
  typeContext: RuntimeProxyObservedDependencyTypeContext | null,
  ownerExpression: ts.Expression,
  propertyName: string,
): boolean {
  if (typeContext == null) {
    return false;
  }
  const ownerType = proxyTypeAtNode(typeContext, ownerExpression);
  if (ownerType == null) {
    return false;
  }
  return checkerTypePropertyHasNowrapDecorator(typeContext.checker, ownerType, propertyName);
}

function observedMemberSourceForImplicitPropertyRead(
  typeContext: RuntimeProxyObservedDependencyTypeContext | null,
  receiver: ts.Expression,
  key: string,
): RuntimeObservedMemberSourceProjection | null {
  if (typeContext == null) {
    return null;
  }
  const receiverType = proxyTypeAtNode(typeContext, receiver);
  if (receiverType == null) {
    return null;
  }
  const symbol = checkerPropertySymbol(typeContext.checker, receiverType, key);
  return observedMemberSourceForCheckerSymbol(
    typeContext.publication,
    typeContext.checker,
    symbol,
  );
}

function sourceNameForChain(
  chain: PropertyChain,
  segmentCount: number = chain.segments.length,
): string {
  let sourceName = chain.rootName;
  for (const segment of chain.segments.slice(0, segmentCount)) {
    sourceName += segment.keyExpression == null
      ? `.${segment.name}`
      : segment.name;
  }
  return sourceName;
}

function observedMemberSegmentForCollectionReceiver(
  receiver: PropertyChain,
): PropertyChainSegment | null {
  const last = receiver.segments.at(-1) ?? null;
  return last?.observed === false
    ? null
    : last;
}

function proxyWrappedCallResultChainForExpression(
  expression: ts.CallExpression,
  rootNames: ReadonlySet<string>,
  aliases: ReadonlyMap<string, PropertyChain>,
  typeContext: RuntimeProxyObservedDependencyTypeContext | null,
): PropertyChain | null {
  const callee = expression.expression;
  if (!ts.isPropertyAccessExpression(callee)) {
    return null;
  }
  const methodName = callee.name.text;
  if (!runtimeProxyWrappedCallResultMethods.has(methodName)) {
    return null;
  }
  const receiver = propertyChainForExpression(callee.expression, rootNames, aliases, typeContext);
  if (
    receiver == null
    || !propertyChainValueCanBeProxyWrapped(receiver)
    || !receiverCanUseProxyWrappedCallResultMethod(typeContext, callee.expression, methodName)
  ) {
    return null;
  }
  if (!callResultCanBeProxyWrapped(typeContext, expression)) {
    return null;
  }
  return {
    rootName: receiver.rootName,
    segments: [
      ...receiver.segments,
      {
        name: `${methodName}()`,
        start: expression.getStart(expression.getSourceFile()),
        end: expression.end,
        nameStart: callee.name.getStart(expression.getSourceFile()),
        nameEnd: callee.name.end,
        memberSource: null,
        access: observedMemberCallReference(callee),
        observed: false,
        valueCanBeProxyWrapped: true,
      },
    ],
    start: expression.getStart(expression.getSourceFile()),
    end: expression.end,
    observedSegmentStartIndex: receiver.observedSegmentStartIndex,
    rootCanBeProxyWrapped: receiver.rootCanBeProxyWrapped,
  };
}

function receiverCanUseProxyWrappedCallResultMethod(
  typeContext: RuntimeProxyObservedDependencyTypeContext | null,
  receiver: ts.Expression,
  methodName: string,
): boolean {
  if (typeContext == null) {
    return true;
  }
  const type = proxyTypeAtNode(typeContext, receiver);
  if (type == null) {
    return true;
  }
  return checkerTypeCanUseProxyCollectionMethod(
    typeContext.checker,
    type,
    methodName,
    RuntimeProxyCollectionMethodSet.WrappedResult,
  );
}

function callResultCanBeProxyWrapped(
  typeContext: RuntimeProxyObservedDependencyTypeContext | null,
  expression: ts.CallExpression,
): boolean {
  if (typeContext == null) {
    return true;
  }
  const type = proxyTypeAtNode(typeContext, expression);
  if (type == null) {
    return true;
  }
  return checkerTypeCanBeProxyWrapped(typeContext.checker, type);
}

function withoutTemplateExpressionProjection<TDraft extends RuntimeObservedDependencyDraft>(
  draft: TDraft,
): TDraft {
  return {
    ...draft,
    memberNameSpanStart: null,
    memberNameSpanEnd: null,
    scopeLookupAncestor: null,
  };
}

function bindingElementPropertyName(
  element: ts.BindingElement,
): string | null {
  if (element.propertyName == null) {
    return ts.isIdentifier(element.name) ? element.name.text : null;
  }
  if (ts.isIdentifier(element.propertyName) || ts.isStringLiteralLike(element.propertyName) || ts.isNumericLiteral(element.propertyName)) {
    return element.propertyName.text;
  }
  return null;
}

function propertyKeyForElementAccess(
  expression: ts.Expression | undefined,
): string | null {
  if (expression == null) {
    return null;
  }
  if (ts.isStringLiteralLike(expression) || ts.isNumericLiteral(expression)) {
    return expression.text;
  }
  return null;
}

function unwrapChainExpression(
  expression: ts.Expression,
): ts.Expression {
  return ts.isParenthesizedExpression(expression) || ts.isNonNullExpression(expression)
    ? unwrapChainExpression(expression.expression)
    : expression;
}

function checkerTypeCanUseProxyObservedCollectionMethod(
  checker: ts.TypeChecker,
  type: ts.Type,
  methodName: string,
): boolean {
  return checkerTypeCanUseProxyCollectionMethod(
    checker,
    type,
    methodName,
    RuntimeProxyCollectionMethodSet.Observed,
  );
}

function checkerTypeCanUseProxyInterceptedCollectionMethod(
  checker: ts.TypeChecker,
  type: ts.Type,
  methodName: string,
): boolean {
  return checkerTypeCanUseProxyCollectionMethod(
    checker,
    type,
    methodName,
    RuntimeProxyCollectionMethodSet.Intercepted,
  );
}

function checkerTypeCanUseProxyCollectionMethod(
  checker: ts.TypeChecker,
  type: ts.Type,
  methodName: string,
  methodSet: RuntimeProxyCollectionMethodSet,
): boolean {
  const kind = checkerTypeProxyObservedCollectionKind(checker, type);
  return runtimeProxyCollectionReceiverCanUseMethod(kind, methodName, methodSet);
}

function checkerTypeProxyObservedCollectionKind(
  checker: ts.TypeChecker,
  type: ts.Type,
): RuntimeProxyCollectionReceiverKind {
  if (type.isUnion()) {
    const relevant = type.types.filter((part) => !checkerNullishType(checker, part));
    const kinds = new Set(relevant.map((part) => checkerTypeProxyObservedCollectionKind(checker, part))
      .filter((kind) => kind !== RuntimeProxyCollectionReceiverKind.None));
    return kinds.size === 0
      ? RuntimeProxyCollectionReceiverKind.None
      : kinds.size === 1
        ? [...kinds][0] ?? RuntimeProxyCollectionReceiverKind.None
        : RuntimeProxyCollectionReceiverKind.Unknown;
  }
  if ((type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.TypeParameter)) !== 0) {
    return RuntimeProxyCollectionReceiverKind.Unknown;
  }
  if (checkerArrayOrTupleType(checker, type)) {
    return RuntimeProxyCollectionReceiverKind.Array;
  }
  const symbolName = checkerCollectionSymbolName(type);
  if (symbolName === 'Map' || symbolName === 'ReadonlyMap') {
    return RuntimeProxyCollectionReceiverKind.Map;
  }
  if (symbolName === 'Set' || symbolName === 'ReadonlySet') {
    return RuntimeProxyCollectionReceiverKind.Set;
  }
  return RuntimeProxyCollectionReceiverKind.None;
}

function checkerTypeCanBeProxyWrapped(
  checker: ts.TypeChecker,
  type: ts.Type,
): boolean {
  if (type.isUnion()) {
    return type.types
      .filter((part) => !checkerNullishType(checker, part))
      .some((part) => checkerTypeCanBeProxyWrapped(checker, part));
  }
  if (checkerNullishType(checker, type)) {
    return false;
  }
  if ((type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.TypeParameter)) !== 0) {
    return true;
  }
  if (checkerArrayOrTupleType(checker, type)) {
    return true;
  }
  const symbolName = checkerCollectionSymbolName(type);
  if (symbolName === 'Map' || symbolName === 'ReadonlyMap' || symbolName === 'Set' || symbolName === 'ReadonlySet') {
    return true;
  }
  if ((type.flags & (ts.TypeFlags.Object | ts.TypeFlags.NonPrimitive)) === 0) {
    return false;
  }
  const apparentType = checker.getApparentType(type);
  if (type.getCallSignatures().length > 0 || apparentType.getCallSignatures().length > 0) {
    return false;
  }
  if (checkerTypeHasNowrapClassDecorator(checker, type)) {
    return false;
  }
  return !checkerTypeHasDefaultLibraryNonPlainObjectBrand(checker, type);
}

function checkerTypeHasDefaultLibraryNonPlainObjectBrand(
  checker: ts.TypeChecker,
  type: ts.Type,
  seen: Set<ts.Type> = new Set(),
): boolean {
  if (seen.has(type)) {
    return false;
  }
  seen.add(type);
  const apparentType = checker.getApparentType(type);
  // Static approximation of ProxyObservable.canWrap(): runtime wraps Object/Array/Map/Set brands,
  // so known TS default-library object brands such as Date/Error/URL/RegExp leave the proxy chain.
  const symbolName = checkerCollectionSymbolName(apparentType)
    ?? type.getSymbol()?.getName()
    ?? apparentType.getSymbol()?.getName()
    ?? null;
  if (symbolName != null
    && symbolName !== '__type'
    && symbolName !== 'Object'
    && symbolName !== 'ObjectConstructor'
    && checkerTypeHasDefaultLibraryDeclaration(type, apparentType)) {
    return true;
  }
  return checkerBaseTypes(checker, type).some((baseType) =>
    checkerTypeHasDefaultLibraryNonPlainObjectBrand(checker, baseType, seen)
  );
}

function checkerTypeHasDefaultLibraryDeclaration(
  type: ts.Type,
  apparentType: ts.Type,
): boolean {
  const declarations = [
    ...(type.getSymbol()?.declarations ?? []),
    ...(apparentType.getSymbol()?.declarations ?? []),
  ];
  return declarations.some((declaration) =>
    sourceFileIsTypeScriptDefaultLibrary(declaration.getSourceFile())
  );
}

function sourceFileIsTypeScriptDefaultLibrary(
  sourceFile: ts.SourceFile,
): boolean {
  return /(?:^|[/\\])typescript[/\\]lib[/\\]lib\.[^/\\]+\.d\.ts$/.test(sourceFile.fileName);
}

function checkerTypePropertyHasNowrapDecorator(
  checker: ts.TypeChecker,
  type: ts.Type,
  propertyName: string,
  seen: Set<ts.Type> = new Set(),
): boolean {
  if (type.isUnion()) {
    return type.types
      .filter((part) => !checkerNullishType(checker, part))
      .some((part) => checkerTypePropertyHasNowrapDecorator(checker, part, propertyName, seen));
  }
  if (seen.has(type)) {
    return false;
  }
  seen.add(type);
  const property = checkerPropertySymbol(checker, type, propertyName);
  if (declarationsHaveNowrapDecorator(property?.declarations)) {
    return true;
  }
  return checkerBaseTypes(checker, type).some((baseType) =>
    checkerTypePropertyHasNowrapDecorator(checker, baseType, propertyName, seen)
  );
}

function checkerTypeHasNowrapClassDecorator(
  checker: ts.TypeChecker,
  type: ts.Type,
  seen: Set<ts.Type> = new Set(),
): boolean {
  if (type.isUnion()) {
    return type.types
      .filter((part) => !checkerNullishType(checker, part))
      .some((part) => checkerTypeHasNowrapClassDecorator(checker, part, seen));
  }
  if (seen.has(type)) {
    return false;
  }
  seen.add(type);
  const apparentType = checker.getApparentType(type);
  const symbols = [
    type.getSymbol() ?? null,
    apparentType.getSymbol() ?? null,
  ];
  for (const symbol of symbols) {
    if (declarationsHaveNowrapDecorator(symbol?.declarations)) {
      return true;
    }
  }
  return checkerBaseTypes(checker, type).some((baseType) =>
    checkerTypeHasNowrapClassDecorator(checker, baseType, seen)
  );
}

function declarationsHaveNowrapDecorator(
  declarations: readonly ts.Declaration[] | undefined,
): boolean {
  return declarations?.some((declaration) =>
    ts.canHaveDecorators(declaration)
    && (ts.getDecorators(declaration) ?? []).some((decorator) => decoratorIsNowrap(decorator))
  ) ?? false;
}

function decoratorIsNowrap(
  decorator: ts.Decorator,
): boolean {
  const expression = unwrapExpression(decorator.expression);
  const callee = ts.isCallExpression(expression)
    ? expression.expression
    : expression;
  return readImportedExportName(
    callee,
    nowrapBindingsForSourceFile(decorator.getSourceFile()),
    true,
  ) === 'nowrap';
}

function nowrapBindingsForSourceFile(
  sourceFile: ts.SourceFile,
): SourceImportBindings {
  let bindings = nowrapImportBindings.get(sourceFile);
  if (bindings == null) {
    bindings = readSourceImportBindings(
      sourceFile,
      aureliaNowrapDecoratorModules,
      aureliaNowrapDecoratorExports,
    );
    nowrapImportBindings.set(sourceFile, bindings);
  }
  return bindings;
}
