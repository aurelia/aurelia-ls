import { expect, test, vi } from 'vitest';
import { SourceFileAddress, SourceLanguage, SourceSpanAddress } from '../src/kernel/address.js';
import {
  ComputationCommitState, ComputationLifecycleRegistry, type ComputationRun,
} from '../src/kernel/computation-lifecycle.js';
import { MaterializedProduct } from '../src/kernel/materialization.js';
import { ProvenanceRecord } from '../src/kernel/provenance.js';
import { KernelVocabulary } from '../src/kernel/vocabulary.js';
import { KernelPublicationPlan } from '../src/kernel/publication.js';
import { KernelStore, KernelStoreBatch, type KernelStoreExactDisposalHandles } from '../src/kernel/store.js';

function setup() {
  const store = new KernelStore('app-replacement');
  const registry = new ComputationLifecycleRegistry(store);
  const marker = store.markLifetime();
  const begin = (name = 'app') => registry.begin({
    kind: 'aurelia-app-analysis', reconciliationKey: name, summary: name,
  });
  const commit = (run: ComputationRun) => {
    expect(run.commit().state).toBe(ComputationCommitState.Committed);
    return registry.admitCommittedGeneration(run.computationId, run.runSequence, 'app');
  };
  const notices: KernelStoreExactDisposalHandles[] = [];
  const file = new SourceFileAddress(store.handles.address('origin'), 'app', 'orders.html', SourceLanguage.Html);
  const span = new SourceSpanAddress(store.handles.address('title'), file.handle, 4, 9);
  store.registerSidecarIndex({
    key: 'definition-target', summary: 'A mirrored answer-local source span.',
    readEntryCount: () => store.read(span.handle) == null ? 0 : 1,
    hasProductDetail: () => false,
    dispose: context => {
      if (context.kind === 'exact-handles' && context.exactHandles.recordHandles.includes(span.handle)) {
        notices.push(context.exactHandles);
      }
    },
  });
  const publish = (run: ComputationRun) => run.publish(new KernelPublicationPlan(new KernelStoreBatch([file])));
  const initial = begin();
  publish(initial);
  const first = commit(initial);
  const firstOwner = first.claimAnswerLifetime();
  store.withAnswerLocalOwner(firstOwner, () => store.commit(new KernelStoreBatch([span])));
  const expectLive = () => {
    expect(store.read(file.handle)).toBe(file);
    expect(store.read(span.handle)).toBe(span);
    expect(notices).toEqual([]);
  };
  return { store, registry, marker, begin, commit, file, span, publish, first, firstOwner, notices, expectLive };
}

test.each(['exact', 'enumerated', 'structural'])('an answer survives release while its successor has a %s dependency', mode => {
  const { store, registry, marker, begin, commit, file, span, publish, first, firstOwner, notices, expectLive } = setup();
  const initialStamp = store.readRecordRevision(span.handle);
  const next = begin();
  if (mode === 'structural') {
    // A proposed output can point at the answer even without a value read.
    const origin = new ProvenanceRecord(store.handles.provenance('compiler'));
    const product = new MaterializedProduct(
      store.handles.product('template'), KernelVocabulary.Template.Source.key, null, span.handle, origin.handle,
    );
    next.publish(new KernelPublicationPlan(new KernelStoreBatch([file, origin, product])));
  } else {
    publish(next);
    if (mode === 'exact') expect(next.read(span.handle)).toBe(span);
    else expect(next.readAllRecords()).toContain(span);
  }
  const second = commit(next);
  const secondOwner = second.claimAnswerLifetime();
  expect(secondOwner).not.toBe(firstOwner);
  expect(first.isCurrent()).toBe(false);
  expect(() => first.claimAnswerLifetime()).toThrow();
  expect(second.isCurrent()).toBe(true);
  expect(second.claimAnswerLifetime()).toBe(secondOwner);
  expect(store.disposeAnswerLocalOwner(firstOwner).records).toBe(0);
  expect(store.disposeUnownedSince(marker).records).toBe(0);
  expect(store.readRecordRevision(span.handle)).toBe(initialStamp);
  expectLive();

  // An unrelated computation still needs the old span and hence its file.
  const peer = begin('peer');
  expect(peer.read(span.handle)).toBe(span);
  const external = commit(peer);
  expect(() => begin().commit()).toThrow(/cannot withdraw/);
  expect(second.isCurrent()).toBe(true);
  expect(external.isCurrent()).toBe(true);
  expectLive();
  expect(registry.retireCommittedGeneration(external.computationId, external.runSequence)).toBe(true);
  expectLive();

  // Replacing the sole remaining reader must not count that reader's old
  // inputs as a permanent root. This generation created no answers itself.
  const third = commit(begin());
  expect(second.isCurrent()).toBe(false);
  expect(third.isCurrent()).toBe(true);
  expect(store.read(span.handle)).toBeNull();
  expect(store.read(file.handle)).toBeNull();
  expect(notices).toEqual([]);
  expect(store.disposeAnswerLocalOwner(secondOwner)).toEqual({
    records: 1, productDetails: 0, hotDetails: 0, handleCharacters: span.handle.length,
  });
  expect(store.disposeAnswerLocalOwner(secondOwner).records).toBe(0);
  expect(notices).toEqual([{ recordHandles: [span.handle], productDetailHandles: [], hotDetailHandles: [] }]);
});

