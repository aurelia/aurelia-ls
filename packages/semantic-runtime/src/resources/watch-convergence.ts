import path from 'node:path';
import ts from 'typescript';
import { SourceSpanRole } from '../kernel/address.js';
import type {
  AddressHandle,
  IdentityHandle,
  ProvenanceHandle,
} from '../kernel/handles.js';
import type {
  KernelStore,
  KernelStoreRecord,
} from '../kernel/store.js';
import { OpenSeamReasonKind } from '../kernel/open-seam.js';
import type { EvaluationRead } from '../evaluation/expression-reader.js';
import {
  closedStaticValueMemberValue,
  readStaticOwnProperty,
  readStaticValueProperty,
} from '../evaluation/property-access.js';
import { hasStaticModifier, unwrapExpression } from '../evaluation/ts-syntax.js';
import {
  EvaluationObjectPropertyPresence,
  EvaluationObjectPropertyState,
  EvaluationValueKind,
  type EvaluationValue,
} from '../evaluation/values.js';
import { checkerPropertySymbol } from '../type-system/checker-node-helpers.js';
import {
  checkerValueCallability,
  CheckerValueCallabilityKind,
} from '../type-system/checker-signature-parameters.js';
import { ResourceFrameworkErrorCode } from './framework-error-code.js';
import {
  type ResourceIssue,
  ResourceIssueKind,
  ResourceIssuePhase,
} from './resource-issue.js';
import {
  type ResourceIssuePublication,
  ResourceIssuePublisher,
} from './resource-issue-publication.js';
import { notificationDecorator } from '../observation/notification-decorator.js';
import { hasMetadataDecoratorOwner, readDecoratorCalleeName } from './resource-field-readers.js';
import type { ResourceRecognitionContext } from './resource-recognition-context.js';
import { ResourceTargetReference } from './resource-reference.js';
import {
  ConvergenceOpen,
  convergenceOpenForReadPressure,
  decoratorCallNamed,
  memberName,
  memberNameNode,
  nullableConvergenceOpenForNode,
  nullableConvergenceOpenForRead,
  readObjectProperty,
  targetReferenceForFunction,
} from './resource-convergence-support.js';
import {
  sourceSpanAddressForNode,
  templateCarrierExpression,
} from './resource-source-address.js';
import {
  WatchCallbackDefinition,
  WatchCallbackKind,
  WatchContributionKind,
  WatchDefinition,
  WatchDefinitionContribution,
  WatchExpressionDefinition,
  WatchExpressionKind,
  WatchFlushMode,
  WatchPropertyKeyDefinition,
  WatchPropertyKeyKind,
} from './watch-definition.js';

export class WatchRead {
  constructor(
    readonly watches: readonly WatchDefinition[],
    readonly contributions: readonly WatchDefinitionContribution[],
    readonly open: readonly ConvergenceOpen[],
    readonly records: readonly KernelStoreRecord[] = [],
    readonly issues: readonly ResourceIssue[] = [],
  ) {}
}

export const enum WatchDefinitionObjectWatchesPolicy {
  Include = 'include',
  Ignore = 'ignore',
}

class WatchEntryRead {
  constructor(
    readonly watch: WatchDefinition | null,
    readonly contribution: WatchDefinitionContribution | null,
    readonly open: ConvergenceOpen | null,
    readonly records: readonly KernelStoreRecord[] = [],
    readonly issues: readonly ResourceIssue[] = [],
  ) {}
}

class WatchFlushRead {
  constructor(
    readonly value: WatchFlushMode | null,
    readonly read: EvaluationRead<EvaluationValue> | null,
    readonly open: ConvergenceOpen | null,
  ) {}
}

export function readWatches(
  store: KernelStore,
  context: ResourceRecognitionContext,
  local: string,
  definitionExpression: ts.Expression | null,
  targetClass: ts.ClassLikeDeclarationBase | null,
  ownerIdentityHandle: IdentityHandle | null,
  provenanceHandle: ProvenanceHandle,
  definitionObjectWatchesPolicy: WatchDefinitionObjectWatchesPolicy = WatchDefinitionObjectWatchesPolicy.Include,
): WatchRead {
  const publisher = new ResourceIssuePublisher(store);
  const chain = targetClass == null ? [] : context.typeSystem?.readClassPrototypeChain(targetClass) ?? [targetClass];
  const reads = [
    ...(definitionObjectWatchesPolicy === WatchDefinitionObjectWatchesPolicy.Include
      ? readWatchListValue(
        store,
        context,
        publisher,
        `${local}:definition-object`,
        readObjectProperty(context.expressionReader, definitionExpression, 'watches'),
        targetClass,
        ownerIdentityHandle,
        provenanceHandle,
        WatchContributionKind.DefinitionObject,
      )
      : []),
    ...readDecoratorWatches(store, context, publisher, `${local}:decorator`, chain, ownerIdentityHandle, provenanceHandle),
    ...readStaticWatches(store, context, publisher, `${local}:static`, chain, ownerIdentityHandle, provenanceHandle),
  ];
  return watchReadFromEntries(reads);
}

function openWatchEntry(summary: string, node: ts.Node): WatchEntryRead {
  return new WatchEntryRead(null, null, new ConvergenceOpen(summary, node, [OpenSeamReasonKind.ResourceWatchOpen]));
}

