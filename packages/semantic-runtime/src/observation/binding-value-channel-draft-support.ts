import ts from 'typescript';
import type { ExpressionAstNode } from '../expression/ast.js';
import { ExpressionParseResultKind } from '../expression/parse-result-algebra.js';
import { SourceSpanRole } from '../kernel/address.js';
import { sourceSpanAddressForAddress } from '../kernel/source-address.js';
import type {
  AddressHandle,
  ProductHandle,
} from '../kernel/handles.js';
import { uniqueStrings } from '../kernel/collections.js';
import type { KernelStore } from '../kernel/store.js';
import {
  HtmlElement,
  HtmlIrNodeKind,
  HtmlText,
  normalizeHtmlTagName,
  HtmlAttribute,
  type HtmlNodeReference,
} from '../template/html-ir.js';
import { bindingExpressionAstForProduct, readTemplateExpressionParse } from '../template/expression-parse-product.js';
import { TemplateProductDetails } from '../template/product-details.js';
import { HydrateAttributeInstruction, HydrateTemplateControllerInstruction, TemplateBindingMode } from '../template/instruction-ir.js';
import { readBuiltInVisibleTemplateResource } from '../template/compiler-resource-lookup.js';
import {
  ContentBinding,
  InterpolationBinding,
  PropertyBinding,
  RuntimeBindingTargetKind,
  type RuntimeBinding,
  type RuntimeBindingTargetAccess,
  type RuntimeBindingTargetOperation,
} from '../template/runtime-binding.js';
import {
  BuiltInTemplateControllerFlowKind,
  BuiltInTemplateControllerName,
  frameworkTemplateControllerSemanticsForController,
  frameworkTemplateControllerSemanticsForInstruction,
  type BuiltInTemplateControllerSemantics,
} from '../template/template-controller-semantics.js';
import type { ProductDetailReadView } from '../kernel/product-details.js';
import type { RuntimeControllerFrame } from '../template/runtime-controller.js';
import {
  nativeFormControlMatcherTarget,
  nativeInputCheckedBindingSemantics,
  nativeSelectValueBindingSemantics,
} from '../template/native-form-control-semantics.js';
import { CheckerAsyncTypeProjector } from '../type-system/checker-async-type-projector.js';
import type { RuntimeRenderingEmission } from '../template/runtime-rendering-materializer.js';
import {
  CheckerExpressionTypeEvaluationResultKind,
} from '../type-system/expression-type-evaluation.js';
import {
  checkerNullishType,
} from '../type-system/checker-related-types.js';
import {
  checkerCallableReturnTypesForRuntimeArguments,
} from '../type-system/checker-signature-parameters.js';
import {
  type CheckerTypeProjector,
  type CheckerTypeProjectionRequest,
  type CheckerSyntheticTypeProjectionRequest,
} from '../type-system/checker-projector.js';
import {
  resolveCheckerDomEventType,
} from '../type-system/dom-node-type.js';
import {
  CheckerTypeShapeAccess,
  type CheckerTypeShapeRuntimeObjectMemberAccess,
} from '../type-system/checker-type-shape-access.js';
import {
  checkerPrimitiveType,
  checkerPrimitiveLiteralType,
  checkerStringLiteralTypes,
} from '../type-system/checker-primitive-types.js';
import {
  checkerBackedUnionTypeForReferences,
  checkerUnionType,
} from '../type-system/checker-type-union.js';
import {
  CheckerTypeProjectionOrigin,
  CheckerTypeShapeKind,
  checkerTypeReferenceWithSource,
  sameCheckerTypeReference,
  type CheckerTypeReference,
  type CheckerTypeShape,
} from '../type-system/type-shape.js';
import {
  booleanLiteralValuesForType,
  collectionElementTypeFor,
  isBooleanLike,
  mapKeyTypeFor,
  mapValueTypeFor,
} from '../type-system/checker-collection-types.js';
import {
  expressionProductHandleForBinding,
  runtimeBindingSourceExpression,
  runtimeBindingSourceExpressionChainIndex,
} from './runtime-binding-expression.js';
import {
  checkerContextForRuntimeBindingSourceExpressionProjection,
  RuntimeBindingSourceExpressionProjectionKind,
  type RuntimeBindingSourceExpressionContextProjection,
} from './runtime-binding-source-expression-context.js';
import type {
  BindingSourceTypeReader,
  BindingValueChannelDraftContext,
  BindingValueExpression,
  CheckedSourceShape,
  RuntimeValueChannelBinding,
} from './binding-value-channel-draft-types.js';
import {
  RuntimeBindingValueChannelCouplingKind,
  type RuntimeBindingPrimitiveValue,
  type RuntimeBindingValueChannel,
} from './runtime-binding-observation.js';
import {
  runtimeBindingPrimitiveValueDomString,
  runtimeBindingPrimitiveValueExpressionValue,
  runtimeBindingPrimitiveValueDomainForExpression,
  runtimeBindingPrimitiveValueTypeDisplay,
  runtimeBindingStringLiteralTypeDisplay,
  runtimeBindingStringDomainForPrimitiveValues,
  runtimeBindingStringPrimitiveDomain,
} from './runtime-binding-primitive-value.js';

export class RuntimeBindingValueChannelTypeSupport {
  private readonly asyncTypeProjector: CheckerAsyncTypeProjector;
  private readonly typeAccess: CheckerTypeShapeAccess;

  constructor(
    private readonly store: KernelStore,
    private readonly typeProjector: CheckerTypeProjector,
  ) {
    this.asyncTypeProjector = new CheckerAsyncTypeProjector(store, typeProjector);
    this.typeAccess = new CheckerTypeShapeAccess(store, typeProjector);
  }

