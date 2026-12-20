import {
  BindingContextSlot,
  type BindingScope,
  BindingScopeOwnerKind,
} from '../configuration/scope.js';
import { uncommittedScopeFromParent } from '../configuration/uncommitted-binding-scope.js';
import type {
  ArrowFunction,
  CallMemberExpression,
} from '../expression/ast.js';
import {
  AureliaArrayCallbackParameterShape,
  aureliaArrayMethodSemanticsFor,
} from '../expression/array-method-semantics.js';
import { unwrapExpressionAstNodeParens } from '../expression/parse-result-inspection.js';
import {
  EvaluationArrayCallbackClosure,
  EvaluationArrayCallbackRead,
  type EvaluationArrayMethodDecision,
  EvaluationArrayMethodDecisionKind,
  evaluationArrayFilterDecision,
  evaluationArrayFindDecision,
  evaluationArrayFindIndexDecision,
  evaluationArrayFlatMapDecision,
  evaluationArrayForEachDecision,
  evaluationArrayMapDecision,
  evaluationArrayQuantifierDecision,
  evaluationArrayReduceDecision,
} from '../evaluation/array-callback-values.js';
import {
  denseEvaluationArrayElements,
  evaluationArrayConcat,
  evaluationArrayIncludes,
  evaluationArrayIndexOf,
  evaluationArrayJoin,
  evaluationArrayFlat,
  evaluationArraySlice,
  evaluationArraySortedElements,
  evaluationArrayToReversed,
  evaluationArrayToSpliced,
  evaluationArrayWith,
  defaultEvaluationArraySortCompare,
} from '../evaluation/array-value-operations.js';
import {
  EvaluationArrayElement,
  EvaluationArrayShape,
  EvaluationArrayUncertaintyKind,
  EvaluationArrayValue,
  EvaluationBooleanValue,
  EvaluationNumberValue,
  EvaluationStringValue,
  EvaluationUndefined,
  EvaluationUnknownValue,
  EvaluationValueKind,
  type EvaluationValue,
} from '../evaluation/values.js';
import { EvaluationValueEvidence } from '../evaluation/value-pressure.js';
import type { EvaluationOpenSeam } from '../evaluation/seams.js';
import {
  readArrayStartIndex,
  readArrayAtIndex,
  readArrayLastIndexStart,
  readArraySpliceDeleteCount,
  readArrayWithIndex,
  readSliceBound,
  stringCoercionText,
} from '../evaluation/value-coercion.js';
import type { KernelStoreReadView } from '../kernel/store.js';
import {
  openBindingSourceNeedsRuntimeValue,
  RuntimeBindingSourceValueEvaluation,
  RuntimeBindingSourceValueEvaluationClosure,
  bindingSourceValueEvaluationResult,
  bindingSourceValueEvaluationWithPressure,
} from '../configuration/binding-source-value-evaluation.js';
import type { RuntimeBindingSourceValueEvaluationContext } from './binding-source-value-evaluation-context.js';

const maxSourceValueCallbackEvaluations = 1_000;

/** Binding-source reducer for native array methods on closed source-value arrays. */
export class RuntimeBindingSourceArrayMethodEvaluator {
  constructor(
    private readonly store: KernelStoreReadView,
    private readonly evaluateContext: (
      context: RuntimeBindingSourceValueEvaluationContext,
    ) => RuntimeBindingSourceValueEvaluation,
  ) {}

