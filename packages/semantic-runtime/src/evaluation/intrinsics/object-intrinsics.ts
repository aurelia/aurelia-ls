import ts from 'typescript';
import type { StaticInvocationFrame } from '../invocation.js';
import { readEvaluationEnumerableOwnEntries } from '../enumerable-own-properties.js';
import {
  evaluationArrayHasExactPositions,
} from '../array-value-operations.js';
import { evaluationIteratorProjection } from '../iterator-projection.js';
import {
  compactEvaluationOpenSeams,
  EvaluationOpenSeamKind,
  type EvaluationOpenSeam,
} from '../seams.js';
import {
  EvaluationArrayElement,
  EvaluationArrayValue,
  EvaluationObjectProperty,
  EvaluationObjectPropertyPresence,
  EvaluationObjectPropertyState,
  EvaluationObjectValue,
  EvaluationStringValue,
  EvaluationUndefined,
  EvaluationUnknownValue,
  EvaluationValueKind,
  openEvaluationObjectProperties,
  type EvaluationValue,
} from '../values.js';
import { EvaluationValueEvidence } from '../value-pressure.js';
import type { StaticIntrinsicEvaluationHost } from './contracts.js';
import {
  boundaryIntrinsicCallValue,
  evaluatePositionalIntrinsicArguments,
  isBoundaryEvaluationValue,
  stringCoercionText,
} from './shared.js';

export function evaluateObjectAssign(
  frame: StaticInvocationFrame<ts.CallExpression>,
  host: StaticIntrinsicEvaluationHost,
): EvaluationValue {
  const { node: call, moduleKey } = frame;
  const argumentRead = evaluatePositionalIntrinsicArguments(
    frame.argumentList,
    call,
    moduleKey,
    host,
    'Object.assign argument list did not close.',
  );
  if (argumentRead.kind === 'open') {
    return argumentRead.value;
  }
  const target = argumentRead.evidence[0];
  if (target?.value.kind !== EvaluationValueKind.Object || target.openSeams.length > 0) {
    return host.unknown('Object.assign target is not a closed local object.', call, moduleKey, EvaluationOpenSeamKind.DynamicMutation);
  }
  const object = target.value;
  const properties = object.properties;
  let mayHaveUnknownProperties = false;
  const shapeOpenSeams: EvaluationOpenSeam[] = [];
  const propertyOrderOpenSeams: EvaluationOpenSeam[] = [];
  for (let index = 1; index < argumentRead.evidence.length; index += 1) {
    const evidence = argumentRead.evidence[index]!;
    const argument = argumentRead.argumentList.elements[index]?.expression ?? call;
    const value = evidence.value;
    host.replayOpenSeams(evidence.openSeams);
    if (value.kind === EvaluationValueKind.Null || value.kind === EvaluationValueKind.Undefined) continue;
    if (value.kind !== EvaluationValueKind.Object) {
      mayHaveUnknownProperties = true;
      const checkpoint = host.checkpoint();
      host.open(EvaluationOpenSeamKind.DynamicMutation, 'Object.assign argument did not reduce to a known object.', argument, moduleKey, []);
      const pressure = compactEvaluationOpenSeams([
        ...evidence.openSeams,
        ...host.openSeamsSince(checkpoint),
      ]);
      openEvaluationObjectProperties(properties, pressure);
      shapeOpenSeams.push(...pressure);
      continue;
    }
    const directPressure = evidence.openSeams;
    propertyOrderOpenSeams.push(...value.propertyOrderOpenSeams, ...directPressure);
    if (value.mayHaveUnknownProperties) {
      const shapePressure = compactEvaluationOpenSeams([
        ...value.shapeOpenSeams,
        ...directPressure,
      ]);
      openEvaluationObjectProperties(properties, shapePressure);
      shapeOpenSeams.push(...shapePressure);
    }
    for (const [name, property] of value.properties) {
      const targetSite = properties.get(name)?.node;
      if (name === '__proto__' || (property.node != null && ts.isGetAccessorDeclaration(property.node))
        || (targetSite != null && (ts.isSetAccessorDeclaration(targetSite) || ts.isGetAccessorDeclaration(targetSite)))) {
        const checkpoint = host.checkpoint();
        host.open(EvaluationOpenSeamKind.DynamicMutation, 'Object.assign may invoke an accessor or change the target prototype.', argument, moduleKey, []);
        const pressure = host.openSeamsSince(checkpoint);
        openEvaluationObjectProperties(properties, pressure);
        object.retainShapeOpenSeams(pressure);
        object.mayHaveUnknownProperties = true;
        return new EvaluationUnknownValue('Object.assign property transfer is open.', call, true);
      }
      properties.set(name, property.withState(property.state, directPressure));
    }
    mayHaveUnknownProperties ||= value.mayHaveUnknownProperties;
  }
  object.mayHaveUnknownProperties ||= mayHaveUnknownProperties;
  object.retainShapeOpenSeams(shapeOpenSeams);
  object.retainPropertyOrderOpenSeams(propertyOrderOpenSeams);
  return object;
}

