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
import type { KernelPublicationContext } from '../kernel/publication.js';
import { OpenSeamReasonKind } from '../kernel/open-seam.js';
import {
  FieldProvenance,
  compactFieldProvenance,
} from '../kernel/provenance.js';
import type { SourceSpanEvidencePublication } from '../kernel/source-address.js';
import {
  authoredStringLiteralNode,
  EvaluationRead,
  readStaticStringValue,
} from '../evaluation/expression-reader.js';
import { readEvaluationEnumerableOwnEntries } from '../evaluation/enumerable-own-properties.js';
import { unwrapExpression } from '../evaluation/ts-syntax.js';
import {
  closedStaticValueMemberValue,
  readStaticOwnProperty,
  readStaticValueProperty,
  StaticValueMemberReadKind,
} from '../evaluation/property-access.js';
import {
  EvaluationObjectPropertyState,
  EvaluationValueKind,
  readEvaluationCallability,
  type EvaluationObjectValue,
  type EvaluationValue,
} from '../evaluation/values.js';
import { checkerPropertySymbol, checkerValueImportName } from '../type-system/checker-node-helpers.js';
import { bindableDeclarationMember } from '../type-system/checker-type-member-surface.js';
import { CheckerTypeProjector } from '../type-system/checker-projector.js';
import { checkerTypeMemberSourceAddressHandle } from '../type-system/checker-type-member-source.js';
import { TypeSystemProductDetails } from '../type-system/product-details.js';
import { bindableAttributeNameForProperty } from './bindable-attribute.js';
import { hasMetadataDecoratorOwner, readDecoratorCalleeName } from './resource-field-readers.js';
import { hasResourceDecoratorOwner, observeClassMetadata, sameClass } from './metadata-inheritance.js';
import { ResourceCarrierKind, ResourceDefinitionKind } from './resource-kind.js';
import { resourceTargetClassLikeNode } from './resource-observation.js';
import { ResourceTargetReference } from './resource-reference.js';
import {
  BINDABLE_BINDING_MODES,
  BindableBindingMode,
  BindableContributionKind,
  BindableDefinition,
  type BindableDefinitionField,
  type BindableNameOrigin,
  BindableDefinitionContribution,
  BindableSetterDefinition,
  BindableSetterKind,
} from './bindable-definition.js';
import { ResourceFrameworkErrorCode } from './framework-error-code.js';
import {
  type ResourceIssue,
  ResourceIssueKind,
  ResourceIssuePhase,
} from './resource-issue.js';
import { ResourceIssuePublisher } from './resource-issue-publication.js';
import type { ResourceRecognitionContext } from './resource-recognition-context.js';
import {
  convergenceOpenForReadPressure,
  memberName,
  memberNameNode,
  nullableConvergenceOpenForNode,
  nullableConvergenceOpenForRead,
  convergenceReasonKindsForRead,
  convergenceSummaryForObjectUncertainties,
  readNearestStaticClassProperty,
  readObjectProperty,
  readObjectString,
  targetReferenceForFunction,
  ConvergenceOpen,
} from './resource-convergence-support.js';
import {
  sourceSpanEvidenceForNode,
  sourceSpanAddressForNode,
  templateCarrierExpression,
} from './resource-source-address.js';

export interface BindableRead {
  readonly bindables: readonly BindableDefinition[];
  readonly contributions: readonly BindableDefinitionContribution[];
  readonly open: readonly ConvergenceOpen[];
  readonly records: readonly KernelStoreRecord[];
  readonly issues: readonly ResourceIssue[];
}

interface BindableEntryRead {
  readonly declaration?: ts.Node;
  readonly bindable: BindableDefinition | null;
  readonly contribution: BindableDefinitionContribution | null;
  readonly open: ConvergenceOpen | null;
  readonly records: readonly KernelStoreRecord[];
  readonly issues: readonly ResourceIssue[];
}

class ClassBindableDecoratorFrame {
  constructor(
    private readonly store: KernelStore,
    private readonly context: ResourceRecognitionContext,
    private readonly local: string,
    private readonly decorator: ts.Decorator,
    private readonly ownerIdentityHandle: IdentityHandle | null,
    private readonly provenanceHandle: ProvenanceHandle,
    private readonly contributionKind: BindableContributionKind,
  ) {}

  read(): BindableEntryRead | null {
    if (readDecoratorCalleeName(this.decorator, this.context) !== 'bindable') return null;
    const call = this.decorator.expression;
    if (!ts.isCallExpression(call)) {
      return this.publishMissingPropertyNameConfiguration(this.decorator, SourceSpanRole.Name);
    }
    const argument = call.arguments[0] ?? null;
    if (argument == null) {
      return this.publishMissingPropertyNameConfiguration(this.decorator, SourceSpanRole.Name);
    }
    const read = this.context.expressionReader.evaluateExpression(argument);
    const value = read.value;
    const source = sourceSpanEvidenceForNode(this.store, this.context, argument, this.local, SourceSpanRole.Name);
    if (value?.kind === EvaluationValueKind.Null) {
      return this.publishInvalidConfiguration(
        ResourceIssueKind.InvalidBindableDecoratorUsageClassWithoutConfiguration,
        'Class-level @bindable cannot use a null configuration.',
        ResourceFrameworkErrorCode.InvalidBindableDecoratorUsageClassWithoutConfiguration,
        argument,
        SourceSpanRole.Value,
      );
    }
    if (value?.kind === EvaluationValueKind.Undefined) {
      return this.publishMissingPropertyNameConfiguration(argument, SourceSpanRole.Value);
    }
    if (value?.kind === EvaluationValueKind.String) {
      return bindableEntry(this.store, this.context, this.local, value.value, null, this.contributionKind, source);
    }
    if (value?.kind === EvaluationValueKind.Object) {
      return this.readObjectConfiguration(read, value, argument, source);
    }
    return {
      bindable: null,
      contribution: null,
      open: new ConvergenceOpen(
        'Class-level @bindable did not close to a static property name.',
        argument,
        convergenceReasonKindsForRead(read, [OpenSeamReasonKind.ResourceBindableConfigurationOpen]),
      ),
      records: [],
      issues: [],
    };
  }