  projectCheckerType(
    local: string,
    checker: ts.TypeChecker,
    type: ts.Type,
    sourceAddressHandle: AddressHandle | null,
  ): CheckerTypeReference {
    return this.typeProjector.ensureProjection({
      localKey: local,
      checker,
      type,
      origin: CheckerTypeProjectionOrigin.TypeChecker,
      sourceAddressHandle,
    } satisfies CheckerTypeProjectionRequest).toReference();
  }

  booleanValueType(
    local: string,
    binding: PropertyBinding,
    sourceType: CheckerTypeReference | null,
  ): CheckerTypeReference {
    const sourceShape = this.readTypeShape(sourceType);
    const carrier = sourceShape?.carrier ?? null;
    if (carrier != null) {
      return this.typeProjector.ensureProjection({
        localKey: local,
        checker: carrier.checker,
        type: checkerPrimitiveType(carrier.checker, 'boolean'),
        origin: CheckerTypeProjectionOrigin.TypeChecker,
        sourceAddressHandle: binding.sourceAddressHandle,
        display: 'boolean',
      } satisfies CheckerTypeProjectionRequest).toReference();
    }
    return this.typeProjector.ensureSyntheticProjection({
      localKey: local,
      shapeKind: CheckerTypeShapeKind.Primitive,
      display: 'boolean',
      members: [],
      origin: CheckerTypeProjectionOrigin.SyntheticTemplateType,
      sourceAddressHandle: binding.sourceAddressHandle,
    } satisfies CheckerSyntheticTypeProjectionRequest).toReference();
  }

  customMatcherFunctionType(
    local: string,
    sourceType: CheckerTypeReference | null,
    sourceAddressHandle: AddressHandle | null,
  ): CheckerTypeReference {
    const sourceCarrier = this.readTypeShape(sourceType)?.carrier ?? null;
    const booleanType = sourceCarrier == null
      ? this.typeProjector.ensureSyntheticProjection({
        localKey: `${local}:return`,
        shapeKind: CheckerTypeShapeKind.Primitive,
        display: 'boolean',
        members: [],
        origin: CheckerTypeProjectionOrigin.SyntheticTemplateType,
        sourceAddressHandle,
      } satisfies CheckerSyntheticTypeProjectionRequest).toReference()
      : this.projectCheckerType(
        `${local}:return`,
        sourceCarrier.checker,
        checkerPrimitiveType(sourceCarrier.checker, 'boolean'),
        sourceAddressHandle,
      );
    return this.typeProjector.ensureSyntheticProjection({
      localKey: local,
      shapeKind: CheckerTypeShapeKind.Function,
      display: '(left: unknown, right: unknown) => boolean',
      members: [],
      origin: CheckerTypeProjectionOrigin.SyntheticTemplateType,
      sourceAddressHandle,
      callReturnType: booleanType,
    } satisfies CheckerSyntheticTypeProjectionRequest).toReference();
  }

  stringValueType(
    local: string,
    binding: Pick<PropertyBinding, 'sourceAddressHandle'>,
    checkerSource: CheckerTypeReference | null = null,
  ): CheckerTypeReference {
    const carrier = this.readTypeShape(checkerSource)?.carrier ?? null;
    if (carrier != null) {
      return this.projectCheckerType(
        local,
        carrier.checker,
        checkerPrimitiveType(carrier.checker, 'string'),
        binding.sourceAddressHandle,
      );
    }
    return this.typeProjector.ensureSyntheticProjection({
      localKey: local,
      shapeKind: CheckerTypeShapeKind.Primitive,
      display: 'string',
      members: [],
      origin: CheckerTypeProjectionOrigin.SyntheticTemplateType,
      sourceAddressHandle: binding.sourceAddressHandle,
    } satisfies CheckerSyntheticTypeProjectionRequest).toReference();
  }

  unionValueType(
    local: string,
    references: readonly CheckerTypeReference[],
    sourceAddressHandle: AddressHandle | null,
  ): CheckerTypeReference | null {
    if (references.length === 0) {
      return null;
    }
    const first = references[0]!;
    if (references.every((reference) => sameCheckerTypeReference(first, reference))) {
      return first;
    }

    const checkerBackedUnion = checkerBackedUnionTypeForReferences(this.typeProjector.publication, references);
    if (checkerBackedUnion != null) {
      return this.projectCheckerType(
        local,
        checkerBackedUnion.checker,
        checkerBackedUnion.type,
        sourceAddressHandle,
      );
    }

    return this.syntheticUnionValueType(local, references, sourceAddressHandle);
  }

  private syntheticUnionValueType(
    local: string,
    references: readonly CheckerTypeReference[],
    sourceAddressHandle: AddressHandle | null,
  ): CheckerTypeReference {
    const display = uniqueStrings(references.map((reference) =>
      reference.display ?? reference.semanticKey ?? 'unknown'
    )).join(' | ');
    return this.typeProjector.ensureSyntheticProjection({
      localKey: local,
      shapeKind: CheckerTypeShapeKind.Union,
      display,
      members: [],
      origin: CheckerTypeProjectionOrigin.SyntheticTemplateType,
      sourceAddressHandle,
    } satisfies CheckerSyntheticTypeProjectionRequest).toReference();
  }

  targetOperationRuntimeInputType(
    local: string,
    sourceType: CheckerTypeReference | null,
    targetOperation: RuntimeBindingTargetOperation,
  ): CheckerTypeReference {
    return sourceType ?? this.unknownRuntimeInputType(local, targetOperation.sourceAddressHandle);
  }