export function evaluateObjectValues(
  frame: StaticInvocationFrame<ts.CallExpression>,
  host: StaticIntrinsicEvaluationHost,
): EvaluationValue {
  const { node: call, moduleKey } = frame;
  const sourceRead = objectInvocationSource(frame, host, 'Object.values source retained open pressure.');
  if (sourceRead.kind === 'open') {
    return sourceRead.value;
  }
  const source = sourceRead.value;
  if (isBoundaryEvaluationValue(source)) {
    return boundaryIntrinsicCallValue(source, 'Object.values', call);
  }
  const entries = readEvaluationEnumerableOwnEntries(source);
  if (entries == null) {
    return host.unknown('Object.values source did not reduce to a known object.', call, moduleKey, EvaluationOpenSeamKind.DynamicCall);
  }
  return new EvaluationArrayValue(
    entries.entries.map((entry) =>
      new EvaluationArrayElement(entry.value, entry.expression, entry.openSeams)
    ),
    call,
    entries.toArrayShape(),
  );
}

export function evaluateObjectKeys(
  frame: StaticInvocationFrame<ts.CallExpression>,
  host: StaticIntrinsicEvaluationHost,
): EvaluationValue {
  const { node: call, moduleKey } = frame;
  const sourceRead = objectInvocationSource(frame, host, 'Object.keys source retained open pressure.');
  if (sourceRead.kind === 'open') {
    return sourceRead.value;
  }
  const source = sourceRead.value;
  if (isBoundaryEvaluationValue(source)) {
    return boundaryIntrinsicCallValue(source, 'Object.keys', call);
  }
  const entries = readEvaluationEnumerableOwnEntries(source);
  if (entries == null) {
    return host.unknown('Object.keys source did not reduce to a known object.', call, moduleKey, EvaluationOpenSeamKind.DynamicCall);
  }
  return new EvaluationArrayValue(
    entries.entries.map((entry) =>
      new EvaluationArrayElement(new EvaluationStringValue(entry.name, call), entry.expression)
    ),
    call,
    entries.toArrayShape(),
  );
}

export function evaluateObjectEntries(
  frame: StaticInvocationFrame<ts.CallExpression>,
  host: StaticIntrinsicEvaluationHost,
): EvaluationValue {
  const { node: call, moduleKey } = frame;
  const sourceRead = objectInvocationSource(frame, host, 'Object.entries source retained open pressure.');
  if (sourceRead.kind === 'open') {
    return sourceRead.value;
  }
  const source = sourceRead.value;
  if (isBoundaryEvaluationValue(source)) {
    return boundaryIntrinsicCallValue(source, 'Object.entries', call);
  }
  const entries = readEvaluationEnumerableOwnEntries(source);
  if (entries == null) {
    return host.unknown('Object.entries source did not reduce to a known object.', call, moduleKey, EvaluationOpenSeamKind.DynamicCall);
  }
  return new EvaluationArrayValue(
    entries.entries.map((entry) =>
      new EvaluationArrayElement(
        new EvaluationArrayValue([
          new EvaluationArrayElement(new EvaluationStringValue(entry.name, call), entry.expression),
          new EvaluationArrayElement(entry.value, entry.expression, entry.openSeams),
        ], call),
        entry.expression,
      )
    ),
    call,
    entries.toArrayShape(),
  );
}

