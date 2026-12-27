import { expect, test } from 'vitest';
import { SourceFileAddress, SourceLanguage } from '../src/kernel/address.js';
import { SemanticClaim } from '../src/kernel/claim.js';
import { ComputationLifecycleRegistry } from '../src/kernel/computation-lifecycle.js';
import { EvidenceKind, EvidenceRecord, EvidenceRole } from '../src/kernel/evidence.js';
import { FrameworkIdentity } from '../src/kernel/identity.js';
import { MaterializationRecord, MaterializedProduct } from '../src/kernel/materialization.js';
import { ProvenanceRecord } from '../src/kernel/provenance.js';
import { KernelPublicationManifest, KernelPublicationPlan, KernelStoreBatch } from '../src/kernel/publication.js';
import { KernelStore } from '../src/kernel/store.js';
import { KernelVocabulary } from '../src/kernel/vocabulary.js';

test('publishes a changed evidence value and advances the read projection when its last record is withdrawn', () => {
  const store = new KernelStore('evidence-transition');
  const handle = store.handles.evidence('same-authored-registration');
  const plan = (summary: string) => new KernelPublicationPlan(new KernelStoreBatch([
    new EvidenceRecord(handle, EvidenceKind.SourceObservation, [EvidenceRole.Registration], summary),
  ]));
  const first = store.replacePublication(KernelPublicationManifest.empty, plan('singleton')).manifest;
  const unchanged = store.readProjectionRevision();
  const retained = store.replacePublication(first, plan('singleton')).manifest;
  expect(store.readProjectionRevision().equals(unchanged)).toBe(true);
  const changed = store.replacePublication(retained, plan('transient')).manifest;
  expect(store.readEvidence(handle)?.summary).toBe('transient');
  const beforeWithdrawal = store.readProjectionRevision();
  store.replacePublication(changed, new KernelPublicationPlan(new KernelStoreBatch([])));
  expect(store.readEvidence(handle)).toBeNull();
  expect(store.readProjectionRevision().equals(beforeWithdrawal)).toBe(false);
});

test('answer-local release walks surviving insertions backwards, including a reused handle', () => {
  const store = new KernelStore('release-order');
  const file = (name: string) => new SourceFileAddress(
    store.handles.address(name), 'test', `src/${name}.html`, SourceLanguage.Html,
  );
  const durable = file('durable');
  const a = file('a');
  const b = file('b');
  const c = file('c');
  const owner = {};
  const borrower = {};
  const removals: string[][] = [];
  store.registerSidecarIndex({
    key: 'observed', summary: 'Disposal order', readEntryCount: () => 0, hasProductDetail: () => false,
    dispose(context) {
      if (context.kind === 'exact-handles') removals.push([...context.exactHandles.recordHandles]);
    },
  });
  store.commit(new KernelStoreBatch([durable]));
  const marker = store.markLifetime();
  store.withAnswerLocalOwner(owner, () => store.commitMissing(new KernelStoreBatch([a, durable, b, c])));
  store.withAnswerLocalOwner(borrower, () => store.commitMissing(new KernelStoreBatch([b])));
  expect(store.disposeAnswerLocalOwner(owner)).toMatchObject({
    records: 2, handleCharacters: c.handle.length + a.handle.length,
  });
  expect(store.readAllRecords()).toEqual([durable, b]);
  expect(store.readSourceFileAddressesByFileName('a.html')).toEqual([]);
  store.withAnswerLocalOwner(borrower, () => store.commitMissing(new KernelStoreBatch([a])));
  expect(store.readAllRecords()).toEqual([durable, b, a]);
  expect(store.readSourceFileAddressesByFileName('a.html')).toEqual([a]);
  store.disposeAnswerLocalOwner(borrower);
  expect(removals).toEqual([[c.handle, a.handle], [a.handle, b.handle]]);
  expect(store.disposeSince(marker).records).toBe(0);
  expect(store.readAllRecords()).toEqual([durable]);
});