  eventHandlerInvocationValueType(
    local: string,
    sourceType: CheckerTypeReference | null,
    targetOperation: RuntimeBindingTargetOperation,
    context: BindingValueChannelDraftContext,
    sourceAddressHandle: AddressHandle | null,
  ): CheckerTypeReference | null {
    const shape = this.readTypeShape(sourceType);
    if (shape == null) {
      return sourceType;
    }
    const shapeKind = shape.shapeKind ?? sourceType?.shapeKind ?? null;
    if (shapeKind !== CheckerTypeShapeKind.Function) {
      return sourceType;
    }

    const carrier = shape.carrier;
    const eventType = context.typeSystem == null
      ? null
      : resolveCheckerDomEventType(context.typeSystem, targetOperation.targetProperty);
    if (carrier != null) {
      const returnTypes = checkerCallableReturnTypesForRuntimeArguments(
        carrier.checker,
        carrier.type,
        [{ type: eventType }],
      ).map((returnType) =>
        this.projectCheckerType(
          `${local}:event-handler-return:${returnType.signatureIndex}`,
          carrier.checker,
          returnType.type,
          sourceAddressHandle,
        )
      );
      const unionType = this.unionValueType(`${local}:event-handler-return`, returnTypes, sourceAddressHandle);
      if (unionType != null) {
        return unionType;
      }
      return shape.callReturnType == null
        ? this.unknownRuntimeInputType(`${local}:event-handler-return:unknown`, sourceAddressHandle)
        : checkerTypeReferenceWithSource(shape.callReturnType, sourceAddressHandle);
    }

    return shape.callReturnType == null
      ? this.unknownRuntimeInputType(`${local}:event-handler-return:unknown`, sourceAddressHandle)
      : checkerTypeReferenceWithSource(shape.callReturnType, sourceAddressHandle);
  }

  unknownRuntimeInputType(
    local: string,
    sourceAddressHandle: AddressHandle | null,
  ): CheckerTypeReference {
    return this.typeProjector.ensureSyntheticProjection({
      localKey: local,
      shapeKind: CheckerTypeShapeKind.Unknown,
      display: 'unknown',
      members: [],
      origin: CheckerTypeProjectionOrigin.SyntheticTemplateType,
      sourceAddressHandle,
    } satisfies CheckerSyntheticTypeProjectionRequest).toReference();
  }

  targetAccessRuntimeInputType(
    local: string,
    targetAccess: RuntimeBindingTargetAccess,
  ): CheckerTypeReference {
    return targetAccess.propertyType ?? this.unknownRuntimeInputType(local, targetAccess.sourceAddressHandle);
  }

  awaitedTypeReference(
    local: string,
    promiseType: CheckerTypeReference | null,
    sourceAddressHandle: AddressHandle | null,
  ): CheckerTypeReference | null {
    return promiseType == null
      ? null
      : this.asyncTypeProjector.awaitedTypeReference(promiseType, local, sourceAddressHandle);
  }

  stringLiteralDomainType(
    local: string,
    values: readonly string[],
    sourceAddressHandle: AddressHandle | null,
  ): CheckerTypeReference {
    const shape = this.typeProjector.ensureSyntheticProjection({
      localKey: local,
      shapeKind: values.length > 1 ? CheckerTypeShapeKind.Union : CheckerTypeShapeKind.Primitive,
      display: values.map(runtimeBindingStringLiteralTypeDisplay).join(' | '),
      members: [],
      origin: CheckerTypeProjectionOrigin.SyntheticTemplateType,
      sourceAddressHandle,
    } satisfies CheckerSyntheticTypeProjectionRequest);
    return shape.toReference();
  }

  primitiveLiteralDomainType(
    local: string,
    values: readonly RuntimeBindingPrimitiveValue[],
    sourceAddressHandle: AddressHandle | null,
    checker?: ts.TypeChecker,
  ): CheckerTypeReference | null {
    if (values.length === 0) {
      return null;
    }
    if (checker) {
      const types = values.map(value => checkerPrimitiveLiteralType(checker, runtimeBindingPrimitiveValueExpressionValue(value)));
      const union = checkerUnionType(checker, types);
      if (union) return this.projectCheckerType(local, checker, union, sourceAddressHandle);
    }
    const shape = this.typeProjector.ensureSyntheticProjection({
      localKey: local,
      shapeKind: values.length > 1 ? CheckerTypeShapeKind.Union : CheckerTypeShapeKind.Primitive,
      display: values.map(runtimeBindingPrimitiveValueTypeDisplay).join(' | '),
      members: [],
      origin: CheckerTypeProjectionOrigin.SyntheticTemplateType,
      sourceAddressHandle,
    } satisfies CheckerSyntheticTypeProjectionRequest);
    return shape.toReference();
  }

  domStringLiteralDomainForType(reference: CheckerTypeReference | null): readonly string[] {
    const type = this.readTypeShape(reference)?.carrier?.type;
    if (!type) return [];
    // The setter converts each alternative, not the union display. A
    // widened or unresolved member must never leave a partial domain.
    const values: string[] = [];
    for (const part of type.isUnion() ? type.types : [type]) {
      if (part.isStringLiteral() || part.isNumberLiteral()) values.push(String(part.value));
      else {
        const booleans = booleanLiteralValuesForType(part);
        if (!booleans?.length) return [];
        values.push(...booleans.map(String));
      }
    }
    return uniqueStrings(values);
  }

  booleanLiteralDomainForType(reference: CheckerTypeReference | null): readonly boolean[] {
    const shape = this.readTypeShape(reference);
    const carrier = shape?.carrier ?? null;
    return carrier == null ? [] : booleanLiteralValuesForType(carrier.type) ?? [];
  }