test('a late transfer to a different answer defeats the prepared retirement without losing the incumbent', () => {
  const { store, begin, commit, file, span, first, firstOwner, expectLive, notices } = setup();
  const loan = {};
  const replace = store.replaceOwnedPublicationCandidate.bind(store);
  const intercept = vi.spyOn(store, 'replaceOwnedPublicationCandidate').mockImplementationOnce((next, owner, checks, ...rest) =>
    replace(next, owner, {
      ...checks, validateCurrent() {
        checks.validateCurrent();
        store.transferAnswerLocalOwner(firstOwner, loan);
      },
    }, ...rest));
  try {
    expect(() => begin().commit()).toThrow(/borrowed during publication/);
  } finally { intercept.mockRestore(); }
  expect(first.isCurrent()).toBe(true);
  expectLive();
  expect(store.disposeAnswerLocalOwner(firstOwner).records).toBe(0);
  expect(() => begin().commit()).toThrow(/cannot withdraw/);
  expectLive();
  store.transferAnswerLocalOwner(loan, firstOwner);
  const successor = commit(begin());
  expect(successor.isCurrent()).toBe(true);
  expect(first.isCurrent()).toBe(false);
  expect(store.read(file.handle)).toBeNull();
  expect(store.read(span.handle)).toBeNull();
  expect(store.disposeAnswerLocalOwner(firstOwner).records).toBe(1);
  expect(notices).toHaveLength(1);
});

test('only an enrolled successor can take responsibility for an orphaned answer notice', () => {
  const { store, begin, commit, file, span, firstOwner, publish, expectLive, notices } = setup();
  const next = begin();
  publish(next);
  expect(next.read(span.handle)).toBe(span);
  const second = commit(next);
  expect(store.disposeAnswerLocalOwner(firstOwner).records).toBe(0);
  expect(() => begin().commit()).toThrow(/cannot withdraw/);
  expectLive();

  const owner = second.claimAnswerLifetime();
  commit(begin());
  expect(store.read(file.handle)).toBeNull();
  expect(store.read(span.handle)).toBeNull();
  expect(store.disposeAnswerLocalOwner(owner).records).toBe(1);
  expect(notices).toHaveLength(1);
});

test('a deferred sidecar notice cannot withdraw a freshly published span with the same handle', () => {
  const { store, begin, commit, file, span, firstOwner, notices } = setup();
  const other = new SourceFileAddress(store.handles.address('second'), 'app', 'pricing.html', SourceLanguage.Html);
  const next = begin();
  next.publish(new KernelPublicationPlan(new KernelStoreBatch([other])));
  const owner = commit(next).claimAnswerLifetime();
  expect(store.read(file.handle)).toBeNull();
  expect(store.read(span.handle)).toBeNull();
  const fresh = new SourceSpanAddress(span.handle, other.handle, 1, 5);
  store.withAnswerLocalOwner(owner, () => store.commit(new KernelStoreBatch([fresh])));
  expect(store.disposeAnswerLocalOwner(firstOwner).records).toBe(0);
  expect(store.read(span.handle)).toBe(fresh);
  expect(notices).toEqual([]);
  expect(store.disposeAnswerLocalOwner(owner).records).toBe(1);
  expect(store.read(span.handle)).toBeNull();
  expect(notices).toHaveLength(1);
});