function watchReadFromEntries(reads: readonly WatchEntryRead[]): WatchRead {
  const watches: WatchDefinition[] = [];
  const contributions: WatchDefinitionContribution[] = [];
  const open: ConvergenceOpen[] = [];
  const records: KernelStoreRecord[] = [];
  const issues: ResourceIssue[] = [];
  for (const read of reads) {
    if (read.watch != null) {
      watches.push(read.watch);
    }
    if (read.contribution != null) {
      contributions.push(read.contribution);
    }
    if (read.open != null) {
      open.push(read.open);
    }
    records.push(...read.records);
    issues.push(...read.issues);
  }
  return new WatchRead(watches, contributions, open, records, issues);
}

function readDecoratorWatches(
  store: KernelStore,
  context: ResourceRecognitionContext,
  publisher: ResourceIssuePublisher,
  local: string,
  chain: readonly ts.ClassLikeDeclarationBase[],
  ownerIdentityHandle: IdentityHandle | null,
  provenanceHandle: ProvenanceHandle,
): readonly WatchEntryRead[] {
  const target = chain[0];
  if (!target) return [];
  const entries: WatchEntryRead[] = [];
  const baseFirst = context.watchInheritance === 'enabled';
  // Watch.getDefinitions walks own metadata base first. This is additive,
  // unlike the normal static lookup of Type.watches, even across a class
  // with no own decorators.
  for (let depth = chain.length - 1; depth >= 0; --depth) {
    const owner = chain[depth]!;
    const inherited = owner !== target;
    const source = context.readAdmittedNodeContext(owner);
    const prefix = inherited ? `${local}:base:${depth}` : local;
    const read = (member: ts.ClassElement | null) => {
      const node = member ?? owner;
      if (!ts.canHaveDecorators(node)) return;
      const decorators = ts.getDecorators(node);
      if (!decorators) return;
      // Stacked decorators apply bottom-up. Keep the legacy projection
      // order where registration still runs from instance initializers.
      for (let i = 0; i < decorators.length; ++i) {
        const index = baseFirst ? decorators.length - 1 - i : i;
        const decorator = decorators[index]!;
        const call = decorator.expression;
        if (!ts.isCallExpression(call)) continue;
        const types = (source ?? context).typeSystem;
        const kind = types && notificationDecorator(types, call.expression);
        if (kind === 'other' || kind === 'observable' || kind === 'wrapped-observable') continue;
        if (kind == null && !decoratorCallNamed(decorator, 'watch')) continue;
        if (inherited && member && (!ts.isMethodDeclaration(member) || hasStaticModifier(member))) continue;
        if (!source || kind === 'open' || kind === 'wrapped-watch' || (kind == null && inherited)) {
          entries.push(openWatchEntry('Cannot close a possible watch through a decorator wrapper or unavailable source.', decorator));
          continue;
        }
        if (inherited) {
          const state = observeWatchRegistration(context, decorator, owner, target, member ? 'method' : 'class');
          if (state !== 'enabled') {
            if (state === 'unknown') entries.push(openWatchEntry('Inherited watch ownership is not established.', decorator));
            else if (member) entries.push(openWatchEntry('Inherited method watch registration depends on construction order.', decorator));
            continue;
          }
        } else if (kind === 'watch' && !member && chain.length > 1) {
          const base = decoratedResourceBase(context, chain);
          if (base) observeWatchRegistration(context, decorator, owner, base, 'subclass');
        }
        entries.push(member
          ? readMethodWatchDecorator(store, source, publisher, `${prefix}:member:${memberName(member) ?? member.pos}:${index}`,
            call, member, target, inherited, ownerIdentityHandle, provenanceHandle)
          : readClassWatchDecorator(store, source, publisher, `${prefix}:class:${index}`,
            call, owner, target, ownerIdentityHandle, provenanceHandle));
      }
    };
    if (!baseFirst) read(null);
    for (const member of owner.members) read(member);
    if (baseFirst) read(null);
  }
  return entries;
}

// In the legacy decorator, isElementType/isAttributeType can reach
// an already defined base before the subclass initializer.
function decoratedResourceBase(context: ResourceRecognitionContext, chain: readonly ts.ClassLikeDeclarationBase[]) {
  for (const candidate of chain.slice(1)) {
    const source = context.readAdmittedNodeContext(candidate);
    if (!source || !ts.canHaveDecorators(candidate)) continue;
    for (const item of ts.getDecorators(candidate) ?? []) {
      if (!ts.isCallExpression(item.expression)) continue;
      const name = readDecoratorCalleeName(item, source);
      if (name === 'customElement' || name === 'customAttribute') return candidate;
    }
  }
  return null;
}

type WatchOrigin = 'method' | 'class' | 'subclass';
type WatchInheritance = ResourceRecognitionContext['watchInheritance'];

/** Compare registration, not callback execution. A decorator can have
 * several independently located receivers, including same-named classes. */