  evaluateMemberCall(
    expression: CallMemberExpression,
    receiver: EvaluationValue,
    context: RuntimeBindingSourceValueEvaluationContext,
  ): RuntimeBindingSourceValueEvaluation | null {
    if (receiver.kind !== EvaluationValueKind.Array) {
      return null;
    }

    const method = expression.name.name;
    const semantics = aureliaArrayMethodSemanticsFor(method);
    if (!semantics) return null;
    const first = expression.args[0] && unwrapExpressionAstNodeParens(expression.args[0]);
    const callback = semantics.callbackParameterShape && first?.$kind === 'ArrowFunction' ? first : null;
    if (method === 'sort') {
      return openBindingSourceNeedsRuntimeValue('Array.sort source-value reduction is intentionally open because it mutates the receiver.');
    }
    if (semantics.callbackParameterShape && !callback && method !== 'toSorted') return null;

    // astEvaluate evaluates every argument before invoking the method, even
    // thisArg for an inline arrow or extra arguments the method ignores.
    // The callback itself is a closure: evaluate only the visited bodies.
    const args: EvaluationValueEvidence[] = [];
    const pressure: RuntimeBindingSourceValueEvaluation[] = [];
    for (let index = callback ? 1 : 0; index < expression.args.length; index++) {
      const input = expression.args[index]!;
      const initial = semantics.callbackParameterShape === AureliaArrayCallbackParameterShape.Reducer && index === 1;
      // Creating another arrow in an ignored position does not run its body.
      if (callback && !initial && unwrapExpressionAstNodeParens(input).$kind === 'ArrowFunction') continue;
      const argument = this.evaluateContext(context.child(input));
      if (argument.abruptCompletion != null) return bindingSourceValueEvaluationWithPressure(argument, pressure);
      if (argument.closure === RuntimeBindingSourceValueEvaluationClosure.Open) {
        const slot = (method === 'with' && index === 1) || (method === 'toSpliced' && index >= 2);
        if (!initial && !(slot && argument.value != null)) {
          return bindingSourceValueEvaluationWithPressure(RuntimeBindingSourceValueEvaluation.open(
            argument.openReason ?? `Array.${method} argument ${index} did not close.`,
            argument.openReasonKinds,
            null,
            argument.openSeams,
          ), pressure);
        }
        pressure.push(argument);
      }
      args.push(new EvaluationValueEvidence(
        argument.value ?? new EvaluationUnknownValue(argument.openReason ?? `Array.${method} initial value did not close.`),
        argument.openSeams,
      ));
    }

    const result = callback == null
      ? this.evaluateValues(method, receiver, args, context)
      : this.evaluateCallback(method, receiver, callback, args[0] ?? null, context);
    return pressure.length === 0 ? result : bindingSourceValueEvaluationWithPressure(result, pressure);
  }

  private evaluateCallback(
    method: string,
    receiver: EvaluationArrayValue,
    callback: ArrowFunction,
    initial: EvaluationValueEvidence | null,
    context: RuntimeBindingSourceValueEvaluationContext,
  ): RuntimeBindingSourceValueEvaluation {
    const length = method === 'toSorted' ? receiver.elements.length : receiver.exactLength ?? Number.POSITIVE_INFINITY;
    if ((method === 'toSorted' ? length * length : length) > maxSourceValueCallbackEvaluations) {
      return openBindingSourceNeedsRuntimeValue(`Array.${method} exceeded the source-value callback budget.`);
    }

    switch (method) {
      case 'map':
        return this.evaluateMapCall(receiver, callback, context);
      case 'flatMap':
        return this.evaluateFlatMapCall(receiver, callback, context);
      case 'filter':
        return this.evaluateFilterCall(receiver, callback, context);
      case 'find':
      case 'findLast':
        return this.evaluateFindCall(receiver, callback, context, method === 'findLast');
      case 'findIndex':
      case 'findLastIndex':
        return this.evaluateFindIndexCall(receiver, callback, context, method === 'findLastIndex');
      case 'some':
      case 'every':
        return this.evaluateQuantifierCall(receiver, callback, context, method);
      case 'forEach':
        return this.evaluateForEachCall(receiver, callback, context);
      case 'reduce':
      case 'reduceRight':
        return this.evaluateReduceCall(receiver, callback, context, method === 'reduceRight', initial);
      case 'toSorted':
        return this.evaluateToSortedCall(receiver, callback, context);
      default:
        return openBindingSourceNeedsRuntimeValue(`Array.${method} callback source-value reduction is not modeled yet.`);
    }
  }