test('commit validates forward references against the full batch, then removes all reverse links', () => {
  const store = new KernelStore('batch-index');
  const h = store.handles;
  const source = new SourceFileAddress(h.address('source'), 'app', 'card.html', SourceLanguage.Html);
  const kind = KernelVocabulary.Resource.DefinitionHeader.key;
  const identity = new FrameworkIdentity(h.identity('card'), kind, null, source.handle);
  const witness = new EvidenceRecord(h.evidence('w'), EvidenceKind.SourceObservation,
    [EvidenceRole.Registration], 'card', source.handle, identity.handle);
  const why = new ProvenanceRecord(h.provenance('p'), [witness.handle]);
  const product = new MaterializedProduct(h.product('header'), kind, identity.handle, source.handle, why.handle);
  const declares = KernelVocabulary.Resource.Declares.key;
  const claim = new SemanticClaim(h.claim('declaration'), product.handle, declares, identity.handle, why.handle);
  const owner = new MaterializationRecord(h.materialization('owner'), identity.handle, [product.handle], [claim.handle]);
  const marker = store.markLifetime();
  store.commit(new KernelStoreBatch([owner, claim, product, why, witness, identity, source]));
  const links = () => [
    store.readMaterializationsByOwner(identity.handle), store.readProductsByKind(kind),
    store.readClaimsForSubject(product.handle), store.readClaimsForObject(identity.handle),
    store.readClaimsForPredicate(declares), store.readProvenanceForEvidence(witness.handle),
    store.readEvidenceForAddress(source.handle), store.readEvidenceForIdentity(identity.handle),
  ];
  expect(links()).toEqual([
    [owner], [product.handle], [claim.handle], [claim.handle], [claim.handle], [why.handle], [witness.handle], [witness.handle],
  ]);
  expect(store.disposeSince(marker).records).toBe(7);
  expect(links()).toEqual([[], [], [], [], [], [], [], []]);
  expect(store.readIdentities()).toEqual([]);
  expect(store.readAddresses()).toEqual([]);
});

test('a proposed replacement cannot borrow withdrawn endpoints or the old product kind', () => {
  const store = new KernelStore('post-state');
  const h = store.handles;
  const id = new FrameworkIdentity(h.identity('resource'), KernelVocabulary.Resource.Definition.key, null);
  store.commit(new KernelStoreBatch([id]));
  const why = new ProvenanceRecord(h.provenance('p'));
  const product = (kind: MaterializedProduct['productKindKey']) =>
    new MaterializedProduct(h.product('same'), kind, id.handle, null, why.handle);
  const header = product(KernelVocabulary.Resource.DefinitionHeader.key);
  const claim = new SemanticClaim(h.claim('claim'), header.handle, KernelVocabulary.Resource.Declares.key,
    id.handle, why.handle);
  const plan = (...products: MaterializedProduct[]) =>
    new KernelPublicationPlan(new KernelStoreBatch([claim, why, ...products]));
  const first = store.replacePublication(KernelPublicationManifest.empty, plan(header)).manifest;
  const before = store.readProjectionRevision();
  expect(() => store.replacePublication(first, plan())).toThrow(/Unknown subject endpoint/);
  expect(() => store.replacePublication(first, plan(product(KernelVocabulary.Template.Source.key))))
    .toThrow(/Invalid subject product kind/);
  expect(store.readProjectionRevision().equals(before)).toBe(true);
  expect(store.readProduct(header.handle)).toBe(header);
  expect(store.readClaimsForSubject(header.handle)).toEqual([claim.handle]);
});