function observeWatchRegistration(
  context: ResourceRecognitionContext,
  decorator: ts.Decorator,
  owner: ts.ClassLikeDeclarationBase,
  receiver: ts.ClassLikeDeclarationBase,
  origin: WatchOrigin,
): WatchInheritance {
  const declaring = context.readAdmittedNodeContext(owner);
  const receiving = context.readAdmittedNodeContext(receiver);
  const state = declaring && receiving && declaring.metadataOwner === context.metadataOwner
    && receiving.metadataOwner === context.metadataOwner && declaring.watchInheritance === context.watchInheritance
    && receiving.watchInheritance === context.watchInheritance && hasMetadataDecoratorOwner(declaring, decorator)
    && hasResourceDecoratorOwner(receiving, receiver) ? context.watchInheritance : 'unknown';
  const label = receiver.name?.text ?? 'the receiving class';
  const site = receiver.name ?? receiver;
  const file = (node: ts.Node) => path.resolve(context.projectRootDir ?? '', node.getSourceFile().fileName);
  const filePath = file(site);
  const [value, message] = watchRegistration(state, origin, owner.name?.text ?? 'the declaring class', label);
  context.frameworkObservations.push({
    rule: 'watch-inheritance', filePath: file(decorator), start: decorator.getStart(), end: decorator.end,
    placement: { key: JSON.stringify([filePath, site.getStart(), site.end]), label, filePath, start: site.getStart(), end: site.end },
    value, message, state: state === 'unknown' ? 'unknown' : 'known',
  });
  return state;
}

function hasResourceDecoratorOwner(context: ResourceRecognitionContext, receiver: ts.ClassLikeDeclarationBase): boolean {
  if (!ts.canHaveDecorators(receiver)) return true;
  for (const decorator of ts.getDecorators(receiver) ?? []) {
    const name = readDecoratorCalleeName(decorator, context);
    if ((name === 'customElement' || name === 'customAttribute' || name === 'templateController')
      && !hasMetadataDecoratorOwner(context, decorator)) return false;
  }
  return true;
}

function watchRegistration(state: WatchInheritance, origin: WatchOrigin, owner: string, receiver: string): [string, string] {
  if (state === 'unknown') return ['unknown', `Cannot verify a shared watch implementation for ${owner} and ${receiver}.`];
  if (origin === 'subclass') {
    return state === 'enabled'
      ? ['isolated', `The class @watch on ${owner} is not added to the base definition of ${receiver}.`]
      : ['may-leak', `The class @watch on ${owner} can also be added to the base definition of ${receiver}. Check for an unavailable callback (AUR0506).`];
  }
  if (state === 'enabled') {
    return ['inherited', `${receiver} inherits the ${origin} @watch on ${owner} before its own watches, independent of construction order.`];
  }
  return origin === 'method'
    ? ['first-instance', `The first instance's constructor receives this method @watch on ${owner}. ${receiver} can miss it.`]
    : ['not-inherited', `${receiver} does not inherit this class @watch on ${owner}.`];
}

function readClassWatchDecorator(
  store: KernelStore,
  context: ResourceRecognitionContext,
  publisher: ResourceIssuePublisher,
  local: string,
  call: ts.CallExpression,
  owner: ts.ClassLikeDeclarationBase,
  targetClass: ts.ClassLikeDeclarationBase,
  ownerIdentityHandle: IdentityHandle | null,
  provenanceHandle: ProvenanceHandle,
): WatchEntryRead {
  const expressionIssue = readWatchNullConfigIssue(
    store,
    context,
    publisher,
    `${local}:expression`,
    call.arguments[0] ?? null,
    call,
    ownerIdentityHandle,
    provenanceHandle,
  );
  if (expressionIssue != null) {
    return expressionIssue;
  }
  const callbackIssue = readClassWatchInvalidChangeHandlerIssue(
    store,
    context,
    publisher,
    `${local}:callback`,
    call.arguments[1] ?? null,
    call,
    owner,
    ownerIdentityHandle,
    provenanceHandle,
  );
  if (callbackIssue != null) {
    return callbackIssue;
  }
  return readWatchCall(
    store,
    context,
    publisher,
    local,
    call.arguments[0] ?? null,
    call.arguments[1] ?? null,
    call.arguments[2] ?? null,
    call,
    targetClass,
    owner === targetClass ? WatchContributionKind.Decorator : WatchContributionKind.InheritedMetadata,
    ownerIdentityHandle,
    provenanceHandle,
  );
}

function readMethodWatchDecorator(
  store: KernelStore,
  context: ResourceRecognitionContext,
  publisher: ResourceIssuePublisher,
  local: string,
  call: ts.CallExpression,
  member: ts.ClassElement,
  targetClass: ts.ClassLikeDeclarationBase,
  inherited: boolean,
  ownerIdentityHandle: IdentityHandle | null,
  provenanceHandle: ProvenanceHandle,
): WatchEntryRead {
  const methodName = memberName(member);
  if (methodName == null) return openWatchEntry('The watched callback has a computed name.', member);
  if (!ts.isMethodDeclaration(member) || hasStaticModifier(member)) {
    return publishWatchIssueEntry(
      store,
      context,
      publisher,
      local,
      ResourceIssuePhase.WatchDecorator,
      ResourceIssueKind.WatchNonMethodDecoratorUsage,
      'The @watch decorator can only be used on instance methods.',
      ResourceFrameworkErrorCode.WatchNonMethodDecoratorUsage,
      memberNameNode(member) ?? member,
      SourceSpanRole.Name,
      ownerIdentityHandle,
      provenanceHandle,
    );
  }
  const expressionIssue = readWatchNullConfigIssue(
    store,
    context,
    publisher,
    `${local}:expression`,
    call.arguments[0] ?? null,
    call,
    ownerIdentityHandle,
    provenanceHandle,
  );
  if (expressionIssue != null) {
    return expressionIssue;
  }
  const callbackSource = sourceSpanAddressForNode(store, context, memberNameNode(member) ?? member, `${local}:callback`, SourceSpanRole.Name);
  return readWatchCall(
    store,
    context,
    publisher,
    local,
    call.arguments[0] ?? null,
    // A method decorator captures this declaration's function. A subclass
    // member with the same name is not the callback.
    inherited
      ? new WatchCallbackDefinition(WatchCallbackKind.Function, null, new ResourceTargetReference(
        null, callbackSource?.addressHandle ?? null, methodName, null, context.moduleKey))
      : watchMethodNameExpression(methodName, callbackSource?.addressHandle ?? null),
    call.arguments[1] ?? null,
    call,
    targetClass,
    inherited ? WatchContributionKind.InheritedMetadata : WatchContributionKind.Decorator,
    ownerIdentityHandle,
    provenanceHandle,
    callbackSource?.records ?? [],
  );
}