  private evaluateValues(
    method: string,
    receiver: EvaluationArrayValue,
    args: readonly EvaluationValueEvidence[],
    context: RuntimeBindingSourceValueEvaluationContext,
  ): RuntimeBindingSourceValueEvaluation {
    const first = args[0]?.value ?? EvaluationUndefined;
    const second = args[1]?.value;
    switch (method) {
      case 'concat':
        return RuntimeBindingSourceValueEvaluation.value(evaluationArrayConcat(
          receiver, args.map(toArrayElement), EvaluationArrayShape.exact(args.length), null,
        ));
      case 'flat': {
        const depth = first.kind === EvaluationValueKind.Undefined ? 1
          : first.kind === EvaluationValueKind.Number && Number.isFinite(first.value)
            ? Math.max(0, Math.trunc(first.value)) : null;
        return depth == null
          ? openBindingSourceNeedsRuntimeValue('Array.flat depth did not reduce to a finite number.')
          : RuntimeBindingSourceValueEvaluation.value(evaluationArrayFlat(receiver, depth, null));
      }
      case 'join':
        return this.evaluateJoinCall(receiver, first);
      case 'toSorted':
        return first.kind === EvaluationValueKind.Undefined
          ? this.evaluateToSortedCall(receiver, null, context)
          : openBindingSourceNeedsRuntimeValue('Array.toSorted requires an inline arrow function or no comparator.');
      case 'toReversed':
      case 'toSpliced':
      case 'with':
        return this.evaluateCopy(method, receiver, args);
      case 'at':
      case 'includes':
      case 'indexOf':
      case 'lastIndexOf':
      case 'slice': {
        const length = receiver.exactLength;
        if (length == null || receiver.mayHaveUnknownElements || receiver.mayHaveUnknownOrder) {
          return openBindingSourceNeedsRuntimeValue(`Array.${method} receiver extent, membership or order did not close.`);
        }
        if (method === 'at') {
          const index = readArrayAtIndex(first, length);
          if (index == null) return openBindingSourceNeedsRuntimeValue('Array.at index did not reduce to a finite number.');
          const element = receiver.elementAtRuntimeIndex(index);
          return element == null
            ? RuntimeBindingSourceValueEvaluation.value(EvaluationUndefined)
            : this.readElementResult(element.value, element.openSeams);
        }
        if (method === 'slice') {
          const start = readSliceBound(first, length, 0);
          const end = readSliceBound(second ?? EvaluationUndefined, length, length);
          return start == null || end == null
            ? openBindingSourceNeedsRuntimeValue('Array.slice range did not close.')
            : RuntimeBindingSourceValueEvaluation.value(evaluationArraySlice(
                receiver, Math.min(Math.max(start, 0), length), Math.min(Math.max(end, 0), length), null,
              ));
        }
        const reverse = method === 'lastIndexOf';
        const start = reverse ? readArrayLastIndexStart(second ?? null, length)
          : readArrayStartIndex(second ?? EvaluationUndefined, length);
        if (start == null) return openBindingSourceNeedsRuntimeValue(`Array.${method} start index did not close.`);
        if (method === 'includes') {
          const read = evaluationArrayIncludes(receiver, first, start);
          return this.readElementResult(read.value == null ? null : new EvaluationBooleanValue(read.value, null), read.openSeams);
        }
        const read = evaluationArrayIndexOf(receiver, first, start, reverse);
        return this.readElementResult(read.value == null ? null : new EvaluationNumberValue(read.value, null), read.openSeams);
      }
      default:
        return openBindingSourceNeedsRuntimeValue(`Array.${method} is type-visible but depends on runtime mutation or unmodeled host array semantics for source-value reduction.`);
    }
  }

  private readElementResult(value: EvaluationValue | null, seams: readonly EvaluationOpenSeam[]): RuntimeBindingSourceValueEvaluation {
    return bindingSourceValueEvaluationResult(value, seams.map(seam => seam.summary), null, [], seams);
  }

  private evaluateJoinCall(
    receiver: EvaluationArrayValue,
    argument: EvaluationValue,
  ): RuntimeBindingSourceValueEvaluation {
    if (receiver.mayHaveUnknownElements || receiver.mayHaveUnknownOrder) {
      return openBindingSourceNeedsRuntimeValue('Array.join receiver membership or order did not close.');
    }
    if (receiver.exactLength == null || receiver.exactLength > maxSourceValueCallbackEvaluations) {
      return openBindingSourceNeedsRuntimeValue('Array.join receiver exceeds the source-value iteration budget.');
    }
    const separator = argument.kind === EvaluationValueKind.Undefined ? ',' : stringCoercionText(argument);
    if (separator == null) {
      return openBindingSourceNeedsRuntimeValue('Array.join separator did not reduce to a string-coercible value.');
    }
    const joined = evaluationArrayJoin(receiver, separator);
    if (joined != null) return RuntimeBindingSourceValueEvaluation.value(new EvaluationStringValue(joined, null));
    const seams = receiver.elements.flatMap(element => element.openSeams);
    return seams.length === 0
      ? openBindingSourceNeedsRuntimeValue('Array.join element did not reduce to a string-coercible value.')
      : this.readElementResult(null, seams);
  }

