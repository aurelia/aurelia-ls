import { expect, test } from 'vitest';
import { SourceFileAddress, SourceLanguage, SourceSpanAddress } from '../src/kernel/address.js';
import { ComputationLifecycleRegistry } from '../src/kernel/computation-lifecycle.js';
import { defineHotDetailDescriptor, defineProductDetailDescriptor } from '../src/kernel/detail-descriptors.js';
import {
  kernelHotDetailReference, kernelProductDetailReference, kernelRecordReferences, mergeKernelDetailReferences,
} from '../src/kernel/detail-references.js';
import type { AddressHandle } from '../src/kernel/handles.js';
import { defineHotDetailSlot } from '../src/kernel/hot-details.js';
import { MaterializedProduct } from '../src/kernel/materialization.js';
import { defineProductDetailSlot } from '../src/kernel/product-details.js';
import { ProvenanceRecord } from '../src/kernel/provenance.js';
import { KernelPublicationManifest, KernelPublicationPlan } from '../src/kernel/publication.js';
import { KernelStore, KernelStoreBatch } from '../src/kernel/store.js';
import { KernelVocabulary } from '../src/kernel/vocabulary.js';

function fixture() {
  const store = new KernelStore('answer-retention');
  const h = store.handles;
  const file = (name: string) => new SourceFileAddress(h.address(name), 'test', name + '.html', SourceLanguage.Html);
  const source = file('source'), other = file('other');
  const why = new ProvenanceRecord(h.provenance('origin'));
  const kind = KernelVocabulary.Template.Source.key;
  const product = (name: string) => new MaterializedProduct(h.product(name), kind, null, null, why.handle);
  const owner = product('owner');
  const hot = h.hotDetail('scope');
  type View = { target: AddressHandle };
  const view = defineProductDetailDescriptor<View>(kind, 'view', 'View');
  const scope = defineHotDetailDescriptor<View>(kind, 'scope', 'Scope');
  const edges = ({ target }: View) => mergeKernelDetailReferences(kernelRecordReferences(target));
  const viewSlot = defineProductDetailSlot(view, edges);
  const scopeSlot = defineHotDetailSlot(scope, edges);
  store.commit(new KernelStoreBatch([why]));
  const boot = store.readKernelCountSnapshot();
  return { store, h, source, other, product, owner, hot, view, scope, viewSlot, scopeSlot, boot };
}

test('a direct forward reference survives a failed answer, owner transfer and release in either insertion order', () => {
  const { store, h, source, other, boot } = fixture();
  const span = new SourceSpanAddress(h.address('use'), source.handle, 1, 4);
  const edits = {}, frame = {}, app = {};
  const removed: string[][] = [];
  store.registerSidecarIndex({
    key: 'disposals', summary: 'exact removals', readEntryCount: () => 0, hasProductDetail: () => false,
    dispose(context) {
      if (context.kind === 'exact-handles') removed.push([...context.exactHandles.recordHandles]);
    },
  });
  for (const forward of [true, false]) {
    const publishSpan = () => store.withAnswerLocalOwner(edits, () => store.commit(new KernelStoreBatch([span])));
    if (forward) publishSpan();
    expect(() => store.withAnswerLocalOwner(frame, () => {
      store.commit(new KernelStoreBatch([source, other]));
      throw new Error('answer rejected');
    })).toThrow('answer rejected');
    if (!forward) publishSpan();
    store.transferAnswerLocalOwner(edits, app);
    expect(store.disposeAnswerLocalOwner(frame).records).toBe(1);
    expect(store.read(source.handle)).toBe(source);
    expect(store.read(other.handle)).toBeNull();
    expect(store.disposeAnswerLocalOwner(app).records).toBe(2);
    expect(removed.splice(0)).toEqual([
      [other.handle], forward ? [source.handle, span.handle] : [span.handle, source.handle],
    ]);
    expect(store.readKernelCountSnapshot()).toEqual(boot);
  }
});

test('a prior hot reference roots a mixed cycle; releasing the external edge collects the whole cycle', () => {
  const { store, owner, product, source, other, hot, view, scope, boot } = fixture();
  const frame = {}, outside = {};
  const anchor = product('outside'), child = product('child');
  const lookup = defineProductDetailSlot(view, () => mergeKernelDetailReferences([kernelHotDetailReference(scope, hot)]));
  const back = defineHotDetailSlot(scope, () => mergeKernelDetailReferences([kernelProductDetailReference(view, owner.handle)]));
  let sealed = false;
  const links = defineProductDetailSlot(view, payload => {
    if (sealed) throw new Error('Disposal should use the admitted closure, not rerun this projector.');
    return mergeKernelDetailReferences(kernelRecordReferences(payload.target), [kernelHotDetailReference(scope, hot)]);
  });
  const payload = { target: source.handle };
  store.withAnswerLocalOwner(outside, () => {
    store.commit(new KernelStoreBatch([anchor]));
    store.productDetails.add(lookup, anchor.handle, { target: other.handle });
  });
  store.withAnswerLocalOwner(frame, () => {
    store.commit(new KernelStoreBatch([owner, child, source, other]));
    store.productDetails.add(links, owner.handle, payload);
    store.hotDetails.add(back, child.handle, hot, { target: source.handle });
  });
  sealed = true;
  payload.target = other.handle;
  expect(store.disposeAnswerLocalOwner(frame)).toMatchObject({ records: 1, productDetails: 0, hotDetails: 0 });
  expect(store.read(other.handle)).toBeNull();
  for (const record of [owner, child, source]) expect(store.read(record.handle)).toBe(record);
  expect(store.disposeAnswerLocalOwner(outside)).toMatchObject({ records: 4, productDetails: 2, hotDetails: 1 });
  expect(store.readKernelCountSnapshot()).toEqual(boot);
});