function readWatchCall(
  store: KernelStore,
  context: ResourceRecognitionContext,
  publisher: ResourceIssuePublisher,
  local: string,
  expressionNode: ts.Expression | null,
  callbackNode: ts.Expression | WatchCallbackDefinition | null,
  optionsNode: ts.Expression | null,
  carrierNode: ts.Node,
  targetClass: ts.ClassLikeDeclarationBase | null,
  contributionKind: WatchContributionKind,
  ownerIdentityHandle: IdentityHandle | null,
  provenanceHandle: ProvenanceHandle,
  extraRecords: readonly KernelStoreRecord[] = [],
): WatchEntryRead {
  if (expressionNode == null || callbackNode == null) {
    return new WatchEntryRead(null, null, new ConvergenceOpen(
      '@watch requires static expression and callback metadata.',
      expressionNode ?? optionsNode ?? carrierNode,
      [OpenSeamReasonKind.ResourceWatchOpen],
    ));
  }
  const expressionSource = sourceSpanAddressForNode(store, context, expressionNode, `${local}:expression`, SourceSpanRole.Value);
  const callbackSource = callbackNode instanceof WatchCallbackDefinition
    ? null
    : sourceSpanAddressForNode(store, context, callbackNode, `${local}:callback`, SourceSpanRole.Value);
  const expressionRead = context.expressionReader.evaluateExpression(expressionNode);
  const expression = readWatchExpression(expressionRead.value, expressionSource?.addressHandle ?? null);
  const callbackRead = callbackNode instanceof WatchCallbackDefinition
    ? null
    : context.expressionReader.evaluateExpression(callbackNode);
  const callback = callbackNode instanceof WatchCallbackDefinition
    ? callbackNode
    : readWatchCallback(callbackRead?.value ?? null, callbackSource?.addressHandle ?? null);
  const flush = readWatchFlush(context, optionsNode);
  if (expression == null || callback == null || flush.value == null) {
    const read = expression == null
      ? expressionRead
      : callback == null
      ? callbackRead
      : flush.read;
    return new WatchEntryRead(null, null, read == null
      ? nullableConvergenceOpenForNode('Watch metadata did not close to a static expression, callback, and flush mode.', optionsNode ?? expressionNode, [OpenSeamReasonKind.ResourceWatchOpen])
      : nullableConvergenceOpenForRead('Watch metadata did not close to a static expression, callback, and flush mode.', read, [OpenSeamReasonKind.ResourceWatchOpen]));
  }
  const entry = watchEntry(
    store,
    context,
    publisher,
    local,
    expression,
    callback,
    flush.value,
    contributionKind,
    targetClass,
    ownerIdentityHandle,
    provenanceHandle,
    [...extraRecords, ...expressionSource?.records ?? [], ...callbackSource?.records ?? []],
  );
  return flush.open == null
    ? entry
    : new WatchEntryRead(
        entry.watch,
        entry.contribution,
        flush.open,
        entry.records,
        entry.issues,
      );
}

function readWatchNullConfigIssue(
  store: KernelStore,
  context: ResourceRecognitionContext,
  publisher: ResourceIssuePublisher,
  local: string,
  expressionNode: ts.Expression | null,
  carrierNode: ts.Node,
  ownerIdentityHandle: IdentityHandle | null,
  provenanceHandle: ProvenanceHandle,
): WatchEntryRead | null {
  if (expressionNode != null) {
    const value = context.expressionReader.evaluateExpression(expressionNode).value;
    if (value?.kind !== EvaluationValueKind.Null && value?.kind !== EvaluationValueKind.Undefined) {
      return null;
    }
  }
  return publishWatchIssueEntry(
    store,
    context,
    publisher,
    local,
    ResourceIssuePhase.WatchDecorator,
    ResourceIssueKind.WatchNullConfig,
    '@watch requires a non-null expression or property key.',
    ResourceFrameworkErrorCode.WatchNullConfig,
    expressionNode ?? carrierNode,
    SourceSpanRole.Value,
    ownerIdentityHandle,
    provenanceHandle,
  );
}