  runtimeObjectMemberAccess(
    reference: CheckerTypeReference | null,
    propertyName: string,
  ): CheckerTypeShapeRuntimeObjectMemberAccess | null {
    const shape = this.readTypeShape(reference);
    if (shape == null) {
      return null;
    }
    return this.typeAccess.runtimeObjectMemberValueAccess(
      shape,
      propertyName,
      `${reference?.productHandle ?? reference?.semanticKey ?? 'runtime-binding'}:runtime-object-member:${propertyName}`,
    );
  }

  checkedSourceShape(
    sourceType: CheckerTypeReference | null,
  ): CheckedSourceShape {
    const shape = this.readTypeShape(sourceType);
    const carrier = shape?.carrier ?? null;
    if (carrier == null) {
      return {
        kind: 'open',
      };
    }
    const classification = checkedSourceShapeClassification(carrier.checker, carrier.type);
    if (classification.kind === 'open') {
      return {
        kind: 'open',
      };
    }
    if (classification.kind === 'dynamic') {
      const collectionElementType = classification.dynamicMode === 'collection-or-boolean'
        ? collectionElementTypeFor(carrier.checker, carrier.type)
        : mapKeyTypeFor(carrier.checker, carrier.type);
      return {
        kind: 'dynamic',
        dynamicMode: classification.dynamicMode,
        sourceType,
        elementType: collectionElementType == null
          ? null
          : this.projectCheckerType(
            `${sourceType?.productHandle ?? 'checked-source'}:${classification.dynamicMode}:element`,
            carrier.checker,
            collectionElementType,
            sourceType?.sourceAddressHandle ?? null,
          ),
        mapValueType: classification.dynamicMode === 'map-or-boolean'
          ? mapValueTypeForReference(this, sourceType, carrier.checker, carrier.type)
          : null,
      };
    }
    if (classification.kind === 'collection') {
      const collectionElementType = collectionElementTypeFor(carrier.checker, carrier.type);
      return {
        kind: 'collection',
        elementType: collectionElementType == null
          ? null
          : this.projectCheckerType(
            `${sourceType?.productHandle ?? 'checked-source'}:collection-element`,
            carrier.checker,
            collectionElementType,
            sourceType?.sourceAddressHandle ?? null,
          ),
      };
    }
    if (classification.kind === 'map') {
      const mapKeyType = mapKeyTypeFor(carrier.checker, carrier.type);
      const mapValueType = mapValueTypeFor(carrier.checker, carrier.type);
      return {
        kind: 'map',
        elementType: mapKeyType == null
          ? null
          : this.projectCheckerType(
            `${sourceType?.productHandle ?? 'checked-source'}:map-key`,
            carrier.checker,
            mapKeyType,
            sourceType?.sourceAddressHandle ?? null,
          ),
        mapValueType: mapValueType == null
          ? null
          : this.projectCheckerType(
            `${sourceType?.productHandle ?? 'checked-source'}:map-value`,
            carrier.checker,
            mapValueType,
            sourceType?.sourceAddressHandle ?? null,
          ),
      };
    }
    if (classification.kind === 'boolean') {
      return {
        kind: 'boolean',
      };
    }
    return {
      kind: 'other',
    };
  }

  readTypeShape(reference: CheckerTypeReference | null): CheckerTypeShape | null {
    return reference == null ? null : this.typeAccess.resolveReference(reference);
  }
}

type CheckedSourceShapeClassification =
  | { readonly kind: 'boolean' | 'collection' | 'map' | 'other' | 'open' }
  | {
    readonly kind: 'dynamic';
    readonly dynamicMode: 'collection-or-boolean' | 'map-or-boolean';
  };

function checkedSourceShapeClassification(
  checker: ts.TypeChecker,
  sourceType: ts.Type,
): CheckedSourceShapeClassification {
  const runtimeKinds = new Set<'booleanish' | 'collection' | 'map' | 'other'>();
  for (const part of sourceType.isUnion() ? sourceType.types : [sourceType]) {
    if (checkerTypeShapePartIsOpen(part)) {
      return { kind: 'open' };
    }
    if (mapKeyTypeFor(checker, part) != null) {
      runtimeKinds.add('map');
    } else if (collectionElementTypeFor(checker, part) != null) {
      runtimeKinds.add('collection');
    } else if (isBooleanLike(part)) {
      runtimeKinds.add('booleanish');
    } else if (checkerNullishType(checker, part)) {
      runtimeKinds.add('other');
    } else {
      runtimeKinds.add('other');
    }
  }

  if (runtimeKinds.has('collection') && runtimeKinds.has('map')) {
    return { kind: 'open' };
  }
  if (runtimeKinds.has('collection') && runtimeKinds.size > 1) {
    return { kind: 'dynamic', dynamicMode: 'collection-or-boolean' };
  }
  if (runtimeKinds.has('map') && runtimeKinds.size > 1) {
    return { kind: 'dynamic', dynamicMode: 'map-or-boolean' };
  }
  if (runtimeKinds.has('collection')) {
    return { kind: 'collection' };
  }
  if (runtimeKinds.has('map')) {
    return { kind: 'map' };
  }
  return runtimeKinds.has('booleanish') && !runtimeKinds.has('other')
    ? { kind: 'boolean' }
    : { kind: 'other' };
}

function checkerTypeShapePartIsOpen(type: ts.Type): boolean {
  return (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.TypeParameter | ts.TypeFlags.NonPrimitive)) !== 0;
}