  private readObjectConfiguration(
    read: EvaluationRead<EvaluationValue>,
    value: EvaluationObjectValue,
    argument: ts.Expression,
    source: SourceSpanEvidencePublication | null,
  ): BindableEntryRead {
    const nameProperty = readStaticOwnProperty(value, 'name');
    const nameRead = readStaticValueProperty(value, 'name', argument);
    const nameValue = closedStaticValueMemberValue(nameRead);
    if (nameValue == null) {
      return bindableReadOpen(
        nameRead.openSeams[0]?.summary
          ?? (nameRead.kind === StaticValueMemberReadKind.Open
            ? nameRead.reason
            : 'Class-level @bindable name getter requires runtime execution.'),
        argument,
      );
    }
    const name = readStaticStringValue(nameValue);
    if (name != null && name.length > 0) {
      const entry = bindableEntry(this.store, this.context, this.local, name, value, this.contributionKind, source);
      return value.mayHaveUnknownProperties
        ? {
          ...entry,
          open: new ConvergenceOpen(
            convergenceSummaryForObjectUncertainties(value, 'Class-level @bindable configuration included open object properties.'),
            argument,
            convergenceReasonKindsForRead(
              new EvaluationRead(value, argument, read.openSeams, read.abruptCompletion),
              [OpenSeamReasonKind.ResourceBindableConfigurationOpen],
            ),
          ),
        }
        : entry;
    }
    if (nameProperty != null && nameValue.kind !== EvaluationValueKind.String) {
      return this.publishInvalidConfiguration(
        ResourceIssueKind.InvalidBindableDecoratorUsageSymbol,
        'Class-level @bindable property names must be strings.',
        ResourceFrameworkErrorCode.InvalidBindableDecoratorUsageSymbol,
        nameProperty.node ?? argument,
        SourceSpanRole.Value,
      );
    }
    return this.publishMissingPropertyNameConfiguration(nameProperty?.node ?? argument, SourceSpanRole.Value);
  }

  private publishMissingPropertyNameConfiguration(
    sourceNode: ts.Node,
    sourceRole: SourceSpanRole,
  ): BindableEntryRead {
    return this.publishInvalidConfiguration(
      ResourceIssueKind.InvalidBindableDecoratorUsageClassWithoutPropertyNameConfiguration,
      'Class-level @bindable must provide a property name in its configuration.',
      ResourceFrameworkErrorCode.InvalidBindableDecoratorUsageClassWithoutPropertyNameConfiguration,
      sourceNode,
      sourceRole,
    );
  }

  private publishInvalidConfiguration(
    issueKind: ResourceIssueKind,
    message: string,
    frameworkErrorCode: string,
    sourceNode: ts.Node,
    sourceRole: SourceSpanRole,
  ): BindableEntryRead {
    return publishBindableIssueEntry(
      this.store,
      this.context,
      this.local,
      issueKind,
      message,
      frameworkErrorCode,
      sourceNode,
      sourceRole,
      this.ownerIdentityHandle,
      this.provenanceHandle,
    );
  }
}

/** A checked same-Program re-read can use the completed declaration
 * targets of its own header. No candidate read or publication is issued. */
export interface PriorBindableTargets {
  readonly bindables: readonly BindableDefinition[];
}

export function readBindables(
  store: KernelStore,
  context: ResourceRecognitionContext,
  local: string,
  definitionExpression: ts.Expression | null,
  targetClass: ts.ClassLikeDeclarationBase | null,
  target: ResourceTargetReference,
  ownerIdentityHandle: IdentityHandle | null,
  provenanceHandle: ProvenanceHandle,
  publication: KernelPublicationContext | PriorBindableTargets,
): BindableRead {
  const classPrototypeChain = readClassPrototypeChain(context, targetClass);
  const bindableMetadataChain = [...classPrototypeChain].reverse();
  const staticBindables = readNearestStaticClassProperty(context, classPrototypeChain, 'bindables');
  const reads: BindableEntryRead[] = [];
  let baseMetadata: ts.ClassLikeDeclarationBase | undefined;
  for (const [index, classNode] of bindableMetadataChain.entries()) {
    const owner = context.readAdmittedNodeContext(classNode);
    if (!owner || !targetClass) continue;
    const own = classNode === targetClass;
    const fields = readDecoratorBindables(store, owner, `${local}:decorator:${index}`, classNode,
      ownerIdentityHandle, provenanceHandle, own ? BindableContributionKind.Decorator : BindableContributionKind.InheritedMetadata);
    if (!own) {
      const declarations = declaredInputs(store, owner, classNode, targetClass, `${local}:inherited:${index}`, provenanceHandle);
      reads.push(...fields, ...declarations);
      if (fields.some(field => field.bindable) || declarations.some(field => field.bindable)) baseMetadata = classNode;
      continue;
    }
    if (baseMetadata && context.metadata) {
      const base = context.readAdmittedNodeContext(baseMetadata);
      const mode = base && base.metadataOwner === owner.metadataOwner && context.metadataOwner === owner.metadataOwner
        && hasResourceDecoratorOwner(owner, classNode) ? context.metadata.bindableInheritance : 'unknown';
      for (const field of fields) {
        const site = field.declaration;
        if (!field.bindable || !site || !ts.isDecorator(site)) continue;
        const parent = baseMetadata.name?.text ?? 'the base';
        const child = targetClass.name?.text ?? 'this subclass';
        observeClassMetadata(context, 'bindable-inheritance', site, baseMetadata,
          hasMetadataDecoratorOwner(owner, site) ? mode : 'unknown',
          `${child} can add '${field.bindable.name}' to ${parent} metadata. Later definitions can read that shared input.`,
          `${child} declares '${field.bindable.name}' without changing ${parent} or its other subclasses.`);
      }
      // The metadata object can be inherited through an otherwise empty
      // parent. Sibling order belongs to that parent, not the ancestor
      // which first installed a bindable.
      const parent = classPrototypeChain[1];
      if (parent && mode !== 'unknown' && context.readAdmittedNodeContext(parent)?.metadataOwner === owner.metadataOwner) {
        reads.push(...earlierSiblingInputs(store, owner, parent, targetClass, mode, local, ownerIdentityHandle, provenanceHandle));
      }
    }
    reads.push(...fields);
  }
  const defaults = readBindableListExpression(store, context.readNodeContext(staticBindables), `${local}:static`,
    staticBindables, provenanceHandle, BindableContributionKind.StaticBindables);
  const declaration = readObjectProperty(context.expressionReader, definitionExpression, 'bindables');
  const explicit = readBindableListValue(store, context, `${local}:definition-object`,
    declaration, provenanceHandle, BindableContributionKind.RuntimePartial);
  if (targetClass && baseMetadata && declaration?.node && explicit.some(row => row.bindable)
    && definitionExpression?.parent && ts.isCallExpression(definitionExpression.parent)
    && ts.isDecorator(definitionExpression.parent.parent)) {
    const decorator = definitionExpression.parent.parent;
    const state = hasMetadataDecoratorOwner(context, decorator)
      && context.readAdmittedNodeContext(baseMetadata)?.metadataOwner === context.metadataOwner
      ? context.metadata?.bindableInheritance : 'unknown';
    const child = targetClass.name?.text ?? 'the subclass';
    const parent = baseMetadata.name?.text ?? 'the base';
    observeClassMetadata(context, 'bindable-inheritance', declaration.node, baseMetadata, state ?? 'unknown',
      `Inputs declared on ${child} can change ${parent} metadata and affect later definitions.`,
      `Inputs declared on ${child} no longer change ${parent} metadata.`);
  }
  // Explicit inputs reserve positions before static defaults but still win
  // over them. Order is observable when spreading into setters.
  const byName = new Map<string, BindableDefinition>();
  for (const group of [reads, explicit, defaults, explicit]) {
    for (const { bindable } of group) if (bindable) byName.set(bindable.name, bindable);
  }
  reads.push(...defaults, ...explicit);
  const contributions: BindableDefinitionContribution[] = [];
  const open: ConvergenceOpen[] = [];
  const records: KernelStoreRecord[] = [];
  const issues: ResourceIssue[] = [];
  for (const read of reads) {
    if (read.contribution != null) {
      contributions.push(read.contribution);
    }
    if (read.open != null) {
      open.push(read.open);
    }
    records.push(...read.records);
    issues.push(...read.issues);
  }
  return {
    bindables: [...byName.values()].map((bindable) => bindableWithMemberTargets(store, publication, target, bindable)),
    contributions,
    open,
    records,
    issues,
  };
}

