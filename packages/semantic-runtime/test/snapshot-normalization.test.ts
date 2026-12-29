import ts from 'typescript';
import { expect, test, vi } from 'vitest';

import { StaticDataSnapshotDomain, StaticDataSnapshotPool, dataSnapshotDomainFor } from '../src/evaluation/data-snapshot.js';
import { evaluationValueGraphOwner } from '../src/evaluation/evaluation-graph.js';
import { StaticEvaluationSessionFork } from '../src/evaluation/evaluation-session.js';
import { StaticEvaluator, type StaticEvaluationRuntimeHost } from '../src/evaluation/evaluator.js';
import { StaticInvocationNotApplicable, staticInvocationValue } from '../src/evaluation/invocation.js';
import {
  EvaluationArrayElement, EvaluationArrayValue, EvaluationBoundaryKind, EvaluationBoundaryValue,
  EvaluationObjectProperty, EvaluationObjectPropertyState, EvaluationObjectValue,
  EvaluationUndefined, EvaluationValueKind, type EvaluationValue,
} from '../src/evaluation/values.js';
import { KernelStore } from '../src/kernel/store.js';
import { ResourceRecognitionContext } from '../src/resources/resource-recognition-context.js';

function property(name: string, value: EvaluationValue) {
  return new EvaluationObjectProperty(name, value, null, EvaluationObjectPropertyState.Closed);
}

function object(child?: EvaluationValue) {
  return new EvaluationObjectValue(new Map(child ? [['child', property('child', child)]] : []), false, null);
}

test('only an independent domain can reuse metadata proof during one adoption', () => {
  const hidden = new WeakMap<EvaluationValue, EvaluationValue>();
  const host: StaticEvaluationRuntimeHost = {
    canShareSnapshotValue: value => !hidden.has(value),
    transferValueMetadata(source, target, transfer) {
      const metadata = hidden.get(source);
      if (metadata) hidden.set(target, transfer.forkValue(metadata));
    },
  };
  const graph = new StaticEvaluationSessionFork(host, 'complete', new StaticDataSnapshotPool());
  const views = Array.from({ length: 12 }, () => graph.forkValue(object(object())));
  const root = views[0]!;
  const child = root.properties.get('child')!.value;
  const domain = dataSnapshotDomainFor(root)!;
  expect(views.every(view => dataSnapshotDomainFor(view) === domain)).toBe(true);
  const wrapped = graph.retainProduced(new EvaluationArrayValue(views.map(view => new EvaluationArrayElement(view, null))));
  const canShare = vi.spyOn(domain, 'isPristine');
  const metadata = object();
  try {
    expect(graph.adoptExternal(wrapped)).toBe(wrapped);
    expect(canShare).toHaveBeenCalledTimes(1);
    hidden.set(child, metadata);
    canShare.mockClear();
    expect(graph.adoptExternal(wrapped)).toBe(wrapped);
    expect(canShare.mock.results[0]?.value).toBe(false);
    canShare.mockClear();
    const copy = new StaticEvaluationSessionFork(host).forkValue(root);
    expect(canShare).toHaveBeenCalled();
    const copied = hidden.get(copy.properties.get('child')!.value);
    expect(copied).toBeDefined();
    expect(copied).not.toBe(metadata);
  } finally { canShare.mockRestore(); }
});

test('a later write through a nested object or array makes the next adoption repair all aliases', () => {
  const host = {};
  const graph = new StaticEvaluationSessionFork(host, 'complete', new StaticDataSnapshotPool());
  const raw = object();
  const root = graph.forkValue(object(new EvaluationArrayValue([new EvaluationArrayElement(raw, null)])));
  const array = root.properties.get('child')!.value;
  if (array.kind !== EvaluationValueKind.Array) throw new Error('Expected array');
  const leaf = array.elements[0]!.value;
  if (leaf.kind !== EvaluationValueKind.Object) throw new Error('Expected child');
  const domain = dataSnapshotDomainFor(root)!;
  expect(domain.independentViewCount).not.toBeNull();
  expect(graph.adoptExternal(root)).toBe(root);
  const foreign = new StaticEvaluationSessionFork(host).retainProduced(object());
  leaf.properties.set('late', property('late', foreign));
  expect(domain.independentViewCount).toBeNull();
  array.elements.push(new EvaluationArrayElement(foreign, null));
  expect(graph.adoptExternal(root)).toBe(root);
  const repaired = leaf.properties.get('late')!.value;
  expect(evaluationValueGraphOwner(repaired)).toBe(graph);
  expect(repaired).not.toBe(foreign);
  expect(array.elements[1]!.value).toBe(repaired);
  foreign.properties.set('changed', property('changed', EvaluationUndefined));
  expect(repaired.kind === EvaluationValueKind.Object && !repaired.properties.has('changed')).toBe(true);
  expect(raw.properties.has('late')).toBe(false);
});

