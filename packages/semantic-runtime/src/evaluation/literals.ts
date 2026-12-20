import ts from 'typescript';
import { unwrapExpression } from './ts-syntax.js';
import { OpenSeamReasonKind } from '../kernel/open-seam.js';
import type { ModuleEnvironmentRecord } from './environment.js';
import {
  compactEvaluationOpenSeams,
  EvaluationOpenSeam,
  EvaluationOpenSeamKind,
} from './seams.js';
import { openSeamReasonKindForEvaluationBoundary } from './boundary-open-reason.js';
import {
  evaluationValueEvidence,
  unretainedEvaluationOpenSeams,
} from './value-pressure.js';
import {
  EvaluationArrayElement,
  EvaluationArrayShape,
  EvaluationArrayValue,
  EvaluationArrayUncertaintyKind,
  EvaluationBooleanValue,
  EvaluationNullValue,
  EvaluationNumberValue,
  EvaluationStringValue,
  EvaluationObjectUncertaintyKind,
  EvaluationFunctionValue,
  EvaluationObjectProperty,
  EvaluationObjectPropertyState,
  EvaluationObjectValue,
  EvaluationValueKind,
  evaluationArrayBoundarySpreadUncertainty,
  evaluationObjectBoundarySpreadUncertainty,
  mergeEvaluationArrayUncertainties,
  mergeEvaluationObjectUncertainties,
  openEvaluationObjectProperties,
  type EvaluationArrayUncertainty,
  type EvaluationObjectUncertainty,
  type EvaluationUnknownValue,
  type EvaluationValue,
} from './values.js';
import { evaluationIteratorProjection, type EvaluationIteratorProjection } from './iterator-projection.js';

/** Closed source literals only. Never resolve a name, access a property or run an operand. */
export function readStaticPrimitiveLiteral(current: ts.Expression): EvaluationValue | null {
  if (ts.isStringLiteralLike(current)) {
    return new EvaluationStringValue(current.text, current);
  }
  if (ts.isNumericLiteral(current)) {
    return new EvaluationNumberValue(Number(current.text), current);
  }
  if (current.kind === ts.SyntaxKind.TrueKeyword || current.kind === ts.SyntaxKind.FalseKeyword) {
    return new EvaluationBooleanValue(current.kind === ts.SyntaxKind.TrueKeyword, current);
  }
  if (current.kind === ts.SyntaxKind.NullKeyword) {
    return new EvaluationNullValue(current);
  }
  if (
    ts.isPrefixUnaryExpression(current)
    && (current.operator === ts.SyntaxKind.PlusToken || current.operator === ts.SyntaxKind.MinusToken)
  ) {
    const operand = readStaticPrimitiveLiteral(unwrapExpression(current.operand));
    return operand?.kind === EvaluationValueKind.Number
      ? new EvaluationNumberValue(
          current.operator === ts.SyntaxKind.MinusToken ? -operand.value : operand.value,
          current,
        )
      : null;
  }
  return null;
}

export interface StaticLiteralEvaluationHost {
  projectHostedIterable?(value: EvaluationValue, node: ts.Node, moduleKey: string): EvaluationIteratorProjection | null;
  maxArrayIterations(): number;

  evaluateExpression(
    expression: ts.Expression,
    environment: ModuleEnvironmentRecord,
    moduleKey: string,
    depth: number,
  ): EvaluationValue;

  readPropertyName(
    name: ts.PropertyName,
    environment: ModuleEnvironmentRecord,
    moduleKey: string,
    depth: number,
  ): string | null;

  open(
    seamKind: EvaluationOpenSeamKind,
    summary: string,
    node: ts.Node,
    moduleKey: string,
    reasonKinds?: readonly OpenSeamReasonKind[],
  ): void;

  unknown(
    reason: string,
    node: ts.Node,
    moduleKey: string,
    seamKind: EvaluationOpenSeamKind,
  ): EvaluationUnknownValue;

  openSeamCheckpoint(): number;

  openSeamsSince(checkpoint: number): readonly EvaluationOpenSeam[];

  consumeOpenSeamsSince(checkpoint: number): readonly EvaluationOpenSeam[];

  replayOpenSeams(openSeams: readonly EvaluationOpenSeam[]): void;

  syntaxKindName(node: ts.Node): string;
}