function mapValueTypeForReference(
  support: RuntimeBindingValueChannelTypeSupport,
  sourceType: CheckerTypeReference | null,
  checker: ts.TypeChecker,
  type: ts.Type,
): CheckerTypeReference | null {
  const mapValueType = mapValueTypeFor(checker, type);
  return mapValueType == null
    ? null
    : support.projectCheckerType(
      `${sourceType?.productHandle ?? 'checked-source'}:map-value`,
      checker,
      mapValueType,
      sourceType?.sourceAddressHandle ?? null,
    );
}

export class RuntimeBindingValueChannelDraftSupport {
  readonly types: RuntimeBindingValueChannelTypeSupport;

  constructor(
    private readonly store: KernelStore,
    private readonly typeProjector: CheckerTypeProjector,
  ) {
    this.types = new RuntimeBindingValueChannelTypeSupport(store, typeProjector);
  }

  inputRuntimeValue(
    local: string,
    input: HtmlElement,
    context: BindingValueChannelDraftContext,
    checkerSource: CheckerTypeReference | null,
  ): BindingValueExpression {
    const source = checkedElementValueSource(input, this.attributesFor(input), context.input.runtimeBindings, context.input.expressionResourcePlan);
    if (source === undefined) return {valueType:null, valueDomain:[], primitiveValueDomain:[]};
    if (source == null || source instanceof HtmlAttribute) return staticStringValue(source?.value ?? 'on');
    if (source instanceof InterpolationBinding) {
      return {
        valueType: this.types.stringValueType(`${local}:interpolation`, source, checkerSource),
        valueDomain: [], primitiveValueDomain: [],
      };
    }
    return source.target === String(nativeInputCheckedBindingSemantics.modelTarget)
      ? this.bindingValueExpression(`${local}:element-model`, source, context)
      : this.domValueBindingExpression(`${local}:element-value`, source, context, '');
  }

  optionRuntimeValue(
    local: string,
    option: HtmlElement,
    context: BindingValueChannelDraftContext,
    stringSource: CheckerTypeReference | null,
  ): BindingValueExpression & { readonly optionBinding?: PropertyBinding } {
    // SelectValueObserver reads an own model *property*, not a model
    // attribute. A literal model="5" installs no property. An interpolation
    // does install one, but transports text rather than the raw expression.
    const { bindings } = context.input.runtimeBindings;
    const dynamicText = (): BindingValueExpression => ({
      valueType: this.types.stringValueType(`${local}:option-text`, option, stringSource),
      valueDomain: [], primitiveValueDomain: [],
    });
    for (const target of nativeSelectValueBindingSemantics.optionValueTargets) {
      const binding = bindings.find(candidate =>
        (candidate instanceof PropertyBinding || candidate instanceof InterpolationBinding)
        && candidate.node.productHandle === option.productHandle && candidate.target === target);
      if (binding instanceof InterpolationBinding) return dynamicText();
      if (!(binding instanceof PropertyBinding)) continue;
      const mode = context.input.expressionResourcePlan.effectivePropertyBindingMode(binding);
      if (mode === TemplateBindingMode.Open || mode === TemplateBindingMode.FromView) {
        // A reverse-only binding reads *into* the expression. For value
        // the DOM attribute/label still applies. Observing model can itself
        // install an own property, but its value isn't the receiving field.
        if (mode === TemplateBindingMode.FromView && target === nativeSelectValueBindingSemantics.optionValueTarget) continue;
        return { valueType: null, valueDomain: [], primitiveValueDomain: [] };
      }
      const value = target === nativeSelectValueBindingSemantics.optionModelTarget
        ? this.bindingValueExpression(`${local}:element-model`, binding, context)
        : this.domValueBindingExpression(`${local}:element-value`, binding, context, null);
      return { ...value, optionBinding: binding };
    }
    const attribute = this.attributesFor(option).find(attr =>
      attr.rawName.toLowerCase() === String(nativeSelectValueBindingSemantics.optionValueTarget));
    if (attribute) return staticStringValue(attribute.value);
    if (bindings.some(binding => binding instanceof ContentBinding
      && option.children.some(child => child.productHandle === binding.node.productHandle))) return dynamicText();
    // HTMLOptionElement.value falls back to stripped and collapsed HTML
    // text, not the source spelling of character references or whitespace.
    return staticStringValue(this.textContent(option).replace(/[\t\n\f\r ]+/gu, ' ').replace(/^ | $/gu, ''));
  }

  /** Follow the binding actually selected by optionRuntimeValue. Never
   * reconstruct an option from an aggregate display or a select's span. */
  soleOptionBinding(
    binding: PropertyBinding | undefined,
    context: BindingValueChannelDraftContext,
  ): RuntimeBindingValueChannel['soleOptionBinding'] {
    if (!binding || (binding.target !== 'model' && binding.target !== 'value')) return;
    const target = context.input.controllerBind.targetAccesses.find(access => access.binding.productHandle === binding.productHandle);
    if (target?.targetKind !== RuntimeBindingTargetKind.Node || target.targetProperty !== binding.target) return;
    if (context.input.runtimeBindings.bindings.some(other => other instanceof PropertyBinding
      && other !== binding && other.node.productHandle === binding.node.productHandle && other.target === binding.target)) return;
    const read = this.typeProjector.publication;
    const parse = readTemplateExpressionParse(read, binding.expressionProductHandle);
    if (!parse?.sourceAddressHandle || parse.result.kind !== ExpressionParseResultKind.ExpressionSuccess) return;
    const ast = parse.result.ast;
    if (ast.$kind === 'ValueConverter' || ast.$kind === 'BindingBehavior') return;
    const span = sourceSpanAddressForAddress(read, parse.sourceAddressHandle);
    if (span?.role !== SourceSpanRole.Value || !ast.span.file || ast.span.start < span.start || ast.span.end > span.end) return;
    return { target: binding.target, binding: binding.toReference(), expressionSourceAddressHandle: parse.sourceAddressHandle };
  }