const metadataModules = new Set(['aurelia', '@aurelia/runtime-html']);

function metadataApi(context: ResourceRecognitionContext, call: ts.CallExpression): string | null {
  const project = context.typeSystem;
  if (!project || !ts.isPropertyAccessExpression(call.expression)) return null;
  const api = project.readProgramNode(call.expression.expression);
  const name = api && checkerValueImportName(api, project.checker, metadataModules);
  return name === 'CustomElement' || name === 'CustomAttribute' ? name : null;
}

function targetsClass(context: ResourceRecognitionContext, call: ts.CallExpression, owner: ts.ClassLikeDeclarationBase): boolean {
  const type = call.arguments[0];
  if (!type || !ts.isIdentifier(type)) return false;
  const value = context.expressionReader.evaluateExpression(type).value;
  return value?.kind === EvaluationValueKind.Class && sameClass(value.declaration, owner);
}

function beforeReceiver(source: ts.Node, receiver: ts.ClassLikeDeclarationBase): boolean {
  return source.getSourceFile().fileName !== receiver.getSourceFile().fileName || source.end < receiver.getStart();
}

/** CustomElement/CustomAttribute.annotate replaces the declared list. Only
 * unconditional, direct calls can supply a declaration at class creation. */
function bindableAnnotation(
  owner: ResourceRecognitionContext, base: ts.ClassLikeDeclarationBase, receiver: ts.ClassLikeDeclarationBase,
): ts.CallExpression | undefined {
  let annotation: ts.CallExpression | undefined;
  for (const statement of owner.sourceFile.statements) {
    if (!ts.isExpressionStatement(statement) || !ts.isCallExpression(statement.expression)) continue;
    const call = statement.expression;
    if (!ts.isPropertyAccessExpression(call.expression) || call.expression.name.text !== 'annotate'
      || call.arguments.length !== 3 || !ts.isStringLiteralLike(call.arguments[1]!) || call.arguments[1].text !== 'bindables'
      || call.getStart() < base.end || !beforeReceiver(call, receiver)
      || !metadataApi(owner, call) || !targetsClass(owner, call, base)) continue;
    annotation = call;
  }
  return annotation;
}

/** Reuse the base's own recognized definition carrier. Static $au is lazy,
 * not a declaration simply because the class has that property. */