  private evaluateToSortedCall(
    receiver: EvaluationArrayValue,
    comparator: ArrowFunction | null,
    context: RuntimeBindingSourceValueEvaluationContext,
  ): RuntimeBindingSourceValueEvaluation {
    if (
      receiver.exactLength == null
      || receiver.exactLength > maxSourceValueCallbackEvaluations
      || receiver.mayHaveUnknownElements
      || receiver.mayHaveUnknownOrder
    ) {
      return openBindingSourceNeedsRuntimeValue('Array.toSorted receiver exceeds the source-value iteration budget.');
    }
    const dense = denseEvaluationArrayElements(receiver)!;
    const comparatorPressure: RuntimeBindingSourceValueEvaluation[] = [];
    const orderOpenSeams: EvaluationOpenSeam[] = [];
    let comparatorBlocker: RuntimeBindingSourceValueEvaluation | null = null;
    const sorted = comparator == null
      ? evaluationArraySortedElements(
          dense,
          (left, right) => {
            if (left.openSeams.length > 0 || right.openSeams.length > 0) {
              orderOpenSeams.push(...left.openSeams, ...right.openSeams);
              return null;
            }
            return defaultEvaluationArraySortCompare(left, right);
          },
        )
      : evaluationArraySortedElements(dense, (left, right) => {
          if (comparatorBlocker != null) {
            return null;
          }
          const result = this.evaluateArrowFunctionCallback(
            comparator,
            [
              new EvaluationValueEvidence(left.value, left.openSeams),
              new EvaluationValueEvidence(right.value, right.openSeams),
            ],
            context,
            'Array.toSorted comparator',
          );
          if (result.abruptCompletion != null) {
            comparatorBlocker = result;
            return null;
          }
          if (result.closure === RuntimeBindingSourceValueEvaluationClosure.Open) {
            comparatorPressure.push(result);
            orderOpenSeams.push(...result.openSeams);
            return null;
          }
          const comparatorValue = result.executableValue;
          return comparatorValue?.kind === EvaluationValueKind.Number
            ? comparatorValue.value
            : null;
        });
    if (comparatorBlocker != null) {
      return bindingSourceValueEvaluationWithPressure(comparatorBlocker, comparatorPressure);
    }
    const shape = sorted.mayHaveUnknownOrder
      ? receiver.shape.withUnknownOrder(orderOpenSeams, {
          kind: EvaluationArrayUncertaintyKind.UnknownOrder,
          node: null,
        })
      : EvaluationArrayShape.exact(receiver.exactLength);
    const result = RuntimeBindingSourceValueEvaluation.value(new EvaluationArrayValue(sorted.elements, null, shape));
    const methodPressure = receiver.mayHaveUnknownElements || receiver.mayHaveUnknownOrder || sorted.mayHaveUnknownOrder
      ? [openBindingSourceNeedsRuntimeValue('Array.toSorted result order or membership did not close.')]
      : [];
    return bindingSourceValueEvaluationWithPressure(result, [...comparatorPressure, ...methodPressure]);
  }

  private evaluateCopy(
    method: 'toReversed' | 'toSpliced' | 'with',
    receiver: EvaluationArrayValue,
    args: readonly EvaluationValueEvidence[],
  ): RuntimeBindingSourceValueEvaluation {
    const length = receiver.exactLength;
    if (length == null || length > maxSourceValueCallbackEvaluations) {
      return openBindingSourceNeedsRuntimeValue(`Array.${method} receiver exceeds the source-value iteration budget.`);
    }
    if (method === 'toReversed') {
      return RuntimeBindingSourceValueEvaluation.value(evaluationArrayToReversed(receiver, null));
    }
    if (receiver.mayHaveUnknownElements || receiver.mayHaveUnknownOrder) {
      return openBindingSourceNeedsRuntimeValue(`Array.${method} receiver membership or order did not close.`);
    }

    const first = args[0]?.value ?? EvaluationUndefined;
    if (method === 'with') {
      const index = readArrayWithIndex(first, length);
      if (index == null) return openBindingSourceNeedsRuntimeValue('Array.with index did not reduce to an in-range index.');
      const replacement = args[1] ? toArrayElement(args[1]) : new EvaluationArrayElement(EvaluationUndefined, null);
      return RuntimeBindingSourceValueEvaluation.value(evaluationArrayWith(receiver, index, replacement, null));
    }

    const start = readArrayStartIndex(first, length);
    if (start == null) return openBindingSourceNeedsRuntimeValue('Array.toSpliced start index did not reduce to a finite number.');
    const deleteCount = readArraySpliceDeleteCount(args[1]?.value ?? null, start, length, args.length > 0, args.length > 1);
    if (deleteCount == null) return openBindingSourceNeedsRuntimeValue('Array.toSpliced delete count did not reduce to a finite number.');
    const inserted = args.slice(2).map(toArrayElement);
    return RuntimeBindingSourceValueEvaluation.value(evaluationArrayToSpliced(
      receiver, start, deleteCount, inserted, EvaluationArrayShape.exact(inserted.length), null,
    ));
  }

