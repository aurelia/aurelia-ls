import ts from 'typescript';
import { expect, test } from 'vitest';

import { joinStaticEvaluationBranches } from '../src/evaluation/branch-state.js';
import { ModuleEnvironmentRecord } from '../src/evaluation/environment.js';
import { StaticEvaluationSessionFork } from '../src/evaluation/evaluation-session.js';
import { StaticEvaluationExecutionTopology } from '../src/evaluation/execution-topology.js';
import { DefaultStaticEvaluationRuntimeHost } from '../src/evaluation/runtime-host.js';
import { EvaluationOpenSeam, EvaluationOpenSeamKind } from '../src/evaluation/seams.js';
import {
  EvaluationBigIntValue,
  EvaluationBoundaryKind,
  EvaluationKeyedCollectionEntryState as State,
  EvaluationKeyedCollectionShape as Shape,
  EvaluationMapEntry,
  EvaluationMapValue,
  EvaluationNumberValue,
  EvaluationObjectValue,
  EvaluationSetElement,
  EvaluationSetValue,
  EvaluationStringValue,
  EvaluationUnknownValue,
  EvaluationValueKind,
  type EvaluationValue,
} from '../src/evaluation/values.js';

function lanes() {
  const source = ts.createSourceFile('keys.ts', 'flag', ts.ScriptTarget.Latest, true);
  const environment = new ModuleEnvironmentRecord(source.fileName, null);
  const leftGraph = new StaticEvaluationSessionFork(DefaultStaticEvaluationRuntimeHost);
  const rightGraph = new StaticEvaluationSessionFork(DefaultStaticEvaluationRuntimeHost);
  const branchSeam = new EvaluationOpenSeam(EvaluationOpenSeamKind.DynamicBranch, 'join', source, source.fileName);
  return {
    leftGraph, rightGraph, branchSeam,
    join(leftValue: EvaluationValue, rightValue: EvaluationValue) {
      return joinStaticEvaluationBranches({
        environment, leftGraph, rightGraph,
        leftEnvironment: leftGraph.forkEnvironment(environment),
        rightEnvironment: rightGraph.forkEnvironment(environment),
        leftValue, rightValue, leftOpenSeams: [], rightOpenSeams: [],
        leftExecutionTopology: StaticEvaluationExecutionTopology.Empty,
        rightExecutionTopology: StaticEvaluationExecutionTopology.Empty,
        branchSeam, path: 'keys', sourceLabel: 'flag',
        sourceBoundaryKind: EvaluationBoundaryKind.HostEnvironment, targetGraph: null,
      })?.value;
    },
  };
}

const key = (name: string) => new EvaluationStringValue(name);
const element = (name: string, state = State.Present) => new EvaluationSetElement(key(name), null, [], state);
const entry = (k: EvaluationValue, value: EvaluationValue, state = State.Present) =>
  new EvaluationMapEntry(k, value, null, null, [], [], state);

test('preserves aligned iterator history, reconciling divergent histories in last-occurrence order', () => {
  const history = () => new EvaluationSetValue(
    [element('a', State.Deleted), element('b'), element('a', State.Deleted), element('a')],
    null, Shape.exact(2),
  );
  expect(lanes().join(history(), history())).toEqual(history());
  const current = new EvaluationSetValue([element('b'), element('a')]);
  expect(lanes().join(history(), current)).toEqual(current);

  const { join, branchSeam } = lanes();
  const reversed = new EvaluationSetValue([element('a'), element('b')]);
  const result = join(history(), reversed);
  if (result?.kind !== EvaluationValueKind.Set) throw Error('Expected Set');
  expect(result.elements).toEqual(current.elements);
  expect(result.shape).toEqual(new Shape(2, true, false, [], [], [branchSeam]));
});

test('one live Map value survives a tombstone without making presence certain', () => {
  const live = new EvaluationMapValue([entry(key('a'), key('retained'))]);
  const removed = new EvaluationMapValue([entry(key('a'), key('old'), State.Deleted)], null, Shape.exact(0));
  for (const [left, right] of [[live, removed], [removed, live]] as const) {
    const { join, branchSeam } = lanes();
    const result = join(left, right);
    if (result?.kind !== EvaluationValueKind.Map) throw Error('Expected Map');
    expect(result.entries).toHaveLength(1);
    expect(result.entries[0]!.state).toBe(State.Conditional);
    expect(result.entries[0]!.value).toEqual(key('retained'));
    expect(result.entries[0]!.presenceOpenSeams).toEqual([branchSeam]);
    expect(result.shape).toEqual(new Shape(null, false, false, [branchSeam], [branchSeam], [branchSeam]));
  }
});