export function evaluateStaticArrayLiteral(
  literal: ts.ArrayLiteralExpression,
  environment: ModuleEnvironmentRecord,
  moduleKey: string,
  depth: number,
  host: StaticLiteralEvaluationHost,
): EvaluationValue {
  const elements: EvaluationArrayElement[] = [];
  let exactLength: number | null = 0;
  let hasExactElements = true;
  let hasExactOrder = true;
  const uncertainties: EvaluationArrayUncertainty[] = [];
  const extentOpenSeams: EvaluationOpenSeam[] = [];
  const elementOpenSeams: EvaluationOpenSeam[] = [];
  const orderOpenSeams: EvaluationOpenSeam[] = [];
  for (const element of literal.elements) {
    const checkpoint = host.openSeamCheckpoint();
    if (ts.isOmittedExpression(element)) {
      exactLength = exactLength == null ? null : exactLength + 1;
      host.consumeOpenSeamsSince(checkpoint);
      continue;
    }
    if (ts.isSpreadElement(element)) {
      const spread = host.evaluateExpression(element.expression, environment, moduleKey, depth + 1);
      const hostedProjection = host.projectHostedIterable?.(spread, element, moduleKey);
      if (hostedProjection == null && spread.kind === EvaluationValueKind.BoundaryValue) {
        exactLength = null;
        hasExactElements = false;
        uncertainties.push(evaluationArrayBoundarySpreadUncertainty(spread, element));
        const spreadOpenSeams = compactEvaluationOpenSeams([
          ...host.openSeamsSince(checkpoint),
          new EvaluationOpenSeam(
            EvaluationOpenSeamKind.DynamicLoop,
            `Array membership depends on boundary spread '${spread.path}'.`,
            element,
            moduleKey,
            [openSeamReasonKindForEvaluationBoundary(spread.boundaryKind)],
          ),
        ]);
        // Audit the reached runtime iteration; value-pressure keeps it on the shape rather than the binding edge.
        host.replayOpenSeams(spreadOpenSeams);
        extentOpenSeams.push(...spreadOpenSeams);
        elementOpenSeams.push(...spreadOpenSeams);
        continue;
      }
      const directPressure = unretainedEvaluationOpenSeams(spread, host.openSeamsSince(checkpoint));
      const projection = hostedProjection ?? evaluationIteratorProjection(spread, element, host.maxArrayIterations());
      if (projection == null) {
        exactLength = null;
        hasExactElements = false;
        uncertainties.push({
          kind: EvaluationArrayUncertaintyKind.NonArraySpread,
          node: element,
        });
        host.open(EvaluationOpenSeamKind.DynamicLoop, 'Array spread did not reduce to a modeled iterable.', element, moduleKey);
        const spreadOpenSeams = compactEvaluationOpenSeams([
          ...directPressure,
          ...host.openSeamsSince(checkpoint),
        ]);
        extentOpenSeams.push(...spreadOpenSeams);
        elementOpenSeams.push(...spreadOpenSeams);
        continue;
      }
      const withinGuardrail = projection.elements.length <= host.maxArrayIterations()
        && (
          projection.shape.exactLength == null
          || projection.shape.exactLength <= host.maxArrayIterations()
        );
      if (
        directPressure.length === 0
        && projection.shape.hasExactPositions
        && projection.shape.exactLength != null
        && withinGuardrail
      ) {
        const offset = exactLength;
        elements.push(...projection.elements.map((entry) => new EvaluationArrayElement(
          entry.value,
          entry.expression,
          entry.openSeams,
          offset == null || entry.runtimeIndex == null ? null : offset + entry.runtimeIndex,
        )));
        exactLength = exactLength == null
          ? null
          : exactLength + projection.shape.exactLength;
        continue;
      }
      let guardrailOpenSeams: readonly EvaluationOpenSeam[] = [];
      if (
        directPressure.length === 0
        && projection.shape.aggregateOpenSeams.length === 0
        && projection.shape.uncertainties.length === 0
        && !withinGuardrail
      ) {
        const guardrailCheckpoint = host.openSeamCheckpoint();
        host.open(
          EvaluationOpenSeamKind.DynamicLoop,
          'Array literal spread exceeds the static iteration guardrail.',
          element,
          moduleKey,
          [OpenSeamReasonKind.StaticEvaluationGuardrailLimit],
        );
        guardrailOpenSeams = host.openSeamsSince(guardrailCheckpoint);
      }
      const offset = exactLength;
      if (withinGuardrail) {
        elements.push(...projection.elements.map((entry) => new EvaluationArrayElement(
          entry.value,
          entry.expression,
          compactEvaluationOpenSeams([...entry.openSeams, ...directPressure]),
          offset == null || entry.runtimeIndex == null || directPressure.length > 0
            ? null
            : offset + entry.runtimeIndex,
        )));
      }
      exactLength = exactLength == null
        || projection.shape.exactLength == null
        || directPressure.length > 0
        ? null
        : exactLength + projection.shape.exactLength;
      hasExactElements &&= projection.shape.hasExactElements
        && directPressure.length === 0
        && withinGuardrail;
      hasExactOrder &&= projection.shape.hasExactOrder && directPressure.length === 0;
      uncertainties.push(...projection.shape.uncertainties);
      extentOpenSeams.push(...projection.shape.extentOpenSeams, ...directPressure);
      elementOpenSeams.push(
        ...projection.shape.elementOpenSeams,
        ...directPressure,
        ...guardrailOpenSeams,
      );
      orderOpenSeams.push(...projection.shape.orderOpenSeams, ...directPressure);
      continue;
    }
    const value = host.evaluateExpression(element, environment, moduleKey, depth + 1);
    const evidence = evaluationValueEvidence(value, host.consumeOpenSeamsSince(checkpoint));
    const runtimeIndex = exactLength;
    elements.push(new EvaluationArrayElement(
      evidence.value,
      element,
      evidence.openSeams,
      runtimeIndex,
    ));
    exactLength = exactLength == null ? null : exactLength + 1;
  }
  return new EvaluationArrayValue(
    elements,
    literal,
    EvaluationArrayShape.from({
      exactLength,
      hasExactElements,
      hasExactOrder,
      uncertainties: mergeEvaluationArrayUncertainties(uncertainties),
      extentOpenSeams,
      elementOpenSeams,
      orderOpenSeams,
    }),
  );
}