  private evaluateMapCall(
    receiver: EvaluationArrayValue,
    callback: ArrowFunction,
    context: RuntimeBindingSourceValueEvaluationContext,
  ): RuntimeBindingSourceValueEvaluation {
    return this.foldDecision(evaluationArrayMapDecision(
      receiver,
      null,
      (arguments_, index) => this.evaluateCallbackRead(callback, arguments_, context, `Array.map callback ${index}`),
    ));
  }

  private evaluateFlatMapCall(
    receiver: EvaluationArrayValue,
    callback: ArrowFunction,
    context: RuntimeBindingSourceValueEvaluationContext,
  ): RuntimeBindingSourceValueEvaluation {
    return this.foldDecision(evaluationArrayFlatMapDecision(
      receiver,
      null,
      (arguments_, index) => this.evaluateCallbackRead(callback, arguments_, context, `Array.flatMap callback ${index}`),
    ));
  }

  private evaluateFilterCall(
    receiver: EvaluationArrayValue,
    callback: ArrowFunction,
    context: RuntimeBindingSourceValueEvaluationContext,
  ): RuntimeBindingSourceValueEvaluation {
    return this.foldDecision(evaluationArrayFilterDecision(
      receiver,
      null,
      (arguments_, index) => this.evaluateCallbackRead(callback, arguments_, context, `Array.filter predicate ${index}`),
    ));
  }

  private evaluateFindCall(
    receiver: EvaluationArrayValue,
    callback: ArrowFunction,
    context: RuntimeBindingSourceValueEvaluationContext,
    rightToLeft: boolean,
  ): RuntimeBindingSourceValueEvaluation {
    const method = rightToLeft ? 'findLast' : 'find';
    return this.foldDecision(evaluationArrayFindDecision(
      receiver,
      null,
      rightToLeft,
      (arguments_, index) => this.evaluateCallbackRead(callback, arguments_, context, `Array.${method} predicate ${index}`),
    ));
  }

  private evaluateFindIndexCall(
    receiver: EvaluationArrayValue,
    callback: ArrowFunction,
    context: RuntimeBindingSourceValueEvaluationContext,
    rightToLeft: boolean,
  ): RuntimeBindingSourceValueEvaluation {
    const method = rightToLeft ? 'findLastIndex' : 'findIndex';
    return this.foldDecision(evaluationArrayFindIndexDecision(
      receiver,
      null,
      rightToLeft,
      (arguments_, index) => this.evaluateCallbackRead(callback, arguments_, context, `Array.${method} predicate ${index}`),
    ));
  }

  private evaluateQuantifierCall(
    receiver: EvaluationArrayValue,
    callback: ArrowFunction,
    context: RuntimeBindingSourceValueEvaluationContext,
    kind: 'some' | 'every',
  ): RuntimeBindingSourceValueEvaluation {
    return this.foldDecision(evaluationArrayQuantifierDecision(
      receiver,
      null,
      kind,
      (arguments_, index) => this.evaluateCallbackRead(callback, arguments_, context, `Array.${kind} predicate ${index}`),
    ));
  }

  private evaluateForEachCall(
    receiver: EvaluationArrayValue,
    callback: ArrowFunction,
    context: RuntimeBindingSourceValueEvaluationContext,
  ): RuntimeBindingSourceValueEvaluation {
    return this.foldDecision(evaluationArrayForEachDecision(
      receiver,
      null,
      (arguments_, index) => this.evaluateCallbackRead(callback, arguments_, context, `Array.forEach callback ${index}`),
    ));
  }

  private evaluateReduceCall(
    receiver: EvaluationArrayValue,
    callback: ArrowFunction,
    context: RuntimeBindingSourceValueEvaluationContext,
    rightToLeft: boolean,
    initialValue: EvaluationValueEvidence | null,
  ): RuntimeBindingSourceValueEvaluation {
    const method = rightToLeft ? 'reduceRight' : 'reduce';
    return this.foldDecision(evaluationArrayReduceDecision(
      receiver,
      null,
      rightToLeft,
      initialValue,
      [],
      (arguments_, index) => this.evaluateCallbackRead(callback, arguments_, context, `Array.${method} reducer ${index}`),
    ));
  }