function readClassWatchInvalidChangeHandlerIssue(
  store: KernelStore,
  context: ResourceRecognitionContext,
  publisher: ResourceIssuePublisher,
  local: string,
  callbackNode: ts.Expression | null,
  carrierNode: ts.Node,
  targetClass: ts.ClassLikeDeclarationBase,
  ownerIdentityHandle: IdentityHandle | null,
  provenanceHandle: ProvenanceHandle,
): WatchEntryRead | null {
  if (callbackNode == null) {
    return publishWatchIssueEntry(
      store,
      context,
      publisher,
      local,
      ResourceIssuePhase.WatchDecorator,
      ResourceIssueKind.WatchInvalidChangeHandler,
      'Class @watch requires a callable callback or a method name present on the prototype.',
      ResourceFrameworkErrorCode.WatchInvalidChangeHandler,
      carrierNode,
      SourceSpanRole.Value,
      ownerIdentityHandle,
      provenanceHandle,
    );
  }
  const callbackRead = context.expressionReader.evaluateExpression(callbackNode);
  const callback = readWatchCallback(callbackRead.value, null);
  if (callback == null) {
    if (callbackRead.value == null) {
      return new WatchEntryRead(
        null,
        null,
        nullableConvergenceOpenForRead(
          'Class @watch callback metadata evaluation did not produce a value.',
          callbackRead,
          [OpenSeamReasonKind.ResourceWatchOpen],
        ),
      );
    }
    return publishWatchIssueEntry(
      store,
      context,
      publisher,
      local,
      ResourceIssuePhase.WatchDecorator,
      ResourceIssueKind.WatchInvalidChangeHandler,
      'Class @watch callback metadata did not close to a function or prototype method name.',
      ResourceFrameworkErrorCode.WatchInvalidChangeHandler,
      callbackNode,
      SourceSpanRole.Value,
      ownerIdentityHandle,
      provenanceHandle,
    );
  }
  if (callback.kind === WatchCallbackKind.Function) {
    return null;
  }
  const propertyName = watchPropertyKeyText(callback.methodName);
  if (propertyName == null) {
    return publishWatchIssueEntry(
      store,
      context,
      publisher,
      local,
      ResourceIssuePhase.WatchDecorator,
      ResourceIssueKind.WatchInvalidChangeHandler,
      'Class @watch callback method name could not be reduced to a prototype property key.',
      ResourceFrameworkErrorCode.WatchInvalidChangeHandler,
      callbackNode,
      SourceSpanRole.Value,
      ownerIdentityHandle,
      provenanceHandle,
    );
  }
  return readPrototypeCallbackState(context, targetClass, propertyName) === WatchCallbackResolution.Missing
    ? publishWatchIssueEntry(
      store,
      context,
      publisher,
      local,
      ResourceIssuePhase.WatchDecorator,
      ResourceIssueKind.WatchInvalidChangeHandler,
      `Class @watch callback '${propertyName}' is not present on the resource prototype.`,
      ResourceFrameworkErrorCode.WatchInvalidChangeHandler,
      callbackNode,
      SourceSpanRole.Value,
      ownerIdentityHandle,
      provenanceHandle,
    )
    : null;
}

function readControllerWatchInvalidCallbackIssue(
  store: KernelStore,
  context: ResourceRecognitionContext,
  publisher: ResourceIssuePublisher,
  local: string,
  callback: WatchCallbackDefinition,
  targetClass: ts.ClassLikeDeclarationBase | null,
  ownerIdentityHandle: IdentityHandle | null,
  provenanceHandle: ProvenanceHandle,
): ResourceIssuePublication | null {
  if (targetClass == null || callback.kind !== WatchCallbackKind.MethodName) {
    return null;
  }
  const propertyName = watchPropertyKeyText(callback.methodName);
  if (propertyName == null) {
    return null;
  }
  const state = readInstanceCallbackState(context, targetClass, propertyName);
  if (state !== WatchCallbackResolution.Missing && state !== WatchCallbackResolution.NonCallable) {
    return null;
  }
  return publisher.publish(
    `${local}:issue`,
    context.projectKey,
    ownerIdentityHandle,
    provenanceHandle,
    ResourceIssuePhase.WatchMetadata,
    ResourceIssueKind.ControllerWatchInvalidCallback,
    state === WatchCallbackResolution.Missing
      ? `Watch callback '${propertyName}' is not declared on the resource instance.`
      : `Watch callback '${propertyName}' is not callable on the resource instance.`,
    ResourceFrameworkErrorCode.ControllerWatchInvalidCallback,
    callback.methodName?.target?.addressHandle ?? null,
    [],
  );
}

function publishWatchIssueEntry(
  store: KernelStore,
  context: ResourceRecognitionContext,
  publisher: ResourceIssuePublisher,
  local: string,
  phase: ResourceIssuePhase,
  issueKind: ResourceIssueKind,
  message: string,
  frameworkErrorCode: string,
  sourceNode: ts.Node,
  sourceRole: SourceSpanRole,
  ownerIdentityHandle: IdentityHandle | null,
  provenanceHandle: ProvenanceHandle,
): WatchEntryRead {
  const source = sourceSpanAddressForNode(store, context, sourceNode, `${local}:source`, sourceRole);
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
  return new WatchEntryRead(
    null,
    null,
    null,
    [...source?.records ?? [], ...publication.records],
    [publication.issue],
  );
}

const enum WatchCallbackResolution {
  Callable = 'callable',
  NonCallable = 'non-callable',
  Missing = 'missing',
  Unknown = 'unknown',
}