test('conditional candidates affect membership and order even when both counts agree', () => {
  const { join, branchSeam } = lanes();
  const open = (name: string) =>
    new EvaluationSetValue([element(name, State.Conditional)], null, new Shape(1, false, false, [], [], []));
  const result = join(open('left'), open('right'));
  if (result?.kind !== EvaluationValueKind.Set) throw Error('Expected Set');
  expect(result.shape).toEqual(new Shape(1, false, false, [], [branchSeam], [branchSeam]));
  expect(result.elements.map(row => row.value)).toEqual([key('left'), key('right')]);
});

test('matches Set members across graphs by lineage, not by shape, label, or source representation', () => {
  const { join, leftGraph, rightGraph } = lanes();
  const shared = new EvaluationObjectValue(new Map(), false);
  const open = new EvaluationUnknownValue('open');
  const members = (first: EvaluationValue, big: string) => new EvaluationSetValue([
    first, new EvaluationObjectValue(new Map(), false), open, new EvaluationUnknownValue('open'),
    new EvaluationBigIntValue(big), new EvaluationBigIntValue('1_0n'), key('1_0n'), new EvaluationNumberValue(NaN),
  ].map(k => new EvaluationSetElement(k, null)));
  const result = join(members(leftGraph.forkValue(shared), '1n'), members(rightGraph.forkValue(shared), '0x1n'));
  if (result?.kind !== EvaluationValueKind.Set) throw Error('Expected Set');
  expect(result.elements[0]!.value).toBe(shared);
  expect(result.elements.map(row => row.state)).toEqual([
    State.Present, State.Conditional, State.Present, State.Conditional,
    State.Present, State.Present, State.Present, State.Present, State.Conditional, State.Conditional,
  ]);
});

test('Map keys use SameValueZero; a change in the sign of a value still carries branch pressure', () => {
  const { join, branchSeam } = lanes();
  const side = (n: number) => new EvaluationMapValue([
    entry(new EvaluationNumberValue(n), new EvaluationNumberValue(n)),
  ]);
  const result = join(side(+0), side(-0));
  if (result?.kind !== EvaluationValueKind.Map) throw Error('Expected Map');
  expect(result.shape).toEqual(Shape.exact(1));
  expect(result.entries[0]!.keyOpenSeams).toEqual([]);
  expect(result.entries[0]!.valueOpenSeams).toEqual([branchSeam]);
});

test('rejoins a cyclic Map into its source and refuses mismatched weak capabilities', () => {
  const { join, leftGraph, rightGraph } = lanes();
  const original = new EvaluationMapValue([]);
  original.replaceEntries([entry(original, original)], Shape.exact(1));
  const result = join(leftGraph.forkValue(original), rightGraph.forkValue(original));
  expect(result).toBe(original);
  expect(original.entries[0]!.key).toBe(original);
  expect(original.entries[0]!.value).toBe(original);
  expect(lanes().join(original, new EvaluationMapValue([], null, Shape.exact(0), true))).toBeUndefined();
  expect(lanes().join(new EvaluationSetValue([]), new EvaluationSetValue([], null, Shape.exact(0), true)))
    .toBeUndefined();
});

test('key matching grows with the rows, even when sibling order is reversed', () => {
  function reads(size: number): number {
    let count = 0;
    const elements = Array.from({ length: size }, (_, i) => {
      const value = new EvaluationNumberValue(i);
      // Count input denotation reads, not elapsed time or native Map internals.
      Object.defineProperty(value, 'value', { get() { count++; return i; } });
      return new EvaluationSetElement(value, null);
    });
    const reverse = elements.map((_, i) => new EvaluationSetElement(new EvaluationNumberValue(i), null)).reverse();
    const result = lanes().join(new EvaluationSetValue(elements), new EvaluationSetValue(reverse));
    if (result?.kind !== EvaluationValueKind.Set) throw Error('Expected Set');
    expect(result.elements).toHaveLength(size);
    expect(result.shape.hasExactMembership).toBe(true);
    expect(result.shape.hasExactOrder).toBe(false);
    return count;
  }

  const small = reads(32);
  expect(small).toBeGreaterThan(0);
  expect(reads(64)).toBeLessThanOrEqual(3 * small);
});