test.each(['publication', 'computation'])('a %s must preserve both endpoints of another compiler’s live claim', writer => {
  const store = new KernelStore('surviving-claim');
  const registry = new ComputationLifecycleRegistry(store);
  const h = store.handles;
  const why = new ProvenanceRecord(h.provenance('origin'));
  const header = new MaterializedProduct(h.product('header'), KernelVocabulary.Resource.DefinitionHeader.key, null, null, why.handle);
  const definition = new MaterializedProduct(h.product('definition'), KernelVocabulary.Resource.Definition.key, null, null, why.handle);
  let manifest = KernelPublicationManifest.empty;
  const replace = (...endpoints: MaterializedProduct[]) => {
    const plan = new KernelPublicationPlan(new KernelStoreBatch([why, ...endpoints]));
    if (writer === 'publication') {
      manifest = store.replacePublication(manifest, plan).manifest;
    } else {
      const run = registry.begin({ kind: 'catalog', reconciliationKey: 'catalog', summary: 'catalog' });
      run.publish(plan);
      expect(run.commit().state).toBe('committed');
    }
  };
  replace(header, definition);
  const claim = new SemanticClaim(h.claim('projection'), header.handle, KernelVocabulary.Resource.ConvergesToDefinition.key,
    definition.handle, why.handle);
  const app = { kind: 'app', reconciliationKey: 'app', summary: 'app' };
  const compiler = { kind: 'compiler', reconciliationKey: 'compiler', summary: 'compiler' };
  const initial = registry.begin(app);
  initial.withChildPartition(() => initial.withChild(compiler, () =>
    initial.publish(new KernelPublicationPlan(new KernelStoreBatch([claim])))));
  expect(initial.commit().state).toBe('committed');

  // The writer must refuse immediately, not leave an invalid claim for the
  // next compiler commit to discover. Both proposed products are legal alone.
  const source = (previous: MaterializedProduct) =>
    new MaterializedProduct(previous.handle, KernelVocabulary.Template.Source.key, null, null, why.handle);
  const before = store.readProjectionRevision();
  const next = registry.begin(app);
  next.withChildPartition(() => expect(next.tryInstallChild(compiler)).not.toBeNull());
  expect(() => replace(source(header), definition)).toThrow(/Invalid subject product kind/);
  expect(() => replace(header, source(definition))).toThrow(/Invalid object product kind/);
  expect(store.readProjectionRevision().equals(before)).toBe(true);
  expect(store.readProduct(header.handle)).toBe(header);
  expect(store.readProduct(definition.handle)).toBe(definition);
  expect(store.readClaimsForSubject(header.handle)).toEqual([claim.handle]);
  expect(store.readClaimsForObject(definition.handle)).toEqual([claim.handle]);
  expect(next.commit().state).toBe('committed');
  expect(store.readClaim(claim.handle)).toBe(claim);

  expect(registry.begin(app).commit().state).toBe('committed');
  replace(source(header), source(definition));
  expect(store.readClaimsForSubject(header.handle)).toEqual([]);
  expect(store.readClaimsForObject(definition.handle)).toEqual([]);
});

test('a changed product kind need satisfy only the claims that survive the replacement', () => {
  const store = new KernelStore('registration-value');
  const h = store.handles;
  const why = new ProvenanceRecord(h.provenance('origin'));
  const key = new FrameworkIdentity(h.identity('key'), KernelVocabulary.Di.Resolver.key, null);
  const operation = new MaterializedProduct(h.product('operation'), KernelVocabulary.Di.ContainerRegistration.key, null, null, why.handle);
  const value = h.product('value');
  const provider = new SemanticClaim(h.claim('provider'), value, KernelVocabulary.Di.ProvidesKey.key, key.handle, why.handle);
  const use = new SemanticClaim(h.claim('use'), operation.handle, KernelVocabulary.Di.UsesRegistrationValue.key, value, why.handle);
  store.commit(new KernelStoreBatch([why, key, operation]));
  const first = store.replacePublication(KernelPublicationManifest.empty, new KernelPublicationPlan(new KernelStoreBatch([
    new MaterializedProduct(value, KernelVocabulary.Di.Resolver.key, null, null, why.handle), provider,
  ])));
  store.commit(new KernelStoreBatch([use]));
  // A registry can be used as a registration value, but cannot provide the
  // old key directly. That claim belongs to the writer and is being retired.
  const registry = new MaterializedProduct(value, KernelVocabulary.Di.Registry.key, null, null, why.handle);
  store.replacePublication(first.manifest, new KernelPublicationPlan(new KernelStoreBatch([registry])));
  expect(store.readProduct(value)).toBe(registry);
  expect(store.readClaimsForSubject(value)).toEqual([]);
  expect(store.readClaimsForObject(value)).toEqual([use.handle]);
});
