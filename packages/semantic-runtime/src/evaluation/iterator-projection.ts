import type ts from 'typescript';

import {
  evaluationArrayIteratorElements,
} from './array-value-operations.js';
import { DefaultStaticEvaluationGuardrails } from './policy.js';
import {
  compactEvaluationOpenSeams,
  type EvaluationOpenSeam,
} from './seams.js';
import {
  EvaluationArrayElement,
  EvaluationArrayShape,
  EvaluationArrayValue,
  EvaluationKeyedCollectionEntryState,
  EvaluationStringValue,
  EvaluationUndefined,
  EvaluationValueKind,
  type EvaluationMapEntry,
  type EvaluationMapValue,
  type EvaluationSetElement,
  type EvaluationSetValue,
  type EvaluationValue,
} from './values.js';

/** Positional projection of a modeled iterator. Over budget, retain the
 * known extent without claiming to have drained the elements. */
export class EvaluationIteratorProjection {
  constructor(
    readonly elements: readonly EvaluationArrayElement[],
    readonly shape: EvaluationArrayShape,
  ) {}
}

export const enum EvaluationIteratorStepKind {
  /** One iterator value is available and advancement may continue. */
  Value = 'value',
  /** The modeled iterator is exhausted. */
  Done = 'done',
  /** Iterator membership, order, or one conditional entry prevents safe advancement. */
  Open = 'open',
}

export class EvaluationIteratorStep {
  readonly openSeams: readonly EvaluationOpenSeam[];

  constructor(
    readonly kind: EvaluationIteratorStepKind,
    readonly element: EvaluationArrayElement | null = null,
    openSeams: readonly EvaluationOpenSeam[] = [],
  ) {
    this.openSeams = compactEvaluationOpenSeams(openSeams);
  }
}

/** One live iterator, including a consumer-owned structural collection. */
export interface EvaluationIterator {
  next(): EvaluationIteratorStep;
}

/** Drain without callbacks; an open step or growth beyond the guardrail retains an open projection. */
export function drainEvaluationIterator(iterator: EvaluationIterator, maxIterations: number): EvaluationIteratorProjection {
  const elements: EvaluationArrayElement[] = [];
  for (;;) {
    const step = iterator.next();
    if (step.kind === EvaluationIteratorStepKind.Done) {
      return new EvaluationIteratorProjection(elements, EvaluationArrayShape.exact(elements.length));
    }
    if (step.kind === EvaluationIteratorStepKind.Open || step.element == null || elements.length >= maxIterations) {
      return new EvaluationIteratorProjection(elements, EvaluationArrayShape.from({
        exactLength: null, hasExactElements: false, hasExactOrder: true, uncertainties: [],
        extentOpenSeams: step.openSeams, elementOpenSeams: step.openSeams, orderOpenSeams: [],
      }));
    }
    elements.push(step.element.withRuntimeIndex(elements.length));
  }
}

/** Live evaluator iterator for built-in Array, Set, Map, and String values. */
export class EvaluationBuiltinIterator {
  private nextIndex = 0;
  private yieldedCount = 0;

  constructor(
    readonly source: EvaluationValue,
    readonly node: ts.Node,
  ) {}

  next(): EvaluationIteratorStep {
    switch (this.source.kind) {
      case EvaluationValueKind.Array:
        return this.nextArray(this.source);
      case EvaluationValueKind.Set:
        return this.nextSet(this.source);
      case EvaluationValueKind.Map:
        return this.nextMap(this.source);
      case EvaluationValueKind.String:
        return this.nextString(this.source.value);
      default:
        return new EvaluationIteratorStep(EvaluationIteratorStepKind.Open);
    }
  }