function readPrototypeCallbackState(
  context: ResourceRecognitionContext,
  targetClass: ts.ClassLikeDeclarationBase,
  propertyName: string,
): WatchCallbackResolution {
  if (context.typeSystem == null) {
    return WatchCallbackResolution.Unknown;
  }
  const symbol = readInstanceMemberSymbol(context, targetClass, propertyName);
  if (symbol == null) {
    return WatchCallbackResolution.Missing;
  }
  return hasPrototypeMemberDeclaration(symbol)
    ? readMemberCallableState(context, targetClass, symbol)
    : WatchCallbackResolution.Missing;
}

function readInstanceCallbackState(
  context: ResourceRecognitionContext,
  targetClass: ts.ClassLikeDeclarationBase,
  propertyName: string,
): WatchCallbackResolution {
  if (context.typeSystem == null) {
    return WatchCallbackResolution.Unknown;
  }
  const symbol = readInstanceMemberSymbol(context, targetClass, propertyName);
  return symbol == null
    ? WatchCallbackResolution.Missing
    : readMemberCallableState(context, targetClass, symbol);
}

function readInstanceMemberSymbol(
  context: ResourceRecognitionContext,
  targetClass: ts.ClassLikeDeclarationBase,
  propertyName: string,
): ts.Symbol | null {
  if (context.typeSystem == null) {
    return null;
  }
  const instanceType = context.typeSystem.readRuntimeTargetType(targetClass);
  if (instanceType == null) {
    return null;
  }
  const checker = context.typeSystem.checker;
  return checkerPropertySymbol(checker, instanceType, propertyName);
}

function hasPrototypeMemberDeclaration(symbol: ts.Symbol): boolean {
  return (symbol.declarations ?? []).some((declaration) =>
    ts.isMethodDeclaration(declaration)
    || ts.isGetAccessorDeclaration(declaration)
    || ts.isSetAccessorDeclaration(declaration)
    || ts.isMethodSignature(declaration)
  );
}

function readMemberCallableState(
  context: ResourceRecognitionContext,
  targetClass: ts.ClassLikeDeclarationBase,
  symbol: ts.Symbol,
): WatchCallbackResolution {
  if (context.typeSystem == null) {
    return WatchCallbackResolution.Unknown;
  }
  const type = context.typeSystem.readProgramTypeOfSymbolAtLocation(symbol, targetClass);
  if (type == null) {
    return WatchCallbackResolution.Unknown;
  }
  switch (checkerValueCallability(context.typeSystem.checker, type).kind) {
    case CheckerValueCallabilityKind.Callable:
      return WatchCallbackResolution.Callable;
    case CheckerValueCallabilityKind.NonCallable:
      return WatchCallbackResolution.NonCallable;
    case CheckerValueCallabilityKind.Open:
      return WatchCallbackResolution.Unknown;
  }
}

function watchPropertyKeyText(propertyKey: WatchPropertyKeyDefinition | null): string | null {
  return propertyKey?.text ?? null;
}

function watchMethodNameExpression(methodName: string, addressHandle: AddressHandle | null): WatchCallbackDefinition {
  return new WatchCallbackDefinition(
    WatchCallbackKind.MethodName,
    new WatchPropertyKeyDefinition(WatchPropertyKeyKind.String, methodName, null, new ResourceTargetReference(null, addressHandle, methodName)),
  );
}

/** A computed key was evaluated when the class was created. Replaying a mutable
 * identifier against the end-of-module environment can select the wrong key. */
function computedWatchSlot(
  context: ResourceRecognitionContext,
  owner: ts.ClassLikeDeclarationBase,
  member: ts.ClassElement,
  name: ts.ComputedPropertyName,
): boolean | null {
  const key = unwrapExpression(name.expression);
  if (ts.isStringLiteralLike(key)) return key.text === 'watches';
  if (ts.isNumericLiteral(key)) return false;
  const value = owner.name && context.evaluation.environment.readValue(owner.name.text);
  if (value?.kind === EvaluationValueKind.Class && value.declaration === owner) {
    for (const slot of value.properties.values()) {
      if (slot.node === member && slot.state === EvaluationObjectPropertyState.Closed
        && slot.presence === EvaluationObjectPropertyPresence.Present) return slot.name === 'watches';
    }
  }
  // Symbol.toStringTag and friends are disjoint from string keys. Require
  // the actual global and library property, not a local object named Symbol.
  const types = context.typeSystem;
  if (types && ts.isPropertyAccessExpression(key) && ts.isIdentifier(key.expression) && key.expression.text === 'Symbol') {
    const global = types.readProgramSymbolAtLocation(key.expression)?.valueDeclaration;
    const property = types.readProgramSymbolAtLocation(key.name)?.valueDeclaration;
    const type = types.readProgramTypeAtLocation(key);
    if (global && property && type && (type.flags & ts.TypeFlags.ESSymbolLike) !== 0
      && types.program.isSourceFileDefaultLibrary(global.getSourceFile())
      && types.program.isSourceFileDefaultLibrary(property.getSourceFile())) return false;
  }
  return null;
}