function declaredInputs(
  store: KernelStore, owner: ResourceRecognitionContext, base: ts.ClassLikeDeclarationBase,
  receiver: ts.ClassLikeDeclarationBase, local: string, provenance: ProvenanceHandle,
  kind: BindableContributionKind = BindableContributionKind.InheritedMetadata,
): BindableEntryRead[] {
  const entries: BindableEntryRead[] = [];
  const selected = owner.metadataOwner && owner.metadataOwner === owner.readAdmittedNodeContext(receiver)?.metadataOwner
    ? owner.metadata?.bindableInheritance ?? 'unknown' : 'unknown';
  const annotation = kind === BindableContributionKind.InheritedMetadata ? bindableAnnotation(owner, base, receiver) : undefined;
  if (annotation) {
    const options = annotation.arguments[2]!;
    const app = owner.readAdmittedNodeContext(receiver);
    if (app) observeClassMetadata(app, 'bindable-inheritance', annotation, receiver, selected,
      'An inherited bindables annotation can expose option keys as additional inputs. Check the actual property, attribute and setter.',
      'The inherited annotation is normalized by property name. Options such as mode and callback do not declare extra inputs.');
    if (selected === 'enabled') {
      entries.push(...readBindableListExpression(store, owner, `${local}:annotation`, options, provenance, kind));
    } else {
      entries.push(bindableReadOpen('An inherited bindables annotation may not normalize to the declared inputs.', annotation));
    }
  }
  for (const observation of owner.resourceDeclarations(base)) {
    const { definition, sourceNode, definitionNode } = observation;
    if (!definition || (definition.type !== ResourceDefinitionKind.CustomElement
      && definition.type !== ResourceDefinitionKind.CustomAttribute && definition.type !== ResourceDefinitionKind.TemplateController)) continue;
    const target = resourceTargetClassLikeNode(definition.target);
    if (!target || !sameClass(target, base) || !definitionNode || !ts.isExpression(definitionNode)
      || (annotation && sourceNode.end < annotation.end)) continue;
    if (observation.carrierKind === ResourceCarrierKind.Decorator) {
      if (!ts.isDecorator(sourceNode) || !hasMetadataDecoratorOwner(owner, sourceNode)) continue;
    } else if (observation.carrierKind === ResourceCarrierKind.DefineCall) {
      if (!ts.isCallExpression(sourceNode)
        || !ts.isExpressionStatement(sourceNode.parent) || !ts.isSourceFile(sourceNode.parent.parent)
        || !ts.isObjectLiteralExpression(definitionNode) || !beforeReceiver(sourceNode, receiver)) continue;
      const api = metadataApi(owner, sourceNode);
      if (!api) continue;
      const spreads = definitionNode.properties.filter(ts.isSpreadAssignment);
      if (spreads.length > 0) {
        // A shallow copy carries the materializing Type. It must not publish
        // the copy's extra inputs as fresh declarations on that same Type.
        const copied = spreads[0]!.expression;
        if (spreads.length !== 1 || !ts.isCallExpression(copied) || !ts.isPropertyAccessExpression(copied.expression)
          || copied.expression.name.text !== 'getDefinition' || metadataApi(owner, copied) !== api
          || !targetsClass(owner, copied, base) || !definitionNode.properties.some(p =>
            ts.isPropertyAssignment(p) && ts.isIdentifier(p.name) && p.name.text === 'bindables' && p.pos > copied.pos)) continue;
        const app = owner.readAdmittedNodeContext(receiver);
        if (app) observeClassMetadata(app, 'bindable-inheritance', copied, receiver, selected,
          'Inputs on a same-type definition copy can also be inherited by later subclasses.',
          'This copy does not declare inputs on the original class. Declare shared inputs on the base itself.');
        if (selected !== 'disabled') continue;
      }
    } else continue;
    const read = readObjectProperty(owner.expressionReader, definitionNode, 'bindables');
    if (!read) continue;
    for (const row of readBindableListValue(store, owner, `${local}:base:${sourceNode.pos}`, read, provenance, kind)) {
      entries.push({ ...row, declaration: sourceNode });
    }
  }
  return entries;
}

/** Only earlier, unconditionally evaluated declarations in the same module
 * prove the order of writes through the base's metadata object. Module graph
 * iteration order and TypeScript type relationships alone do not. */
function earlierSiblingInputs(
  store: KernelStore, context: ResourceRecognitionContext, base: ts.ClassLikeDeclarationBase,
  receiver: ts.ClassLikeDeclarationBase, mode: 'enabled' | 'disabled', local: string,
  identity: IdentityHandle | null, provenance: ProvenanceHandle,
): BindableEntryRead[] {
  if (!ts.isClassDeclaration(receiver)
    || !ts.getDecorators(receiver)?.some(d => ['customElement', 'customAttribute'].includes(readDecoratorCalleeName(d, context) ?? ''))) return [];
  const entries: BindableEntryRead[] = [];
  for (const candidate of context.earlierSiblings(base, receiver)) {
    const prefix = `${local}:sibling:${candidate.pos}`;
    const fields = [
      ...readDecoratorBindables(store, context, prefix, candidate, identity, provenance, BindableContributionKind.SharedMetadata),
      ...declaredInputs(store, context, candidate, receiver, prefix, provenance, BindableContributionKind.SharedMetadata),
    ];
    for (const entry of fields) {
      const site = entry.declaration;
      if (!site || !entry.bindable) continue;
      // declaredInputs has already checked API identity, target, lexical
      // ordering and unconditional execution for a top-level define call.
      if (ts.isDecorator(site) ? !hasMetadataDecoratorOwner(context, site) : !ts.isCallExpression(site)) continue;
      const input = entry.bindable.attribute;
      const name = receiver.name?.text ?? 'the later component';
      observeClassMetadata(context, 'bindable-inheritance', site, receiver, mode,
        `The earlier sibling shares '${input}' with ${name} through base metadata. Check where the binding writes.`,
        `The sibling no longer supplies '${input}' to ${name}. Check the host and the component separately.`);
      if (mode === 'disabled') entries.push(entry);
    }
  }
  return entries;
}

function readClassPrototypeChain(
  context: ResourceRecognitionContext,
  targetClass: ts.ClassLikeDeclarationBase | null,
): readonly ts.ClassLikeDeclarationBase[] {
  if (targetClass == null) {
    return [];
  }
  return context.typeSystem?.readClassPrototypeChain(targetClass) ?? [targetClass];
}

function readDecoratorBindables(
  store: KernelStore,
  context: ResourceRecognitionContext,
  local: string,
  targetClass: ts.ClassLikeDeclarationBase | null,
  ownerIdentityHandle: IdentityHandle | null,
  provenanceHandle: ProvenanceHandle,
  contributionKind: BindableContributionKind,
): readonly BindableEntryRead[] {
  if (targetClass == null) {
    return [];
  }
  const entries: BindableEntryRead[] = [];
  for (const [index, decorator] of (ts.canHaveDecorators(targetClass) ? ts.getDecorators(targetClass) ?? [] : []).entries()) {
    const entry = readClassBindableDecorator(store, context, `${local}:class:${index}`, decorator, ownerIdentityHandle, provenanceHandle, contributionKind);
    if (entry != null) {
      entries.push({ ...entry, declaration: decorator });
    }
  }
  for (const member of targetClass.members) {
    const propertyName = memberName(member);
    if (!ts.canHaveDecorators(member)) {
      continue;
    }
    for (const [index, decorator] of (ts.getDecorators(member) ?? []).entries()) {
      const memberKey = propertyName ?? `computed@${member.pos}`;
      const entry = readMemberBindableDecorator(store, context, `${local}:member:${memberKey}:${index}`, decorator, member, propertyName, ownerIdentityHandle, provenanceHandle, contributionKind);
      if (entry != null) {
        entries.push({ ...entry, declaration: decorator });
      }
    }
  }
  return entries;
}