export function evaluateObjectFromEntries(
  frame: StaticInvocationFrame<ts.CallExpression>,
  host: StaticIntrinsicEvaluationHost,
): EvaluationValue {
  const { node: call, moduleKey } = frame;
  const sourceRead = objectInvocationSource(frame, host, 'Object.fromEntries source retained open pressure.');
  if (sourceRead.kind === 'open') {
    return sourceRead.value;
  }
  const source = sourceRead.value;
  if (isBoundaryEvaluationValue(source)) {
    return boundaryIntrinsicCallValue(source, 'Object.fromEntries', call);
  }
  const entries = iterableEntriesForObjectFromEntries(source, call, moduleKey, host);
  if (entries == null) {
    return host.unknown('Object.fromEntries source did not reduce to known entries.', call, moduleKey, EvaluationOpenSeamKind.DynamicCall);
  }
  const properties = new Map<string, EvaluationObjectProperty>();
  let mayHaveUnknownProperties = entries.mayHaveUnknownEntries;
  const shapeOpenSeams: EvaluationOpenSeam[] = [];
  for (const entry of entries.entries) {
    if (entry.keyOpenSeams.length > 0) {
      host.replayOpenSeams(entry.keyOpenSeams);
      mayHaveUnknownProperties = true;
      openEvaluationObjectProperties(properties, entry.keyOpenSeams);
      shapeOpenSeams.push(...entry.keyOpenSeams);
      continue;
    }
    const key = stringCoercionText(entry.key);
    if (key == null) {
      mayHaveUnknownProperties = true;
      const checkpoint = host.checkpoint();
      host.open(EvaluationOpenSeamKind.DynamicCall, 'Object.fromEntries entry key did not reduce to a property key.', entry.node, moduleKey, []);
      const pressure = host.openSeamsSince(checkpoint);
      openEvaluationObjectProperties(properties, pressure);
      shapeOpenSeams.push(...pressure);
      continue;
    }
    properties.set(key, new EvaluationObjectProperty(
      key,
      entry.value,
      entry.node,
      EvaluationObjectPropertyState.Closed,
      entry.valueOpenSeams,
    ));
  }
  if (entries.mayHaveUnknownEntries) {
    const checkpoint = host.checkpoint();
    host.open(
      EvaluationOpenSeamKind.DynamicCall,
      'Object.fromEntries source retained unknown entry membership.',
      call,
      moduleKey,
      [],
    );
    const pressure = compactEvaluationOpenSeams([
      ...entries.openSeams,
      ...host.openSeamsSince(checkpoint),
    ]);
    openEvaluationObjectProperties(properties, pressure);
    shapeOpenSeams.push(...pressure);
  }
  return new EvaluationObjectValue(
    properties,
    mayHaveUnknownProperties,
    call,
    [],
    compactEvaluationOpenSeams(shapeOpenSeams),
    entries.orderOpenSeams,
  );
}

export interface ObjectFromEntriesEntry {
  readonly key: EvaluationValue;
  readonly value: EvaluationValue;
  readonly node: ts.Node;
  readonly keyOpenSeams: readonly EvaluationOpenSeam[];
  readonly valueOpenSeams: readonly EvaluationOpenSeam[];
}

