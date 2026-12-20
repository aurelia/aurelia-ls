import ts from 'typescript';
import type { StaticInvocationFrame } from '../invocation.js';
import { EvaluationOpenSeamKind } from '../seams.js';
import {
  EvaluationRegularExpressionValue,
  EvaluationUndefined,
  EvaluationUnknownValue,
  EvaluationValueKind,
  type EvaluationValue,
} from '../values.js';
import type { StaticIntrinsicEvaluationHost } from './contracts.js';
import {
  evaluatePositionalIntrinsicArguments,
  stringCoercionText,
} from './shared.js';

export function evaluateRegExpConstructor(
  frame: StaticInvocationFrame<ts.NewExpression>,
  host: StaticIntrinsicEvaluationHost,
): EvaluationValue {
  return evaluateRegExpArguments(frame, host);
}

export function evaluateRegExpCall(
  frame: StaticInvocationFrame<ts.CallExpression>,
  host: StaticIntrinsicEvaluationHost,
): EvaluationValue {
  return evaluateRegExpArguments(frame, host);
}

export function evaluateRegExpArguments(
  frame: StaticInvocationFrame<ts.CallExpression | ts.NewExpression>,
  host: StaticIntrinsicEvaluationHost,
): EvaluationValue {
  const { node, moduleKey } = frame;
  const argumentRead = evaluatePositionalIntrinsicArguments(
    frame.argumentList,
    node,
    moduleKey,
    host,
    'RegExp argument list did not close.',
  );
  if (argumentRead.kind === 'open') {
    return argumentRead.value;
  }
  for (const evidence of argumentRead.evidence) {
    host.replayOpenSeams(evidence.openSeams);
  }
  if (
    (argumentRead.evidence[0]?.openSeams.length ?? 0) > 0
    || (argumentRead.evidence[1]?.openSeams.length ?? 0) > 0
  ) {
    return new EvaluationUnknownValue(
      'RegExp pattern or flags retained open pressure.',
      node,
      true,
    );
  }
  const patternValue = argumentRead.evidence[0]?.value ?? EvaluationUndefined;
  const flagsValue = argumentRead.evidence[1]?.value ?? null;
  return constructRegularExpression(patternValue, flagsValue, ts.isNewExpression(node), node)
    ?? host.unknown(
      'RegExp pattern or flags did not produce a valid static expression.',
      node, moduleKey, EvaluationOpenSeamKind.DynamicCall,
    );
}

/** Both expression languages consume the constructed source and normalized
 * flag order, not the strings initially passed to RegExp. */
export function constructRegularExpression(
  input: EvaluationValue,
  options: EvaluationValue | null,
  construct: boolean,
  node: ts.Node | null,
): EvaluationRegularExpressionValue | null {
  const inherit = options == null || options.kind === EvaluationValueKind.Undefined;
  const original = input.kind === EvaluationValueKind.RegularExpression ? input : null;
  if (!construct && original && inherit) return original;
  const pattern = original?.pattern ?? (input.kind === EvaluationValueKind.Undefined ? '' : stringCoercionText(input));
  const flags = inherit ? original?.flags ?? '' : stringCoercionText(options);
  if (pattern == null || flags == null) return null;
  try {
    const expression = new RegExp(pattern, flags);
    return new EvaluationRegularExpressionValue(expression.source, expression.flags, node);
  } catch {
    return null;
  }
}