function readClassBindableDecorator(
  store: KernelStore,
  context: ResourceRecognitionContext,
  local: string,
  decorator: ts.Decorator,
  ownerIdentityHandle: IdentityHandle | null,
  provenanceHandle: ProvenanceHandle,
  contributionKind: BindableContributionKind,
): BindableEntryRead | null {
  return new ClassBindableDecoratorFrame(
    store,
    context,
    local,
    decorator,
    ownerIdentityHandle,
    provenanceHandle,
    contributionKind,
  ).read();
}

function readMemberBindableDecorator(
  store: KernelStore,
  context: ResourceRecognitionContext,
  local: string,
  decorator: ts.Decorator,
  member: ts.ClassElement,
  propertyName: string | null,
  ownerIdentityHandle: IdentityHandle | null,
  provenanceHandle: ProvenanceHandle,
  contributionKind: BindableContributionKind,
): BindableEntryRead | null {
  if (readDecoratorCalleeName(decorator, context) !== 'bindable') return null;
  const memberKey = memberNameNode(member);
  let nameSource: ts.Node | null = memberKey;
  const expression = decorator.expression;
  if (memberKey != null && ts.isComputedPropertyName(memberKey)) {
    const keyExpression = memberKey.expression;
    const key = context.readNodeContext(keyExpression).expressionReader.evaluateExpression(keyExpression);
    if (key.value?.kind === EvaluationValueKind.String || key.value?.kind === EvaluationValueKind.Number) {
      propertyName = String(key.value.value);
      nameSource = ts.isStringLiteralLike(keyExpression) || ts.isNumericLiteral(keyExpression) ? keyExpression : null;
    } else {
      const type = context.typeSystem?.readProgramTypeAtLocation(keyExpression);
      if (type == null || (type.flags & ts.TypeFlags.ESSymbolLike) === 0) {
        return bindableReadOpen('Computed @bindable property name did not close to an exact key.', key);
      }
      return publishBindableIssueEntry(
        store, context, local, ResourceIssueKind.InvalidBindableDecoratorUsageSymbol,
        '@bindable cannot target a symbol property.', ResourceFrameworkErrorCode.InvalidBindableDecoratorUsageSymbol,
        memberKey, SourceSpanRole.Name, ownerIdentityHandle, provenanceHandle,
      );
    }
  }
  if (propertyName == null) {
    return null;
  }
  const source = sourceSpanEvidenceForNode(store, context, nameSource, local, SourceSpanRole.Name);
  if (!ts.isCallExpression(expression)) {
    return bindableEntry(store, context, local, propertyName, null, contributionKind, source);
  }
  const argument = expression.arguments[0] ?? null;
  if (argument == null) {
    return bindableEntry(store, context, local, propertyName, null, contributionKind, source);
  }
  const read = context.expressionReader.evaluateExpression(argument);
  const value = read.value;
  if (value?.kind === EvaluationValueKind.Object) {
    const entry = bindableEntry(store, context, local, propertyName, value, contributionKind, source);
    return value.mayHaveUnknownProperties
      ? {
        ...entry,
        open: new ConvergenceOpen(
          convergenceSummaryForObjectUncertainties(value, '@bindable(...) configuration included open object properties.'),
          argument,
          convergenceReasonKindsForRead(read, [OpenSeamReasonKind.ResourceBindableConfigurationOpen]),
        ),
      }
      : entry;
  }
  if (value != null && !memberBindableConfigurationMayHaveRuntimeProperties(value.kind)) {
    return bindableEntry(store, context, local, propertyName, null, contributionKind, source);
  }
  {
    const fallback = bindableEntry(
      store,
      context,
      local,
      propertyName,
      null,
      contributionKind,
      source,
      argument,
    );
    return {
      bindable: fallback.bindable,
      contribution: fallback.contribution,
      open: new ConvergenceOpen(
        '@bindable(...) configuration did not close to a static object.',
        argument,
        convergenceReasonKindsForRead(read, [OpenSeamReasonKind.ResourceBindableConfigurationOpen]),
      ),
      records: fallback.records,
      issues: [],
    };
  }
}

function memberBindableConfigurationMayHaveRuntimeProperties(
  valueKind: EvaluationValueKind,
): boolean {
  switch (valueKind) {
    case EvaluationValueKind.Unknown:
    case EvaluationValueKind.BoundaryObject:
    case EvaluationValueKind.BoundaryValue:
    case EvaluationValueKind.Function:
    case EvaluationValueKind.Class:
    case EvaluationValueKind.Instance:
      return true;
    default:
      return false;
  }
}

function readBindableListExpression(
  store: KernelStore,
  context: ResourceRecognitionContext,
  local: string,
  expression: ts.Expression | null,
  provenanceHandle: ProvenanceHandle,
  contributionKind: BindableContributionKind,
): readonly BindableEntryRead[] {
  return expression == null
    ? []
    : readBindableListValue(store, context, local, context.expressionReader.evaluateExpression(expression), provenanceHandle, contributionKind);
}