export function evaluateStaticObjectLiteral(
  literal: ts.ObjectLiteralExpression,
  environment: ModuleEnvironmentRecord,
  moduleKey: string,
  depth: number,
  host: StaticLiteralEvaluationHost,
): EvaluationValue {
  const properties = new Map<string, EvaluationObjectProperty>();
  let mayHaveUnknownProperties = false;
  const uncertainties: EvaluationObjectUncertainty[] = [];
  const shapeOpenSeams: EvaluationOpenSeam[] = [];
  const propertyOrderOpenSeams: EvaluationOpenSeam[] = [];
  for (const property of literal.properties) {
    const checkpoint = host.openSeamCheckpoint();
    if (ts.isPropertyAssignment(property)) {
      const name = host.readPropertyName(property.name, environment, moduleKey, depth + 1);
      if (name == null) {
        host.evaluateExpression(property.initializer, environment, moduleKey, depth + 1);
        mayHaveUnknownProperties = true;
        uncertainties.push({
          kind: EvaluationObjectUncertaintyKind.ComputedProperty,
          node: property.name,
        });
        const pressure = host.openSeamsSince(checkpoint);
        openEvaluationObjectProperties(properties, pressure);
        shapeOpenSeams.push(...pressure);
        continue;
      }
      const value = host.evaluateExpression(property.initializer, environment, moduleKey, depth + 1);
      const evidence = evaluationValueEvidence(value, host.consumeOpenSeamsSince(checkpoint));
      properties.set(name, new EvaluationObjectProperty(
        name,
        evidence.value,
        property,
        EvaluationObjectPropertyState.Closed,
        evidence.openSeams,
      ));
      continue;
    }
    if (ts.isShorthandPropertyAssignment(property)) {
      const value = host.evaluateExpression(property.name, environment, moduleKey, depth + 1);
      const evidence = evaluationValueEvidence(value, host.consumeOpenSeamsSince(checkpoint));
      properties.set(property.name.text, new EvaluationObjectProperty(
        property.name.text,
        evidence.value,
        property,
        EvaluationObjectPropertyState.Closed,
        evidence.openSeams,
      ));
      continue;
    }
    if (ts.isSpreadAssignment(property)) {
      const spread = host.evaluateExpression(property.expression, environment, moduleKey, depth + 1);
      if (spread.kind === EvaluationValueKind.BoundaryValue || spread.kind === EvaluationValueKind.BoundaryObject) {
        mayHaveUnknownProperties = true;
        uncertainties.push(evaluationObjectBoundarySpreadUncertainty(spread, property));
        const pressure = compactEvaluationOpenSeams([
          ...host.openSeamsSince(checkpoint),
          new EvaluationOpenSeam(
            EvaluationOpenSeamKind.DynamicMutation,
            `Object properties depend on boundary spread '${spread.path}'.`,
            property,
            moduleKey,
            [openSeamReasonKindForEvaluationBoundary(spread.boundaryKind)],
          ),
        ]);
        // Audit the reached runtime property copy; value-pressure keeps it on the shape rather than the binding edge.
        host.replayOpenSeams(pressure);
        openEvaluationObjectProperties(properties, pressure);
        shapeOpenSeams.push(...pressure);
        continue;
      }
      if (spread.kind === EvaluationValueKind.Object) {
        const directPressure = unretainedEvaluationOpenSeams(spread, host.openSeamsSince(checkpoint));
        propertyOrderOpenSeams.push(...spread.propertyOrderOpenSeams, ...directPressure);
        let pressure = compactEvaluationOpenSeams([
          ...spread.shapeOpenSeams,
          ...directPressure,
        ]);
        if (spread.mayHaveUnknownProperties || directPressure.length > 0) {
          if (pressure.length === 0) {
            host.open(
              EvaluationOpenSeamKind.DynamicMutation,
              'Object spread retained unknown property membership.',
              property,
              moduleKey,
            );
            pressure = host.openSeamsSince(checkpoint);
          }
          openEvaluationObjectProperties(properties, pressure);
          shapeOpenSeams.push(...pressure);
        }
        for (const [name, entry] of spread.properties) {
          properties.set(name, entry.withState(entry.state, directPressure));
        }
        mayHaveUnknownProperties ||= spread.mayHaveUnknownProperties || directPressure.length > 0;
        uncertainties.push(...spread.uncertainties);
        continue;
      }
      mayHaveUnknownProperties = true;
      uncertainties.push({
        kind: EvaluationObjectUncertaintyKind.NonObjectSpread,
        node: property,
      });
      host.open(EvaluationOpenSeamKind.DynamicMutation, 'Object spread did not reduce to a known object.', property, moduleKey);
      const pressure = host.openSeamsSince(checkpoint);
      openEvaluationObjectProperties(properties, pressure);
      shapeOpenSeams.push(...pressure);
      continue;
    }
    if (ts.isMethodDeclaration(property)) {
      const name = host.readPropertyName(property.name, environment, moduleKey, depth + 1);
      if (name == null) {
        mayHaveUnknownProperties = true;
        uncertainties.push({
          kind: EvaluationObjectUncertaintyKind.ComputedProperty,
          node: property.name,
        });
        const pressure = host.openSeamsSince(checkpoint);
        openEvaluationObjectProperties(properties, pressure);
        shapeOpenSeams.push(...pressure);
        continue;
      }
      const value = new EvaluationFunctionValue(property, environment, property);
      properties.set(name, new EvaluationObjectProperty(
        name,
        value,
        property,
        EvaluationObjectPropertyState.Closed,
        unretainedEvaluationOpenSeams(value, host.consumeOpenSeamsSince(checkpoint)),
      ));
      continue;
    }
    mayHaveUnknownProperties = true;
    uncertainties.push({
      kind: EvaluationObjectUncertaintyKind.UnsupportedMember,
      node: property,
    });
    host.open(EvaluationOpenSeamKind.UnsupportedExpression, `Object literal member ${host.syntaxKindName(property)} is not evaluated.`, property, moduleKey);
    const pressure = host.openSeamsSince(checkpoint);
    openEvaluationObjectProperties(properties, pressure);
    shapeOpenSeams.push(...pressure);
  }
  return new EvaluationObjectValue(
    properties,
    mayHaveUnknownProperties,
    literal,
    mergeEvaluationObjectUncertainties(uncertainties),
    compactEvaluationOpenSeams(shapeOpenSeams),
    compactEvaluationOpenSeams(propertyOrderOpenSeams),
  );
}