function readStaticWatches(
  store: KernelStore,
  context: ResourceRecognitionContext,
  publisher: ResourceIssuePublisher,
  local: string,
  chain: readonly ts.ClassLikeDeclarationBase[],
  ownerIdentityHandle: IdentityHandle | null,
  provenanceHandle: ProvenanceHandle,
): readonly WatchEntryRead[] {
  for (const owner of chain) {
    let member: ts.ClassElement | undefined;
    for (const candidate of owner.members) {
      if (!hasStaticModifier(candidate) || !candidate.name) continue;
      const selected = ts.isComputedPropertyName(candidate.name)
        ? computedWatchSlot(context.readNodeContext(owner), owner, candidate, candidate.name)
        : memberName(candidate) === 'watches';
      if (selected == null) return [openWatchEntry('A computed static key can shadow the watch list.', candidate)];
      if (!selected) continue;
      if (member) return [openWatchEntry('Multiple declarations can supply the static watch list.', candidate)];
      member = candidate;
    }
    if (!member) continue;
    if (!ts.isPropertyDeclaration(member) || !member.initializer) {
      return [openWatchEntry('Static watches are not an initialized field.', member)];
    }
    const owningContext = context.readNodeContext(owner);
    return readWatchListValue(store, owningContext, publisher, local,
      owningContext.expressionReader.evaluateExpression(member.initializer), chain[0]!, ownerIdentityHandle,
      provenanceHandle, WatchContributionKind.StaticWatches);
  }
  return [];
}

function readWatchListValue(
  store: KernelStore,
  context: ResourceRecognitionContext,
  publisher: ResourceIssuePublisher,
  local: string,
  read: EvaluationRead<EvaluationValue> | null,
  targetClass: ts.ClassLikeDeclarationBase | null,
  ownerIdentityHandle: IdentityHandle | null,
  provenanceHandle: ProvenanceHandle,
  contributionKind: WatchContributionKind,
): readonly WatchEntryRead[] {
  const value = read?.value;
  if (read == null) {
    return [];
  }
  if (value?.kind === EvaluationValueKind.Undefined) {
    return watchReadPressure('Watch list evaluation remained open.', read);
  }
  if (value == null) {
    return [new WatchEntryRead(
      null,
      null,
      nullableConvergenceOpenForRead(
        'Watch list evaluation did not produce a value.',
        read,
        [OpenSeamReasonKind.ResourceWatchOpen],
      ),
    )];
  }
  if (value.kind !== EvaluationValueKind.Array) {
    return [new WatchEntryRead(null, null, nullableConvergenceOpenForRead('Watch list did not close to a static array.', read, [OpenSeamReasonKind.ResourceWatchOpen]))];
  }
  const entries = value.elements.map((element, index) =>
    readWatchListEntry(store, context, publisher, `${local}:array:${index}`, element.value, element.expression, targetClass, ownerIdentityHandle, provenanceHandle, contributionKind)
  );
  return value.mayHaveUnknownElements || value.mayHaveUnknownOrder
    ? [...entries, new WatchEntryRead(
        null,
        null,
        nullableConvergenceOpenForRead(
          'Watch array includes open spread, hole, or unknown-order entries.',
          read,
          [OpenSeamReasonKind.ResourceWatchOpen],
        ),
      )]
    : [...entries, ...watchReadPressure('Watch array evaluation remained open.', read)];
}

function watchReadPressure(
  summary: string,
  read: EvaluationRead<EvaluationValue>,
): readonly WatchEntryRead[] {
  const open = convergenceOpenForReadPressure(summary, read)[0] ?? null;
  return open == null ? [] : [new WatchEntryRead(null, null,
    nullableConvergenceOpenForRead(summary, read, [OpenSeamReasonKind.ResourceWatchOpen]))];
}

function readWatchListEntry(
  store: KernelStore,
  context: ResourceRecognitionContext,
  publisher: ResourceIssuePublisher,
  local: string,
  value: EvaluationValue,
  node: ts.Expression | null,
  targetClass: ts.ClassLikeDeclarationBase | null,
  ownerIdentityHandle: IdentityHandle | null,
  provenanceHandle: ProvenanceHandle,
  contributionKind: WatchContributionKind,
): WatchEntryRead {
  if (value.kind !== EvaluationValueKind.Object) {
    return new WatchEntryRead(null, null, nullableConvergenceOpenForNode('Watch array entry did not close to a static object.', node, [OpenSeamReasonKind.ResourceWatchOpen]));
  }
  const source = node == null ? null : sourceSpanAddressForNode(store, context, node, local, SourceSpanRole.Value);
  const expressionProperty = readStaticOwnProperty(value, 'expression');
  const callbackProperty = readStaticOwnProperty(value, 'callback');
  const expressionRead = readStaticValueProperty(value, 'expression', node);
  const callbackRead = readStaticValueProperty(value, 'callback', node);
  const flushRead = readStaticValueProperty(value, 'flush', node);
  const expressionValue = closedStaticValueMemberValue(expressionRead);
  const callbackValue = closedStaticValueMemberValue(callbackRead);
  const flushValue = closedStaticValueMemberValue(flushRead);
  const expressionSource = sourceSpanAddressForNode(
    store,
    context,
    watchValueSourceNode(expressionValue, expressionProperty?.node ?? null),
    `${local}:expression`,
    SourceSpanRole.Value,
  );
  const callbackSource = sourceSpanAddressForNode(
    store,
    context,
    watchValueSourceNode(callbackValue, callbackProperty?.node ?? null),
    `${local}:callback`,
    SourceSpanRole.Value,
  );
  const expression = expressionValue != null
    ? readWatchExpression(expressionValue, expressionSource?.addressHandle ?? null)
    : null;
  const callback = callbackValue != null
    ? readWatchCallback(callbackValue, callbackSource?.addressHandle ?? null)
    : null;
  const flush = flushValue != null
    ? readWatchFlushValue(flushValue)
    : null;
  return expression == null || callback == null || flush == null
    ? new WatchEntryRead(null, null, nullableConvergenceOpenForNode('Watch entry did not expose static expression, callback, and flush fields.', node, [OpenSeamReasonKind.ResourceWatchOpen]))
    : watchEntry(
      store,
      context,
      publisher,
      local,
      expression,
      callback,
      flush,
      contributionKind,
      targetClass,
      ownerIdentityHandle,
      provenanceHandle,
      [
        ...source?.records ?? [],
        ...expressionSource?.records ?? [],
        ...callbackSource?.records ?? [],
      ],
    );
}