  bindingValueExpression(
    local: string,
    binding: PropertyBinding,
    context: BindingValueChannelDraftContext,
  ): BindingValueExpression {
    const ast = this.bindingExpressionAst(binding.expressionProductHandle);
    if (ast == null) {
      return {
        valueType: null,
        valueDomain: [],
        primitiveValueDomain: [],
      };
    }
    const primitiveDomain = runtimeBindingPrimitiveValueDomainForExpression(ast);
    const stringDomain = runtimeBindingStringDomainForPrimitiveValues(primitiveDomain);
    if (stringDomain.length > 0 && stringDomain.length === primitiveDomain.length) {
      return this.literalDomainBindingValueExpression(local, binding, stringDomain, primitiveDomain);
    }
    const site = this.bindingExpressionTypeSite(local, binding, ast, context);
    const evaluated = site == null
      ? { valueType: null, valueDomain: [], primitiveValueDomain: [] }
      : this.evaluatedBindingValueExpression(site, context);
    return primitiveDomain.length === 0
      ? evaluated
      : {
        ...evaluated,
        primitiveValueDomain: primitiveDomain,
      };
  }

  private domValueBindingExpression(
    local: string,
    binding: PropertyBinding,
    context: BindingValueChannelDraftContext,
    nullishDefault: string | null,
  ): BindingValueExpression {
    const ast = this.bindingExpressionAst(binding.expressionProductHandle);
    if (ast == null) {
      return {
        valueType: this.types.stringValueType(`${local}:dom-string`, binding),
        valueDomain: [],
        primitiveValueDomain: [],
      };
    }
    const primitiveDomain = runtimeBindingPrimitiveValueDomainForExpression(ast);
    const stringDomain = uniqueStrings(primitiveDomain.map((value) =>
      runtimeBindingPrimitiveValueDomString(value, nullishDefault)
    ));
    if (stringDomain.length > 0 && stringDomain.length === primitiveDomain.length) {
      return this.literalDomainBindingValueExpression(local, binding, stringDomain, runtimeBindingStringPrimitiveDomain(stringDomain));
    }

    const site = this.bindingExpressionTypeSite(local, binding, ast, context);
    const evaluated = site == null
      ? null
      : this.evaluatedBindingValueExpression(site, context);
    const evaluatedStringDomain = this.types.domStringLiteralDomainForType(evaluated?.valueType ?? null);
    if (evaluatedStringDomain.length > 0) {
      return this.literalDomainBindingValueExpression(
        `${local}:checker-string-domain`,
        binding,
        evaluatedStringDomain,
        runtimeBindingStringPrimitiveDomain(evaluatedStringDomain),
      );
    }

    return {
      valueType: this.types.stringValueType(`${local}:dom-string`, binding, evaluated?.valueType ?? null),
      valueDomain: [],
      primitiveValueDomain: [],
    };
  }

  private literalDomainBindingValueExpression(
    local: string,
    binding: PropertyBinding,
    literalDomain: readonly string[],
    primitiveDomain: readonly RuntimeBindingPrimitiveValue[],
  ): BindingValueExpression {
    return {
      valueType: this.types.stringLiteralDomainType(`${local}:literal-domain`, literalDomain, binding.sourceAddressHandle),
      valueDomain: literalDomain,
      primitiveValueDomain: primitiveDomain,
    };
  }

  private evaluatedBindingValueExpression(
    site: RuntimeBindingSourceExpressionContextProjection,
    context: BindingValueChannelDraftContext,
  ): BindingValueExpression {
    const evaluation = context.evaluator.evaluate(checkerContextForRuntimeBindingSourceExpressionProjection(
      site,
      true,
    ));
    if (evaluation.kind === CheckerExpressionTypeEvaluationResultKind.Open) {
      return {
        valueType: null,
        valueDomain: [],
        primitiveValueDomain: [],
      };
    }
    return {
      valueType: evaluation.typeReference,
      valueDomain: [],
      primitiveValueDomain: [],
    };
  }

  private bindingExpressionTypeSite(
    local: string,
    binding: PropertyBinding,
    ast: ExpressionAstNode,
    context: BindingValueChannelDraftContext,
  ): RuntimeBindingSourceExpressionContextProjection | null {
    const projection = context.sourceExpressionContexts.projectSource({
      binding,
      expressionProductHandle: expressionProductHandleForBinding(binding),
      expressionChainIndex: runtimeBindingSourceExpressionChainIndex(binding),
      expression: ast,
      localKey: `${local}:expression-type`,
    });
    return projection.kind === RuntimeBindingSourceExpressionProjectionKind.Context
      ? projection
      : null;
  }

  propertyBindingForNodeTarget(
    node: HtmlElement,
    input: { readonly runtimeBindings: RuntimeRenderingEmission },
    targets: readonly string[],
  ): PropertyBinding | null {
    return input.runtimeBindings.bindings.find((binding: RuntimeBinding): binding is PropertyBinding =>
      binding instanceof PropertyBinding
      && binding.node.productHandle === node.productHandle
      && targets.includes(binding.target)
    ) ?? null;
  }