export function iterableEntriesForObjectFromEntries(
  source: EvaluationValue,
  call: ts.CallExpression,
  moduleKey: string,
  host: StaticIntrinsicEvaluationHost,
): {
  readonly entries: readonly ObjectFromEntriesEntry[];
  readonly mayHaveUnknownEntries: boolean;
  readonly openSeams: readonly EvaluationOpenSeam[];
  readonly orderOpenSeams: readonly EvaluationOpenSeam[];
} | null {
  const projection = evaluationIteratorProjection(source, call, host.guardrails.maxLoopIterations);
  if (projection == null || (projection.shape.exactLength != null && projection.shape.exactLength > host.guardrails.maxLoopIterations)) {
    return null;
  }
  const entries: ObjectFromEntriesEntry[] = [];
  let mayHaveUnknownEntries = !projection.shape.hasExactPositions;
  for (const element of projection.elements) {
    const entry = objectFromEntriesEntry(element.value, element.expression ?? call, element.openSeams);
    if (entry == null) {
      mayHaveUnknownEntries = true;
      host.open(EvaluationOpenSeamKind.DynamicCall, 'Object.fromEntries element did not reduce to a known entry pair.', element.expression ?? call, moduleKey, []);
      continue;
    }
    entries.push(entry);
  }
  return {
    entries,
    mayHaveUnknownEntries,
    openSeams: projection.shape.aggregateOpenSeams,
    orderOpenSeams: projection.shape.orderOpenSeams,
  };
}

export function objectFromEntriesEntry(
  value: EvaluationValue,
  node: ts.Node,
  openSeams: readonly EvaluationOpenSeam[] = [],
): ObjectFromEntriesEntry | null {
  if (value.kind === EvaluationValueKind.Array) {
    if (!evaluationArrayHasExactPositions(value)) {
      return null;
    }
    const keyElement = value.elementAtRuntimeIndex(0);
    const valueElement = value.elementAtRuntimeIndex(1);
    return {
      key: keyElement?.value ?? EvaluationUndefined,
      value: valueElement?.value ?? EvaluationUndefined,
      node,
      keyOpenSeams: compactEvaluationOpenSeams([
        ...openSeams,
        ...(keyElement?.openSeams ?? []),
      ]),
      valueOpenSeams: compactEvaluationOpenSeams([
        ...openSeams,
        ...(valueElement?.openSeams ?? []),
      ]),
    };
  }
  if (value.kind === EvaluationValueKind.Object) {
    const keyProperty = value.properties.get('0');
    const valueProperty = value.properties.get('1');
    const key = keyProperty?.presence === EvaluationObjectPropertyPresence.Present
      ? keyProperty.value
      : null;
    const entryValue = valueProperty?.presence === EvaluationObjectPropertyPresence.Present
      ? valueProperty.value
      : null;
    if (keyProperty != null && valueProperty != null && key != null && entryValue != null) {
      return {
        key,
        value: entryValue,
        node,
        keyOpenSeams: compactEvaluationOpenSeams([
          ...openSeams,
          ...keyProperty.openSeams,
          ...keyProperty.presenceOpenSeams,
        ]),
        valueOpenSeams: compactEvaluationOpenSeams([
          ...openSeams,
          ...valueProperty.openSeams,
          ...valueProperty.presenceOpenSeams,
        ]),
      };
    }
  }
  return null;
}

function objectInvocationSource(
  frame: StaticInvocationFrame<ts.CallExpression>,
  host: StaticIntrinsicEvaluationHost,
  openReason: string,
): { readonly kind: 'known'; readonly value: EvaluationValue }
  | { readonly kind: 'open'; readonly value: EvaluationUnknownValue } {
  const argumentRead = evaluatePositionalIntrinsicArguments(
    frame.argumentList,
    frame.node,
    frame.moduleKey,
    host,
    `${openReason} Argument list did not close.`,
  );
  if (argumentRead.kind === 'open') {
    return argumentRead;
  }
  for (const evidence of argumentRead.evidence) {
    host.replayOpenSeams(evidence.openSeams);
  }
  const source = argumentRead.evidence[0]
    ?? new EvaluationValueEvidence(EvaluationUndefined, []);
  if (host.requiresClosedSynchronousEffects?.()
    && (source.value.kind === EvaluationValueKind.Class || source.value.kind === EvaluationValueKind.Instance || source.value.kind === EvaluationValueKind.Function)) {
    return {
      kind: 'open',
      value: host.unknown('Exact own property descriptors of class/function instances are not modeled for synchronous enumeration.', frame.node, frame.moduleKey, EvaluationOpenSeamKind.DynamicCall),
    };
  }
  return source.openSeams.length === 0
    ? { kind: 'known', value: source.value }
    : {
        kind: 'open',
        value: new EvaluationUnknownValue(openReason, frame.node, true),
      };
}