test.each(['product', 'hot'])('a surviving %s detail also retains its implicit owner record', kind => {
  const { store, owner, source, hot, viewSlot, scopeSlot } = fixture();
  const frame = {}, followUp = {};
  store.commit(new KernelStoreBatch([source]));
  const before = store.readKernelCountSnapshot();
  store.withAnswerLocalOwner(frame, () => store.commit(new KernelStoreBatch([owner])));
  store.withAnswerLocalOwner(followUp, () => {
    if (kind === 'product') store.productDetails.add(viewSlot, owner.handle, { target: source.handle });
    else store.hotDetails.add(scopeSlot, owner.handle, hot, { target: source.handle });
  });
  expect(store.disposeAnswerLocalOwner(frame).records).toBe(0);
  expect(store.read(owner.handle)).toBe(owner);
  expect(store.disposeAnswerLocalOwner(followUp).records).toBe(1);
  expect(store.readKernelCountSnapshot()).toEqual(before);
});

test.each(['negative', 'record', 'product', 'hot', 'open'])('only positive inputs of a live %s read pin their surfaces', kind => {
  const { store, owner, source, hot, viewSlot, scopeSlot, boot } = fixture();
  const registry = new ComputationLifecycleRegistry(store);
  const frame = {};
  const reader = registry.begin({ kind: 'answer-consumer', reconciliationKey: kind, summary: kind });
  if (kind === 'negative') {
    expect(reader.read(owner.handle)).toBeNull();
    expect(reader.commit().state).toBe('committed');
  }
  store.withAnswerLocalOwner(frame, () => {
    store.commit(new KernelStoreBatch([source, owner]));
    store.productDetails.add(viewSlot, owner.handle, { target: source.handle });
    store.hotDetails.add(scopeSlot, owner.handle, hot, { target: source.handle });
  });
  if (kind !== 'negative') {
    if (kind === 'record') reader.read(owner.handle);
    if (kind === 'product') reader.readProductDetail(viewSlot, owner.handle);
    if (kind === 'hot') reader.readHotDetail(scopeSlot, hot);
    if (kind === 'open') reader.readAllRecords();
    expect(reader.commit().state).toBe('committed');
  }
  store.disposeAnswerLocalOwner(frame);
  expect(store.read(owner.handle) != null).toBe(kind !== 'negative');
  expect(store.read(source.handle) != null).toBe(['product', 'hot', 'open'].includes(kind));
  expect(store.productDetails.readEntry(owner.handle) != null).toBe(kind === 'product');
  expect(store.hotDetails.readEntry(hot) != null).toBe(kind === 'hot');
  registry.retireCommittedGeneration(reader.computationId, reader.runSequence);
  store.disposeAnswerLocalOwner(frame);
  expect(store.readKernelCountSnapshot()).toEqual(boot);
});

test('a live publication pins its own answer-born record but not an unrelated later reuse of the same handle', () => {
  const { store, source, boot } = fixture();
  const frame = {};
  const plan = new KernelPublicationPlan(new KernelStoreBatch([source]));
  const active = store.withAnswerLocalOwner(frame, () => store.replacePublication(KernelPublicationManifest.empty, plan));
  expect(store.disposeAnswerLocalOwner(frame).records).toBe(0);
  expect(store.read(source.handle)).toBe(source);
  store.replacePublication(active.manifest, new KernelPublicationPlan(new KernelStoreBatch()));
  const next = {};
  store.withAnswerLocalOwner(next, () => store.commit(new KernelStoreBatch([source])));
  expect(store.disposeAnswerLocalOwner(frame).records).toBe(0);
  expect(store.disposeAnswerLocalOwner(next).records).toBe(1);
  expect(store.readKernelCountSnapshot()).toEqual(boot);
});

test('releasing a query does not invoke an unrelated survivor’s handle accessor again', () => {
  const { store, source, other } = fixture();
  const handle = source.handle;
  let releasing = false;
  Object.defineProperty(source, 'handle', {
    get() {
      if (releasing) throw new Error('Already indexed.');
      return handle;
    },
  });
  store.commit(new KernelStoreBatch([source]));
  const frame = {};
  store.withAnswerLocalOwner(frame, () => store.commit(new KernelStoreBatch([other])));
  releasing = true;
  expect(store.disposeAnswerLocalOwner(frame).records).toBe(1);
  expect(store.read(handle)).toBe(source);
});