  private evaluateCallbackRead(
    callback: ArrowFunction,
    argumentValues: readonly EvaluationValueEvidence[],
    context: RuntimeBindingSourceValueEvaluationContext,
    localKey: string,
  ): EvaluationArrayCallbackRead<RuntimeBindingSourceValueEvaluation, RuntimeBindingSourceValueEvaluation> {
    const result = this.evaluateArrowFunctionCallback(callback, argumentValues, context, localKey);
    if (result.abruptCompletion != null) {
      return EvaluationArrayCallbackRead.blocked(result);
    }
    const value = result.value ?? new EvaluationUnknownValue(
      result.openReason ?? `${localKey} did not produce a source value.`,
    );
    return EvaluationArrayCallbackRead.value(
      new EvaluationValueEvidence(value, result.openSeams),
      result.closure === RuntimeBindingSourceValueEvaluationClosure.Value
        ? EvaluationArrayCallbackClosure.Value
        : EvaluationArrayCallbackClosure.Open,
      result.closure === RuntimeBindingSourceValueEvaluationClosure.Open && result.openSeams.length === 0
        ? [result]
        : [],
    );
  }

  private foldDecision(
    decision: EvaluationArrayMethodDecision<RuntimeBindingSourceValueEvaluation, RuntimeBindingSourceValueEvaluation>,
  ): RuntimeBindingSourceValueEvaluation {
    if (decision.kind === EvaluationArrayMethodDecisionKind.Blocked) {
      return bindingSourceValueEvaluationWithPressure(decision.blocker!, decision.pressure);
    }
    const exactOpenSeams = [
      ...decision.openSeams,
      ...(decision.evidence?.openSeams ?? []),
    ];
    const result = decision.evidence == null
      ? bindingSourceValueEvaluationResult(
          null,
          exactOpenSeams.length === 0
            ? [decision.openReason ?? 'Array method result did not close.']
            : exactOpenSeams.map((seam) => seam.summary),
          null,
          [],
          exactOpenSeams,
        )
      : bindingSourceValueEvaluationResult(
          decision.evidence.value,
          exactOpenSeams.map((seam) => seam.summary),
          null,
          [],
          exactOpenSeams,
        );
    const methodPressure = decision.kind === EvaluationArrayMethodDecisionKind.Open && decision.openSeams.length === 0
      ? [openBindingSourceNeedsRuntimeValue(decision.openReason!)]
      : [];
    return bindingSourceValueEvaluationWithPressure(result, [...decision.pressure, ...methodPressure]);
  }

  private evaluateArrowFunctionCallback(
    expression: ArrowFunction,
    argumentValues: readonly EvaluationValueEvidence[],
    context: RuntimeBindingSourceValueEvaluationContext,
    localKey: string,
  ): RuntimeBindingSourceValueEvaluation {
    return this.evaluateContext(context.child(expression.body, this.arrowFunctionScope(expression, argumentValues, context, localKey)));
  }

  private arrowFunctionScope(
    expression: ArrowFunction,
    argumentValues: readonly EvaluationValueEvidence[],
    context: RuntimeBindingSourceValueEvaluationContext,
    localKey: string,
  ): BindingScope {
    const scopeLocalKey = `runtime-binding-source-arrow:${expression.span.start}:${expression.span.end}:${localKey}`;
    const lastIndex = expression.args.length - 1;
    const slots = expression.args.map((param, index) =>
      new BindingContextSlot(
        param.name.name,
        null,
        null,
        null,
        null,
        [],
        expression.rest && index === lastIndex
          ? RuntimeBindingSourceValueEvaluation.value(new EvaluationArrayValue(
              argumentValues.slice(index).map((evidence) => new EvaluationArrayElement(
                evidence.value,
                null,
                evidence.openSeams,
              )),
              null,
            ))
          : bindingSourceValueEvaluationResult(
              argumentValues[index]?.value ?? EvaluationUndefined,
              argumentValues[index]?.openSeams.map((seam) => seam.summary) ?? [],
              null,
              [],
              argumentValues[index]?.openSeams ?? [],
            ),
      )
    );
    return uncommittedScopeFromParent(this.store, {
      localKey: scopeLocalKey,
      parent: context.scope,
      bindingContextSlots: slots,
      ownerKind: BindingScopeOwnerKind.SyntheticView,
    });
  }
}

function toArrayElement(argument: EvaluationValueEvidence): EvaluationArrayElement {
  return new EvaluationArrayElement(argument.value, null, argument.openSeams);
}