  propertyBindingForControllerTarget(
    controller: RuntimeControllerFrame,
    context: BindingValueChannelDraftContext,
    targets: readonly string[],
  ): PropertyBinding | null {
    const targetAccess = context.input.controllerBind.targetAccesses.find((candidate) =>
      candidate.targetKind === RuntimeBindingTargetKind.ControllerViewModel
      && candidate.targetControllerProductHandle === controller.productHandle
      && targets.includes(candidate.targetProperty)
      && candidate.binding.productHandle != null
    ) ?? null;
    if (targetAccess?.binding.productHandle == null) {
      return null;
    }
    return context.input.runtimeBindings.bindings.find((binding): binding is PropertyBinding =>
      binding instanceof PropertyBinding
      && binding.productHandle === targetAccess.binding.productHandle
    ) ?? null;
  }

  hasCustomMatcherBinding(
    node: HtmlElement,
    context: BindingValueChannelDraftContext,
  ): boolean {
    return this.propertyBindingForNodeTarget(
      node,
      context.input,
      [nativeFormControlMatcherTarget],
    ) != null;
  }

  templateControllerSemanticsForTargetAccess(
    targetAccess: RuntimeBindingTargetAccess,
    context: BindingValueChannelDraftContext,
  ): BuiltInTemplateControllerSemantics | null {
    const controller = this.controllerForTargetAccess(targetAccess, context);
    return frameworkTemplateControllerSemanticsForController(
      this.typeProjector.publication,
      controller,
    );
  }

  controllerForTargetAccess(
    targetAccess: RuntimeBindingTargetAccess,
    context: BindingValueChannelDraftContext,
  ): RuntimeControllerFrame | null {
    if (
      targetAccess.targetKind !== RuntimeBindingTargetKind.ControllerViewModel
      || targetAccess.targetControllerProductHandle == null
    ) {
      return null;
    }
    return context.input.runtimeBindings.controllers.find((candidate) =>
      candidate.productHandle === targetAccess.targetControllerProductHandle
    ) ?? null;
  }

  builtInCustomAttributeForTargetAccess(
    targetAccess: RuntimeBindingTargetAccess,
    context: BindingValueChannelDraftContext,
  ) {
    const handle = this.controllerForTargetAccess(targetAccess, context)?.instructionProductHandle;
    if (handle == null) return null;
    const publication = this.typeProjector.publication;
    const instruction = publication.readProductDetail(TemplateProductDetails.Instruction, handle);
    return instruction instanceof HydrateAttributeInstruction
      ? readBuiltInVisibleTemplateResource(publication, instruction.resource)
      : null;
  }

  promiseFulfilledValueTypeForTemplateControllerBranch(
    local: string,
    targetAccess: RuntimeBindingTargetAccess,
    context: BindingValueChannelDraftContext,
  ): CheckerTypeReference | null {
    const branchController = this.controllerForTargetAccess(targetAccess, context);
    const promiseController = nearestTemplateControllerAncestor(
      this.typeProjector.publication,
      branchController,
      BuiltInTemplateControllerFlowKind.Promise,
    );
    const promiseValueBinding = promiseController == null
      ? null
      : this.propertyBindingForControllerTarget(promiseController, context, ['value']);
    if (promiseValueBinding == null) {
      return null;
    }
    const promiseType = this.sourceTypeForBinding(promiseValueBinding, context);
    return this.types.awaitedTypeReference(
      `${local}:promise-fulfilled-value`,
      promiseType,
      targetAccess.sourceAddressHandle,
    );
  }

  sourceTypeForBinding(
    binding: RuntimeValueChannelBinding,
    context: BindingValueChannelDraftContext,
  ): CheckerTypeReference | null {
    const ast = runtimeBindingSourceExpression(this.typeProjector.publication, binding);
    if (ast == null) {
      return null;
    }
    const projection = context.sourceExpressionContexts.projectSource({
      binding,
      expressionProductHandle: expressionProductHandleForBinding(binding),
      expressionChainIndex: runtimeBindingSourceExpressionChainIndex(binding),
      expression: ast,
      localKey: `binding-value-channel:${binding.productHandle}:${expressionProductHandleForBinding(binding) ?? 'binding-expression'}:source-type`,
    });
    if (projection.kind === RuntimeBindingSourceExpressionProjectionKind.Open) {
      return null;
    }
    const evaluation = context.evaluator.evaluate(checkerContextForRuntimeBindingSourceExpressionProjection(
      projection,
      true,
    ));
    if (evaluation.kind !== CheckerExpressionTypeEvaluationResultKind.Type) {
      return null;
    }
    return evaluation.typeReference;
  }

  sourceTypeReaderForBinding(
    binding: RuntimeValueChannelBinding,
    context: BindingValueChannelDraftContext,
  ): BindingSourceTypeReader {
    let evaluated = false;
    let sourceType: CheckerTypeReference | null = null;
    return () => {
      if (!evaluated) {
        sourceType = this.sourceTypeForBinding(binding, context);
        evaluated = true;
      }
      return sourceType;
    };
  }

  /** Reads the runtime-accepted binding AST through the template expression product substrate. */
  bindingExpressionAst(productHandle: ProductHandle | null): ExpressionAstNode | null {
    return bindingExpressionAstForProduct(this.typeProjector.publication, productHandle);
  }