  private nextArray(source: EvaluationArrayValue): EvaluationIteratorStep {
    if (source.exactLength == null || source.mayHaveUnknownElements || source.mayHaveUnknownOrder) {
      return new EvaluationIteratorStep(
        EvaluationIteratorStepKind.Open,
        null,
        source.aggregateOpenSeams,
      );
    }
    if (this.nextIndex >= source.exactLength) {
      return new EvaluationIteratorStep(EvaluationIteratorStepKind.Done);
    }
    const runtimeIndex = this.nextIndex++;
    const element = source.elementAtRuntimeIndex(runtimeIndex);
    return new EvaluationIteratorStep(
      EvaluationIteratorStepKind.Value,
      new EvaluationArrayElement(
        element?.value ?? EvaluationUndefined,
        element?.expression ?? null,
        element?.openSeams ?? [],
        runtimeIndex,
      ),
    );
  }

  private nextSet(source: EvaluationSetValue): EvaluationIteratorStep {
    if (source.weak || !source.shape.hasExactOrder) {
      return new EvaluationIteratorStep(
        EvaluationIteratorStepKind.Open,
        null,
        source.aggregateOpenSeams,
      );
    }
    while (this.nextIndex < source.elements.length) {
      const element = source.elements[this.nextIndex++]!;
      if (element.state === EvaluationKeyedCollectionEntryState.Deleted) {
        continue;
      }
      if (element.state === EvaluationKeyedCollectionEntryState.Conditional) {
        return new EvaluationIteratorStep(
          EvaluationIteratorStepKind.Open,
          setIteratorElement(element, null),
          [...element.presenceOpenSeams, ...source.shape.membershipOpenSeams],
        );
      }
      this.yieldedCount += 1;
      return new EvaluationIteratorStep(
        EvaluationIteratorStepKind.Value,
        setIteratorElement(element, this.yieldedCount - 1),
      );
    }
    return source.exactSize != null
      ? new EvaluationIteratorStep(EvaluationIteratorStepKind.Done)
      : new EvaluationIteratorStep(
          EvaluationIteratorStepKind.Open,
          null,
          source.shape.membershipOpenSeams,
        );
  }

  private nextMap(source: EvaluationMapValue): EvaluationIteratorStep {
    if (source.weak || !source.shape.hasExactOrder) {
      return new EvaluationIteratorStep(
        EvaluationIteratorStepKind.Open,
        null,
        source.aggregateOpenSeams,
      );
    }
    while (this.nextIndex < source.entries.length) {
      const entry = source.entries[this.nextIndex++]!;
      if (entry.state === EvaluationKeyedCollectionEntryState.Deleted) {
        continue;
      }
      if (entry.state === EvaluationKeyedCollectionEntryState.Conditional) {
        return new EvaluationIteratorStep(
          EvaluationIteratorStepKind.Open,
          mapIteratorElement(entry, this.node, null),
          [...entry.presenceOpenSeams, ...source.shape.membershipOpenSeams],
        );
      }
      this.yieldedCount += 1;
      return new EvaluationIteratorStep(
        EvaluationIteratorStepKind.Value,
        mapIteratorElement(entry, this.node, this.yieldedCount - 1),
      );
    }
    return source.exactSize != null
      ? new EvaluationIteratorStep(EvaluationIteratorStepKind.Done)
      : new EvaluationIteratorStep(
          EvaluationIteratorStepKind.Open,
          null,
          source.shape.membershipOpenSeams,
        );
  }

  private nextString(value: string): EvaluationIteratorStep {
    const point = value.codePointAt(this.nextIndex);
    if (point == null) {
      return new EvaluationIteratorStep(EvaluationIteratorStepKind.Done);
    }
    const character = String.fromCodePoint(point);
    this.nextIndex += character.length;
    return new EvaluationIteratorStep(
      EvaluationIteratorStepKind.Value,
      new EvaluationArrayElement(
        new EvaluationStringValue(character, this.node),
        null,
        [],
        this.yieldedCount++,
      ),
    );
  }
}