function readBindableListValue(
  store: KernelStore,
  context: ResourceRecognitionContext,
  local: string,
  read: EvaluationRead<EvaluationValue> | null,
  provenanceHandle: ProvenanceHandle,
  contributionKind: BindableContributionKind,
): readonly BindableEntryRead[] {
  const value = read?.value;
  if (read == null) {
    return [];
  }
  if (value?.kind === EvaluationValueKind.Undefined) {
    return bindableReadPressure('Bindable list evaluation remained open.', read);
  }
  if (value == null) {
    return [bindableReadOpen('Bindable list evaluation did not produce a value.', read)];
  }
  if (value.kind === EvaluationValueKind.Array) {
    const entries = value.elements.map((element, index) => {
      if (element.openSeams.length) {
        return bindableReadOpen('Bindable array entry remained open.', new EvaluationRead(
          element.value, element.expression ?? element.openSeams[0]?.node ?? read.node, element.openSeams,
        ));
      }
      const source = sourceSpanEvidenceForNode(store, context, element.expression, `${local}:array:${index}`, SourceSpanRole.Name);
      if (element.value.kind === EvaluationValueKind.String) {
        return bindableEntry(store, context, `${local}:array:${index}`, element.value.value, null, contributionKind, source);
      }
      if (element.value.kind === EvaluationValueKind.Object) {
        const name = readObjectString(element.value, 'name');
        const entry = name == null
          ? bindableReadOpen('Bindable array entry did not expose a static name.', element.expression)
          : bindableEntry(store, context, `${local}:array:${index}`, name, element.value, contributionKind, source);
        return name != null && element.value.mayHaveUnknownProperties
          ? {
            ...entry,
            open: nullableConvergenceOpenForRead(
              convergenceSummaryForObjectUncertainties(element.value, 'Bindable array entry included open object properties.'),
              new EvaluationRead(element.value, element.expression ?? element.value.node ?? read.node ?? value.node, read.openSeams),
              [OpenSeamReasonKind.ResourceBindableConfigurationOpen],
            ),
          }
          : entry;
      }
      return bindableReadOpen('Bindable array entry did not close to a string or static object.', element.expression);
    });
    if (!value.isDense) {
      return [
        ...entries,
        bindableReadOpen('Bindable array includes open spread, hole, or unknown-order entries.', read),
      ];
    }
    return [...entries, ...bindableReadPressure('Bindable array evaluation remained open.', read)];
  }
  if (value.kind === EvaluationValueKind.Object) {
    const entries: BindableEntryRead[] = [];
    const enumerable = readEvaluationEnumerableOwnEntries(value);
    if (enumerable == null) {
      return [bindableReadOpen('Bindable object properties could not be enumerated.', read)];
    }
    for (const entry of enumerable.entries) {
      if (entry.property?.state === EvaluationObjectPropertyState.Open) {
        continue;
      }
      const source = sourceSpanEvidenceForNode(store, context, entry.sourceNode, `${local}:object:${entry.name}`, SourceSpanRole.Name);
      if (entry.value.kind === EvaluationValueKind.Boolean && entry.value.value === true) {
        entries.push(bindableEntry(store, context, `${local}:object:${entry.name}`, entry.name, null, contributionKind, source));
        continue;
      }
      if (entry.value.kind === EvaluationValueKind.Object) {
        entries.push(bindableEntry(store, context, `${local}:object:${entry.name}`, entry.name, entry.value, contributionKind, source));
        if (entry.value.mayHaveUnknownProperties) {
          entries.push({
            bindable: null,
            contribution: null,
            open: nullableConvergenceOpenForRead(
              convergenceSummaryForObjectUncertainties(entry.value, `Bindable '${entry.name}' configuration included open object properties.`),
              new EvaluationRead(entry.value, entry.sourceNode ?? entry.value.node ?? read.node ?? value.node, read.openSeams),
              [OpenSeamReasonKind.ResourceBindableConfigurationOpen],
            ),
            records: [],
            issues: [],
          });
        }
        continue;
      }
      entries.push(bindableReadOpen(`Bindable '${entry.name}' did not close to true or a static configuration object.`, entry.sourceNode));
    }
    if (enumerable.mayHaveUnknownEntries || enumerable.mayHaveUnknownOrder) {
      entries.push(bindableReadOpen('Bindable object includes open spread or computed property entries.', read));
    } else {
      entries.push(...bindableReadPressure('Bindable object evaluation remained open.', read));
    }
    return entries;
  }
  return [
    bindableReadOpen('Bindable list did not close to a static array or object.', read),
  ];
}

function bindableReadPressure(
  summary: string,
  read: EvaluationRead<EvaluationValue>,
): readonly BindableEntryRead[] {
  const open = convergenceOpenForReadPressure(summary, read)[0] ?? null;
  return open == null
    ? []
    : [{ bindable: null, contribution: null, open, records: [], issues: [] }];
}

function bindableReadOpen(
  summary: string,
  source: ts.Node | EvaluationRead<EvaluationValue> | null,
): BindableEntryRead {
  const open = source instanceof EvaluationRead
    ? nullableConvergenceOpenForRead(summary, source, [OpenSeamReasonKind.ResourceBindableConfigurationOpen])
    : nullableConvergenceOpenForNode(summary, source, [OpenSeamReasonKind.ResourceBindableConfigurationOpen]);
  return { bindable: null, contribution: null, open, records: [], issues: [] };
}

/** BindableDefinition.create uses nullish fallbacks for both names. A
 * missing literal token cannot tell us whether either fallback ran. */
function bindableNameOption(
  partial: EvaluationObjectValue | null,
  field: 'attribute' | 'callback',
  openConfiguration: ts.Expression | null,
): { origin: BindableNameOrigin; value: string | null } {
  if (partial == null) return { origin: openConfiguration == null ? 'default' : 'open', value: null };
  const option = closedStaticValueMemberValue(readStaticValueProperty(partial, field, partial.node));
  if (option?.kind === EvaluationValueKind.Null || option?.kind === EvaluationValueKind.Undefined) {
    return { origin: 'default', value: null };
  }
  const value = option == null ? null : readStaticStringValue(option);
  return { origin: value == null ? 'open' : 'explicit', value };
}