  optionElementsFor(select: HtmlElement, rendering: RuntimeRenderingEmission): readonly HtmlElement[] {
    const result: HtmlElement[] = [];
    // A bare <template> is inert. Only descend through the actual repeat
    // host in this rendering, not a custom resource with the same spelling.
    const rendersOptions = (element: HtmlElement) => rendering.controllers.some(controller => {
      if (controller.instructionProductHandle == null) return false;
      const read = this.typeProjector.publication;
      const instruction = read.readProductDetail(TemplateProductDetails.Instruction, controller.instructionProductHandle);
      return instruction instanceof HydrateTemplateControllerInstruction
        && instruction.node.productHandle === element.productHandle
        && frameworkTemplateControllerSemanticsForInstruction(read, instruction)?.controllerName === BuiltInTemplateControllerName.Repeat;
    });
    const visit = (reference: HtmlNodeReference): void => {
      const element = this.htmlElementFor(reference);
      if (element == null) {
        return;
      }
      const tagName = normalizeHtmlTagName(element.tagName);
      if (tagName === 'OPTION') {
        result.push(element);
        return;
      }
      if (tagName === 'OPTGROUP' || (tagName === 'TEMPLATE' && rendersOptions(element))) {
        for (const child of element.children) {
          visit(child);
        }
      }
    };
    for (const child of select.children) {
      visit(child);
    }
    return result;
  }

  private textContent(element: HtmlElement): string {
    return element.children.map((child) => {
      if (child.nodeKind === HtmlIrNodeKind.Text && child.productHandle != null) {
        const text = this.typeProjector.publication.readProductDetail(TemplateProductDetails.HtmlNode, child.productHandle);
        return text instanceof HtmlText ? text.data : '';
      }
      const childElement = this.htmlElementFor(child);
      return childElement == null ? '' : this.textContent(childElement);
    }).join('');
  }

  htmlElementFor(reference: HtmlNodeReference | null): HtmlElement | null {
    if (reference?.productHandle == null) {
      return null;
    }
    const node = this.typeProjector.publication.readProductDetail(TemplateProductDetails.HtmlNode, reference.productHandle);
    return node instanceof HtmlElement ? node : null;
  }

  private attributesFor(element: HtmlElement): readonly HtmlAttribute[] {
    return element.attributes
      .map((attribute) => attribute.productHandle == null
        ? null
        : this.typeProjector.publication.readProductDetail(TemplateProductDetails.HtmlAttribute, attribute.productHandle))
      .filter((attribute): attribute is HtmlAttribute => attribute != null);
  }

  attributeValue(element: HtmlElement, rawName: string): string | null {
    const attribute = this.attributesFor(element).find((candidate) =>
      candidate.rawName.toLowerCase() === rawName.toLowerCase()
    );
    return attribute?.rawValue ?? null;
  }

  hasAttribute(element: HtmlElement, rawName: string): boolean {
    return this.attributesFor(element).some((candidate) =>
      candidate.rawName.toLowerCase() === rawName.toLowerCase()
    );
  }
}

/** CheckedObserver prefers an own model property, not a literal model
 * attribute. Null means the native "on" default; undefined is unproved.
 * The channel and its explanation must identify the same supplier. */
export function checkedElementValueSource(
  input: HtmlElement, attributes: readonly HtmlAttribute[], rendering: RuntimeRenderingEmission,
  plan: BindingValueChannelDraftContext['input']['expressionResourcePlan'],
): PropertyBinding | InterpolationBinding | HtmlAttribute | null | undefined {
  for (const target of nativeInputCheckedBindingSemantics.elementValueTargets) {
    const matches = rendering.bindings.filter((binding): binding is PropertyBinding | InterpolationBinding =>
      (binding instanceof PropertyBinding || binding instanceof InterpolationBinding)
      && binding.node.productHandle === input.productHandle && binding.target === target);
    if (matches.length > 1) return undefined;
    const binding = matches[0];
    if (!binding) continue;
    if (binding instanceof PropertyBinding) {
      const mode = plan.effectivePropertyBindingMode(binding);
      if (mode === TemplateBindingMode.Open) return undefined;
      if (mode === TemplateBindingMode.FromView) {
        if (target === nativeInputCheckedBindingSemantics.modelTarget) return undefined;
        continue;
      }
    }
    return binding;
  }
  return attributes.find(attr => attr.rawName.toLowerCase() === 'value') ?? null;
}

function nearestTemplateControllerAncestor(
  store: ProductDetailReadView,
  controller: RuntimeControllerFrame | null,
  flowKind: BuiltInTemplateControllerFlowKind,
): RuntimeControllerFrame | null {
  let current = controller?.parent ?? null;
  while (current != null) {
    if (
      frameworkTemplateControllerSemanticsForController(
        store,
        current,
      )?.flowKind === flowKind
    ) {
      return current;
    }
    current = current.parent;
  }
  return null;
}

function staticStringValue(value: string): BindingValueExpression {
  return {
    valueType: null,
    valueDomain: [value],
    primitiveValueDomain: runtimeBindingStringPrimitiveDomain([value]),
  };
}

export function withCustomMatcherCoupling(
  couplings: readonly RuntimeBindingValueChannelCouplingKind[],
  usesCustomMatcher: boolean,
): readonly RuntimeBindingValueChannelCouplingKind[] {
  return usesCustomMatcher
    ? [...couplings, RuntimeBindingValueChannelCouplingKind.CustomMatcherComparison]
    : couplings;
}

export function isBroadTypeShape(
  shape: CheckerTypeShape | null | undefined,
  reference: CheckerTypeReference,
): boolean {
  return shape?.shapeKind === CheckerTypeShapeKind.Any
    || shape?.shapeKind === CheckerTypeShapeKind.Unknown
    || reference.display === 'any'
    || reference.display === 'unknown';
}

export function stringLiteralTypesForDomain(
  checker: ts.TypeChecker,
  values: readonly string[],
): readonly ts.Type[] {
  return checkerStringLiteralTypes(checker, values);
}