/** Project one modeled built-in iterable without executing user callbacks between iterator steps. */
export function evaluationIteratorProjection(
  source: EvaluationValue,
  node: ts.Node | null,
  maxIterations = DefaultStaticEvaluationGuardrails.maxLoopIterations,
): EvaluationIteratorProjection | null {
  switch (source.kind) {
    case EvaluationValueKind.Array: {
      // Check the logical length *before* producing one value per hole.
      if (source.exactLength != null && source.exactLength > maxIterations) {
        return new EvaluationIteratorProjection([], source.shape.withUnknownElements([]));
      }
      const elements = evaluationArrayIteratorElements(source) ?? source.elements.map((element) =>
        element.withRuntimeIndex(null)
      );
      return new EvaluationIteratorProjection(elements, source.shape);
    }
    case EvaluationValueKind.Set:
      if (source.weak) return null;
      if (source.exactSize != null && source.exactSize > maxIterations) return keyedIteratorProjection([], source);
      return keyedIteratorProjection(
        source.elements
          .filter((element) => element.state !== EvaluationKeyedCollectionEntryState.Deleted)
          .map((element, runtimeIndex) => setIteratorElement(
            element,
            element.state === EvaluationKeyedCollectionEntryState.Present
              && source.shape.hasExactOrder
              ? runtimeIndex
              : null,
          )),
        source,
      );
    case EvaluationValueKind.Map:
      if (source.weak) return null;
      if (source.exactSize != null && source.exactSize > maxIterations) return keyedIteratorProjection([], source);
      return keyedIteratorProjection(
        source.entries
          .filter((entry) => entry.state !== EvaluationKeyedCollectionEntryState.Deleted)
          .map((entry, runtimeIndex) => mapIteratorElement(
            entry,
            node,
            entry.state === EvaluationKeyedCollectionEntryState.Present
              && source.shape.hasExactOrder
              ? runtimeIndex
              : null,
          )),
        source,
      );
    case EvaluationValueKind.String: {
      // Count code points, not code units. A spread still needs the exact
      // offset of any following argument even when the elements stay open.
      const elements: EvaluationArrayElement[] = [];
      let length = 0;
      for (const character of source.value) {
        if (length < maxIterations) {
          elements.push(new EvaluationArrayElement(new EvaluationStringValue(character, node), null, [], length));
        }
        ++length;
      }
      const shape = EvaluationArrayShape.exact(length);
      return length > maxIterations
        ? new EvaluationIteratorProjection([], shape.withUnknownElements([]))
        : new EvaluationIteratorProjection(elements, shape);
    }
    default:
      return null;
  }
}

function keyedIteratorProjection(
  elements: readonly EvaluationArrayElement[],
  source: EvaluationSetValue | EvaluationMapValue,
): EvaluationIteratorProjection {
  const exactMembership = source.exactSize != null
    && source.shape.hasExactMembership
    && elements.length === source.exactSize;
  const exactPositions = exactMembership
    && source.shape.hasExactOrder
    && elements.every((element, index) => element.runtimeIndex === index);
  return new EvaluationIteratorProjection(
    exactPositions ? elements : elements.map((element) => element.withRuntimeIndex(null)),
    EvaluationArrayShape.from({
      exactLength: source.exactSize,
      hasExactElements: exactMembership,
      hasExactOrder: source.shape.hasExactOrder,
      uncertainties: [],
      extentOpenSeams: source.shape.sizeOpenSeams,
      elementOpenSeams: source.shape.membershipOpenSeams,
      orderOpenSeams: source.shape.orderOpenSeams,
    }),
  );
}

function setIteratorElement(
  element: EvaluationSetElement,
  runtimeIndex: number | null,
): EvaluationArrayElement {
  return new EvaluationArrayElement(
    element.value,
    element.expression,
    [...element.openSeams, ...element.presenceOpenSeams],
    runtimeIndex,
  );
}

function mapIteratorElement(
  entry: EvaluationMapEntry,
  node: ts.Node | null,
  runtimeIndex: number | null,
): EvaluationArrayElement {
  return new EvaluationArrayElement(
    new EvaluationArrayValue([
      new EvaluationArrayElement(entry.key, entry.keyExpression, entry.keyOpenSeams, 0),
      new EvaluationArrayElement(entry.value, entry.valueExpression, entry.valueOpenSeams, 1),
    ], node, EvaluationArrayShape.exact(2)),
    entry.keyExpression ?? entry.valueExpression,
    entry.presenceOpenSeams,
    runtimeIndex,
  );
}