function bindableEntry(
  store: KernelStore,
  context: ResourceRecognitionContext,
  local: string,
  propertyName: string,
  partial: EvaluationObjectValue | null,
  contributionKind: BindableContributionKind,
  source: SourceSpanEvidencePublication | null,
  openConfiguration: ts.Expression | null = null,
): BindableEntryRead {
  const attrOption = bindableNameOption(partial, 'attribute', openConfiguration);
  const callbackOption = bindableNameOption(partial, 'callback', openConfiguration);
  const attribute = attrOption.value ?? bindableAttributeNameForProperty(propertyName);
  const callback = callbackOption.value ?? `${propertyName}Changed`;
  const modeRead = partial == null ? null : readStaticValueProperty(partial, 'mode', partial.node);
  const mode = readBindableMode(modeRead == null ? null : closedStaticValueMemberValue(modeRead))
    ?? defaultBindableMode(partial);
  const name = readObjectString(partial, 'name') ?? propertyName;
  const nameSource = readObjectStringFieldSource(store, context, `${local}:name`, partial, 'name') ?? source;
  const attributeSource = attrOption.value == null ? null
    : readObjectStringFieldSource(store, context, `${local}:attribute`, partial, 'attribute');
  const callbackSource = callbackOption.value == null ? null
    : readObjectStringFieldSource(store, context, `${local}:callback`, partial, 'callback');
  const modeSource = readObjectFieldSource(store, context, `${local}:mode`, partial, 'mode');
  const setSource = readObjectFieldSource(store, context, `${local}:set`, partial, 'set');
  const typeSource = readObjectFieldSource(store, context, `${local}:type`, partial, 'type');
  const nullableSource = readObjectFieldSource(store, context, `${local}:nullable`, partial, 'nullable');
  const setterOverride = openConfiguration == null ? null : readCheckerBindableSetter(context, openConfiguration);
  const setter = setterOverride ?? readBindableSetter(
    partial,
    setSource?.addressHandle ?? null,
    typeSource?.addressHandle ?? null,
  );
  const fieldProvenance = bindableFieldProvenance(
    source,
    nameSource,
    attributeSource,
    callbackSource,
    modeSource,
    setSource,
    typeSource,
    nullableSource,
  );
  return {
    bindable: new BindableDefinition(
      attribute,
      callback,
      mode,
      name,
      setter,
      source?.addressHandle ?? null,
      fieldProvenance,
      nameSource?.addressHandle ?? null,
      attributeSource?.addressHandle ?? null,
      callbackSource?.addressHandle ?? null,
      modeSource?.addressHandle ?? null,
      setSource?.addressHandle ?? null,
      null,
      null,
      typeSource?.addressHandle ?? null,
      nullableSource?.addressHandle ?? null,
      attrOption.origin,
      callbackOption.origin,
    ),
    contribution: new BindableDefinitionContribution(
      contributionKind,
      propertyName,
      attribute,
      callback,
      mode,
      name,
      setter,
      source?.addressHandle ?? null,
      fieldProvenance,
      nameSource?.addressHandle ?? null,
      attributeSource?.addressHandle ?? null,
      callbackSource?.addressHandle ?? null,
      modeSource?.addressHandle ?? null,
      setSource?.addressHandle ?? null,
      typeSource?.addressHandle ?? null,
      nullableSource?.addressHandle ?? null,
    ),
    open: null,
    records: bindableSourceRecords(
      source,
      nameSource,
      attributeSource,
      callbackSource,
      modeSource,
      setSource,
      typeSource,
      nullableSource,
    ),
    issues: [],
  };
}

function readObjectStringFieldSource(
  store: KernelStore,
  context: ResourceRecognitionContext,
  local: string,
  value: EvaluationObjectValue | null,
  propertyName: string,
): SourceSpanEvidencePublication | null {
  const property = value?.properties.get(propertyName) ?? null;
  if (property == null || property.value.kind !== EvaluationValueKind.String) {
    return null;
  }
  const sourceNode = authoredStringLiteralNode(property.value, property.value.node, property.node);
  if (propertyName === 'attribute' && sourceNode != null) {
    // A selected ternary branch can be a literal inside the option, but
    // editing only that branch is not a rename of the whole public name.
    const expression = property.node == null ? null : templateCarrierExpression(property.node);
    if (expression == null || unwrapExpression(expression) !== sourceNode) return null;
  }
  return sourceNode == null
    ? null
    : sourceSpanEvidenceForNode(store, context, sourceNode, local, SourceSpanRole.Name);
}

function readObjectFieldSource(
  store: KernelStore,
  context: ResourceRecognitionContext,
  local: string,
  value: EvaluationObjectValue | null,
  propertyName: string,
): SourceSpanEvidencePublication | null {
  const property = value?.properties.get(propertyName) ?? null;
  const sourceNode = property?.node == null
    ? property?.value.node ?? null
    : templateCarrierExpression(property.node) ?? property.value.node;
  return sourceNode == null
    ? null
    : sourceSpanEvidenceForNode(store, context, sourceNode, local, SourceSpanRole.Value);
}

function bindableSourceRecords(
  ...sources: readonly (SourceSpanEvidencePublication | null)[]
): readonly KernelStoreRecord[] {
  const seen = new Set<string>();
  const records: KernelStoreRecord[] = [];
  for (const source of sources) {
    if (source == null || seen.has(source.addressHandle)) {
      continue;
    }
    seen.add(source.addressHandle);
    records.push(...source.records);
  }
  return records;
}

function bindableFieldProvenance(
  source: SourceSpanEvidencePublication | null,
  nameSource: SourceSpanEvidencePublication | null,
  attributeSource: SourceSpanEvidencePublication | null,
  callbackSource: SourceSpanEvidencePublication | null,
  modeSource: SourceSpanEvidencePublication | null,
  setSource: SourceSpanEvidencePublication | null,
  typeSource: SourceSpanEvidencePublication | null,
  nullableSource: SourceSpanEvidencePublication | null,
): readonly FieldProvenance<BindableDefinitionField>[] {
  return compactFieldProvenance<BindableDefinitionField>([
    nameSource == null || nameSource.provenanceHandle === source?.provenanceHandle
      ? null
      : new FieldProvenance('name', nameSource.provenanceHandle),
    attributeSource == null
      ? null
      : new FieldProvenance('attribute', attributeSource.provenanceHandle),
    callbackSource == null
      ? null
      : new FieldProvenance('callback', callbackSource.provenanceHandle),
    modeSource == null
      ? null
      : new FieldProvenance('mode', modeSource.provenanceHandle),
    setSource == null
      ? null
      : new FieldProvenance('set', setSource.provenanceHandle),
    typeSource == null
      ? null
      : new FieldProvenance('type', typeSource.provenanceHandle),
    nullableSource == null
      ? null
      : new FieldProvenance('nullable', nullableSource.provenanceHandle),
  ]);
}

function bindableWithMemberTargets(
  store: KernelStore,
  publication: KernelPublicationContext | PriorBindableTargets,
  ownerTarget: ResourceTargetReference,
  bindable: BindableDefinition,
): BindableDefinition {
  const prior = 'bindables' in publication
    ? publication.bindables.find(field => field.name === bindable.name && field.callback === bindable.callback)
    : undefined;
  return new BindableDefinition(
    bindable.attribute,
    bindable.callback,
    bindable.mode,
    bindable.name,
    bindable.set,
    bindable.sourceAddressHandle,
    bindable.fieldProvenance,
    bindable.nameSourceAddressHandle,
    bindable.attributeSourceAddressHandle,
    bindable.callbackSourceAddressHandle,
    bindable.modeSourceAddressHandle,
    bindable.setSourceAddressHandle,
    'bindables' in publication
      ? prior?.propertyTarget ?? null : bindableMemberTarget(store, publication, ownerTarget, bindable.name),
    'bindables' in publication
      ? prior?.callbackTarget ?? null : bindableMemberTarget(store, publication, ownerTarget, bindable.callback),
    bindable.typeSourceAddressHandle,
    bindable.nullableSourceAddressHandle,
    bindable.attributeOrigin,
    bindable.callbackOrigin,
  );
}