test('a later array-only write revokes the first adoption even if the outer object is untouched', () => {
  const graph = new StaticEvaluationSessionFork({}, 'complete', new StaticDataSnapshotPool());
  const root = graph.forkValue(object(new EvaluationArrayValue([])));
  expect(graph.adoptExternal(root)).toBe(root);
  const array = root.properties.get('child')!.value;
  if (array.kind !== EvaluationValueKind.Array) throw new Error('Expected array');
  const foreign = object();
  array.elements.push(new EvaluationArrayElement(foreign, null));
  graph.adoptExternal(root);
  expect(array.elements[0]!.value).not.toBe(foreign);
  expect(evaluationValueGraphOwner(array.elements[0]!.value)).toBe(graph);
});

test('metadata transfer between two visits to an unchanged domain requires another check', () => {
  const tagged = new WeakSet<EvaluationValue>();
  const interrupt = object();
  const host: StaticEvaluationRuntimeHost = {
    canShareSnapshotValue: value => value !== interrupt && !tagged.has(value),
    transferValueMetadata(source) {
      if (source === interrupt) tagged.add(right);
    },
  };
  const graph = new StaticEvaluationSessionFork(host, 'complete', new StaticDataSnapshotPool());
  const left = graph.forkValue(object());
  const right = graph.forkValue(object());
  const wrapper = graph.retainProduced(object());
  wrapper.properties.set('left', property('left', left));
  wrapper.properties.set('interrupt', property('interrupt', interrupt));
  wrapper.properties.set('right', property('right', right));
  const domain = dataSnapshotDomainFor(left)!;
  expect(domain).toBe(dataSnapshotDomainFor(right));
  const proof = vi.spyOn(domain, 'isPristine');
  try {
    graph.adoptExternal(wrapper);
    expect(tagged.has(right)).toBe(true);
    expect(proof.mock.results.map(row => row.value)).toEqual([true, false]);
  } finally { proof.mockRestore(); }
});

test('a dependency disqualifies a shared proof, including for a cycle', () => {
  const host = {};
  const first = new StaticDataSnapshotDomain(host);
  const next = new StaticDataSnapshotDomain(host);
  first.dependsOn(next);
  next.dependsOn(first);
  expect(first.independentViewCount).toBeNull();
  expect(first.isPristine(host)).toBe(true);
  next.changed();
  expect(first.isPristine(host)).toBe(false);
});

test('even a missing resource field can repair a host-retained temporary outside the lexical environment', () => {
  const file = ts.createSourceFile('panel.ts', 'function probe() { return { child: host({}), later: host() }; }',
    ts.ScriptTarget.Latest, true);
  const node = new EvaluationBoundaryValue(EvaluationBoundaryKind.HostEnvironment, 'test:host', file);
  const foreign = object();
  const kept: EvaluationObjectValue[] = [];
  const host: StaticEvaluationRuntimeHost = {
    resolveIdentifier: identifier => identifier.text === 'host' ? node : null,
    evaluateInvocation(frame) {
      if (frame.callee.value !== node) return StaticInvocationNotApplicable;
      const receiver = frame.argumentList.exactEvidence()?.[0]?.value;
      if (receiver?.kind === EvaluationValueKind.Object) {
        kept.push(receiver);
        return staticInvocationValue(receiver);
      }
      kept[0]!.properties.set('alias', property('alias', foreign));
      return staticInvocationValue(EvaluationUndefined);
    },
  };
  const original = new StaticEvaluator(undefined, host).evaluateSourceFile(file);
  const graph = new StaticEvaluationSessionFork(original.runtimeHost);
  const session = graph.forkModuleEvaluation(original);
  const statement = file.statements.find(ts.isFunctionDeclaration)!.body!.statements.find(ts.isReturnStatement)!;
  const reader = new ResourceRecognitionContext(
    file, session.moduleKey, new KernelStore('resource-probe').handles.address('source'), 'app', session, null, null, [], [],
  ).expressionReader;
  expect(reader.readObjectProperty(statement.expression!, 'capture').value).toBeNull();
  const linked = kept[0]!.properties.get('alias')!.value;
  expect(evaluationValueGraphOwner(linked)).toBe(graph);
  expect(linked).not.toBe(foreign);
  foreign.properties.set('later', property('later', EvaluationUndefined));
  expect(linked.kind === EvaluationValueKind.Object && !linked.properties.has('later')).toBe(true);
});