function watchValueSourceNode(
  value: EvaluationValue | null,
  propertyNode: ts.Node | null,
): ts.Node | null {
  return value?.node
    ?? (propertyNode == null ? null : templateCarrierExpression(propertyNode));
}

function watchEntry(
  store: KernelStore,
  context: ResourceRecognitionContext,
  publisher: ResourceIssuePublisher,
  local: string,
  expression: WatchExpressionDefinition,
  callback: WatchCallbackDefinition,
  flush: WatchFlushMode,
  contributionKind: WatchContributionKind,
  targetClass: ts.ClassLikeDeclarationBase | null,
  ownerIdentityHandle: IdentityHandle | null,
  provenanceHandle: ProvenanceHandle,
  records: readonly KernelStoreRecord[],
): WatchEntryRead {
  const callbackIssue = readControllerWatchInvalidCallbackIssue(
    store,
    context,
    publisher,
    `${local}:callback`,
    callback,
    targetClass,
    ownerIdentityHandle,
    provenanceHandle,
  );
  return new WatchEntryRead(
    new WatchDefinition(expression, callback, flush),
    new WatchDefinitionContribution(contributionKind, expression, callback, flush),
    null,
    [...records, ...callbackIssue?.records ?? []],
    callbackIssue == null ? [] : [callbackIssue.issue],
  );
}

function readWatchExpression(
  value: EvaluationValue | null,
  addressHandle: AddressHandle | null,
): WatchExpressionDefinition | null {
  const propertyKey = readWatchPropertyKey(value, addressHandle);
  if (propertyKey != null) {
    return new WatchExpressionDefinition(WatchExpressionKind.PropertyKey, propertyKey);
  }
  return value?.kind === EvaluationValueKind.Function
    ? new WatchExpressionDefinition(WatchExpressionKind.DependencyCollectionFunction, null, targetReferenceForFunction(value, addressHandle))
    : null;
}

function readWatchCallback(
  value: EvaluationValue | null,
  addressHandle: AddressHandle | null,
): WatchCallbackDefinition | null {
  const propertyKey = readWatchPropertyKey(value, addressHandle);
  if (propertyKey != null) {
    return new WatchCallbackDefinition(WatchCallbackKind.MethodName, propertyKey);
  }
  return value?.kind === EvaluationValueKind.Function
    ? new WatchCallbackDefinition(WatchCallbackKind.Function, null, targetReferenceForFunction(value, addressHandle))
    : null;
}

function readWatchPropertyKey(
  value: EvaluationValue | null,
  addressHandle: AddressHandle | null,
): WatchPropertyKeyDefinition | null {
  if (value?.kind === EvaluationValueKind.String) {
    return new WatchPropertyKeyDefinition(WatchPropertyKeyKind.String, value.value, null, new ResourceTargetReference(null, addressHandle, value.value));
  }
  return value?.kind === EvaluationValueKind.Number
    ? new WatchPropertyKeyDefinition(
        WatchPropertyKeyKind.Number,
        String(value.value),
        value.value,
        new ResourceTargetReference(null, addressHandle, String(value.value)),
      )
    : null;
}

function readWatchFlush(
  context: ResourceRecognitionContext,
  optionsNode: ts.Expression | null,
): WatchFlushRead {
  if (optionsNode == null) {
    return new WatchFlushRead(WatchFlushMode.Async, null, null);
  }
  const read = context.expressionReader.evaluateExpression(optionsNode);
  const value = read.value;
  if (value == null) {
    return new WatchFlushRead(null, read, null);
  }
  if (value.kind === EvaluationValueKind.Undefined) {
    return new WatchFlushRead(
      WatchFlushMode.Async,
      read,
      convergenceOpenForReadPressure('Watch flush metadata evaluation remained open.', read)[0] ?? null,
    );
  }
  if (value.kind !== EvaluationValueKind.Object) {
    return new WatchFlushRead(null, read, null);
  }
  const flushRead = context.expressionReader.readObjectProperty(optionsNode, 'flush');
  return new WatchFlushRead(
    readWatchFlushValue(flushRead.value),
    flushRead,
    convergenceOpenForReadPressure('Watch flush metadata evaluation remained open.', flushRead)[0] ?? null,
  );
}

function readWatchFlushValue(value: EvaluationValue | null): WatchFlushMode | null {
  if (value == null || value.kind === EvaluationValueKind.Undefined) {
    return WatchFlushMode.Async;
  }
  if (value.kind === EvaluationValueKind.String && value.value === 'sync') {
    return WatchFlushMode.Sync;
  }
  if (value.kind === EvaluationValueKind.String && value.value === 'async') {
    return WatchFlushMode.Async;
  }
  return null;
}