function bindableMemberTarget(
  store: KernelStore,
  publication: KernelPublicationContext,
  ownerTarget: ResourceTargetReference,
  memberName: string,
): ResourceTargetReference | null {
  const targetTypeProductHandle = ownerTarget.targetType?.productHandle ?? null;
  const targetType = targetTypeProductHandle == null
    ? null
    : publication.readProductDetail(TypeSystemProductDetails.TypeShape, targetTypeProductHandle);
  const member = targetType == null
    ? null
    : bindableDeclarationMember(
        new CheckerTypeProjector(store, publication), targetType, memberName,
      );
  return member == null
    ? null
    : new ResourceTargetReference(
        member.declarationIdentityHandle,
        checkerTypeMemberSourceAddressHandle(publication, member),
        member.name,
        member.valueType,
      );
}

function defaultBindableMode(
  partial: EvaluationObjectValue | null,
): BindableBindingMode {
  return partial?.mayHaveUnknownProperties === true
    ? BindableBindingMode.Default
    : BindableBindingMode.ToView;
}

function readBindableSetter(
  partial: EvaluationObjectValue | null,
  setSourceAddressHandle: AddressHandle | null,
  typeSourceAddressHandle: AddressHandle | null,
): BindableSetterDefinition {
  if (partial == null) {
    return new BindableSetterDefinition(BindableSetterKind.Default);
  }
  const setRead = readStaticValueProperty(partial, 'set', partial.node);
  const setValue = closedStaticValueMemberValue(setRead);
  if (setValue == null) {
    return new BindableSetterDefinition(BindableSetterKind.Open);
  }
  const set = setValue.kind === EvaluationValueKind.Undefined ? null : setValue;
  if (set != null && readEvaluationCallability(set) === true) {
    return new BindableSetterDefinition(
      BindableSetterKind.Function,
      bindablePolicyTarget(set, setSourceAddressHandle),
    );
  }
  if (set != null) {
    return new BindableSetterDefinition(BindableSetterKind.Open);
  }
  const typeRead = readStaticValueProperty(partial, 'type', partial.node);
  const typeValue = closedStaticValueMemberValue(typeRead);
  if (typeValue == null) {
    return new BindableSetterDefinition(BindableSetterKind.Open);
  }
  if (typeValue.kind !== EvaluationValueKind.Undefined) {
    const nullableValue = closedStaticValueMemberValue(
      readStaticValueProperty(partial, 'nullable', partial.node),
    );
    if (nullableValue == null) {
      return new BindableSetterDefinition(BindableSetterKind.Open);
    }
    const nullable = nullableValue.kind === EvaluationValueKind.Boolean
      ? nullableValue.value
      : nullableValue.kind === EvaluationValueKind.Undefined || nullableValue.kind === EvaluationValueKind.Null
        ? null
        : undefined;
    return nullable === undefined
      ? new BindableSetterDefinition(BindableSetterKind.Open)
      : new BindableSetterDefinition(
          BindableSetterKind.TypeCoercion,
          bindablePolicyTarget(typeValue, typeSourceAddressHandle),
          nullable,
        );
  }
  if (partial.mayHaveUnknownProperties) {
    return new BindableSetterDefinition(BindableSetterKind.Open);
  }
  return new BindableSetterDefinition(BindableSetterKind.Default);
}

function bindablePolicyTarget(
  value: EvaluationValue,
  addressHandle: AddressHandle | null,
): ResourceTargetReference | null {
  switch (value.kind) {
    case EvaluationValueKind.Function:
    case EvaluationValueKind.Class:
      return targetReferenceForFunction(value, addressHandle);
    case EvaluationValueKind.BoundaryObject:
      return new ResourceTargetReference(null, addressHandle, value.path);
    default:
      return addressHandle == null
        ? null
        : new ResourceTargetReference(null, addressHandle, null);
  }
}

function readCheckerBindableSetter(
  context: ResourceRecognitionContext,
  expression: ts.Expression,
): BindableSetterDefinition | null {
  if (context.typeSystem == null) {
    return null;
  }
  const type = context.typeSystem.readProgramTypeAtLocation(expression);
  if (type == null) {
    return null;
  }
  return checkerPropertySymbol(context.typeSystem.checker, type, 'set') == null
    ? null
    : new BindableSetterDefinition(BindableSetterKind.Open);
}

function readBindableMode(value: EvaluationValue | null | undefined): BindableBindingMode | null {
  if (value == null) {
    return null;
  }
  if (value.kind === EvaluationValueKind.String) {
    return BINDABLE_BINDING_MODES.find(mode => String(mode) === value.value) ?? null;
  }
  if (value.kind === EvaluationValueKind.Number) {
    switch (value.value) {
      case 0:
        return BindableBindingMode.Default;
      case 1:
        return BindableBindingMode.OneTime;
      case 2:
        return BindableBindingMode.ToView;
      case 4:
        return BindableBindingMode.FromView;
      case 6:
        return BindableBindingMode.TwoWay;
      default:
        return null;
    }
  }
  return null;
}

function publishBindableIssueEntry(
  store: KernelStore,
  context: ResourceRecognitionContext,
  local: string,
  issueKind: ResourceIssueKind,
  message: string,
  frameworkErrorCode: string,
  sourceNode: ts.Node,
  sourceRole: SourceSpanRole,
  ownerIdentityHandle: IdentityHandle | null,
  provenanceHandle: ProvenanceHandle,
): BindableEntryRead {
  const source = sourceSpanAddressForNode(store, context, sourceNode, `${local}:source`, sourceRole);
  const publisher = new ResourceIssuePublisher(store);
  const publication = publisher.publish(
    `${local}:issue`,
    context.projectKey,
    ownerIdentityHandle,
    provenanceHandle,
    ResourceIssuePhase.BindableDecorator,
    issueKind,
    message,
    frameworkErrorCode,
    source?.addressHandle ?? null,
    [],
  );
  return {
    bindable: null,
    contribution: null,
    open: null,
    records: [...source?.records ?? [], ...publication.records],
    issues: [publication.issue],
  };
}
