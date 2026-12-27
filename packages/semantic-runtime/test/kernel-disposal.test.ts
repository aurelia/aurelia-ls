import { expect, test } from 'vitest';
import { SourceFileAddress, SourceLanguage } from '../src/kernel/address.js';
import { ComputationCommitState, ComputationLifecycleRegistry } from '../src/kernel/computation-lifecycle.js';
import { defineHotDetailDescriptor, defineProductDetailDescriptor } from '../src/kernel/detail-descriptors.js';
import { noKernelDetailReferences } from '../src/kernel/detail-references.js';
import { emptyGenerationCurrentnessWitness } from '../src/kernel/generation-authority.js';
import { defineHotDetailSlot } from '../src/kernel/hot-details.js';
import { MaterializedProduct } from '../src/kernel/materialization.js';
import { defineProductDetailSlot } from '../src/kernel/product-details.js';
import { ProvenanceRecord } from '../src/kernel/provenance.js';
import {
  KernelPublicationManifest, KernelPublicationPlan, StagedKernelPublicationContext, type KernelPublicationWriterId,
} from '../src/kernel/publication.js';
import { KernelStore, KernelStoreBatch, type KernelStoreDisposalContext } from '../src/kernel/store.js';
import { KernelVocabulary } from '../src/kernel/vocabulary.js';

function file(store: KernelStore, key: string) {
  return new SourceFileAddress(store.handles.address(key), 'app', key + '.html', SourceLanguage.Html);
}

test('a read-only lifetime boundary still retires pending work and notifies sidecars', () => {
  const store = new KernelStore('idle-boundary');
  const lifecycle = new ComputationLifecycleRegistry(store);
  const old = file(store, 'old');
  store.commit(new KernelStoreBatch([old]));
  const marker = store.markLifetime();
  const observation = store.readProjectionRevision();
  const pending = lifecycle.begin({ kind: 'app', reconciliationKey: 'main', summary: 'main' });
  pending.publish(new KernelPublicationPlan(new KernelStoreBatch([file(store, 'pending')])));
  const notices: KernelStoreDisposalContext[] = [];
  store.registerSidecarIndex({
    key: 'watcher', summary: 'lifetime changes', readEntryCount: () => 0, hasProductDetail: () => false,
    dispose: context => notices.push(context),
  });
  const result = store.disposeSince(marker);
  expect(result).toEqual({ records: 0, productDetails: 0, hotDetails: 0, handleCharacters: 0 });
  expect(notices).toEqual([{ kind: 'chronological', marker, exactHandles: null, summary: result }]);
  expect(pending.commit().state).toBe(ComputationCommitState.RejectedSuperseded);
  expect(store.readProjectionRevision().equals(observation)).toBe(true);
  const fresh = file(store, 'fresh');
  store.commit(new KernelStoreBatch([fresh]));
  expect(store.disposeSince(marker).records).toBe(1);
  expect(store.read(fresh.handle)).toBeNull();
  expect(store.read(old.handle)).toBe(old);
});

test('a retained writer may advance to an external lifetime without a new allocation', () => {
  const store = new KernelStore('retained-writer');
  const owner = {};
  const old = file(store, 'old');
  const batch = new KernelPublicationPlan(new KernelStoreBatch([old]));
  const guard = { validate(): void {}, validateCurrent(): void {}, finalAuthority: emptyGenerationCurrentnessWitness };
  const initial = store.replaceOwnedPublication(KernelPublicationManifest.empty, batch, owner, guard);
  const marker = store.markLifetime();
  const revision = store.readRecordRevision(old.handle);
  const next = new StagedKernelPublicationContext(store, initial.manifest, 'app' as KernelPublicationWriterId);
  next.publish(batch);
  const replaced = store.replaceOwnedPublicationCandidate(next.seal('lift'), owner, guard, marker.nextLifetimeOrdinal);
  expect(replaced.manifest.lifetimeOrdinal).toBe(marker.nextLifetimeOrdinal);
  expect(store.readRecordRevision(old.handle)).toBe(revision);
  expect(store.markLifetime()).toEqual(marker);
  expect(store.disposeSince(marker).records).toBe(1);
  expect(store.read(old.handle)).toBeNull();
});

test.each(['add', 'promote'])('a catalog can %s entries at a previously marked lifetime', mode => {
  const store = new KernelStore('catalog');
  const kind = KernelVocabulary.Template.Source.key;
  const why = new ProvenanceRecord(store.handles.provenance('source'));
  const envelope = new MaterializedProduct(store.handles.product('definition'), kind, null, null, why.handle);
  const hot = store.handles.hotDetail('child');
  store.commit(new KernelStoreBatch([why, envelope]));
  const value = defineProductDetailSlot(defineProductDetailDescriptor<object>(kind, 'descriptor', 'Descriptor'), noKernelDetailReferences);
  const child = defineHotDetailSlot(defineHotDetailDescriptor<object>(kind, 'child', 'Child'), noKernelDetailReferences);
  if (mode === 'promote') {
    store.productDetails.add(value, envelope.handle, {});
    store.hotDetails.add(child, envelope.handle, hot, {});
  }
  const marker = store.markLifetime();
  if (mode === 'promote') {
    store.productDetails.promoteLifetimeOrdinal(envelope.handle, marker.nextLifetimeOrdinal);
    store.hotDetails.promoteLifetimeOrdinal(hot, marker.nextLifetimeOrdinal + 2);
  } else {
    store.productDetails.addAtLifetime(value, envelope.handle, {}, marker.nextLifetimeOrdinal);
    store.hotDetails.addAtLifetime(child, envelope.handle, hot, {}, marker.nextLifetimeOrdinal + 2);
  }
  expect(store.markLifetime()).toEqual(marker);
  expect(store.disposeSince(marker)).toMatchObject({ records: 0, productDetails: 1, hotDetails: 1 });
  expect(store.productDetails.readEntry(envelope.handle)).toBeNull();
  expect(store.hotDetails.readEntry(hot)).toBeNull();
  expect(store.read(envelope.handle)).toBe(envelope);
});

test.each(['structural', 'redefined'])('a %s marker keeps its live per-record cutoff', kind => {
  const store = new KernelStore('marker-access');
  const first = file(store, 'first'), second = file(store, 'second');
  store.commit(new KernelStoreBatch([first, second]));
  const issued = store.markLifetime();
  const marker = kind === 'structural' ? { ...issued } : issued;
  const cutoff = marker.nextLifetimeOrdinal;
  let reads = 0;
  Object.defineProperty(marker, 'nextLifetimeOrdinal', {
    // Two catalog reads, then the most recent record, then the earlier one.
    get() { return ++reads === 4 ? 0 : cutoff; },
  });
  expect(store.disposeSince(marker).records).toBe(1);
  expect(store.read(first.handle)).toBeNull();
  expect(store.read(second.handle)).toBe(second);
});
