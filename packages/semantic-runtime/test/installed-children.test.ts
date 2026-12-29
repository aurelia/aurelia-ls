import { expect, test, vi } from "vitest";
import { SourceFileAddress, SourceLanguage, SourceSpanAddress } from "../src/kernel/address.js";
import {
  ComputationCommitState, ComputationLifecycleRegistry, ComputationRecordRead, computationChildResultReadKey,
  computationRecordReadKey,
  type ComputationLocus, type ComputationRead, type ComputationRun,
} from "../src/kernel/computation-lifecycle.js";
import { defineHotDetailDescriptor, defineProductDetailDescriptor } from "../src/kernel/detail-descriptors.js";
import { kernelRecordReferences, mergeKernelDetailReferences } from "../src/kernel/detail-references.js";
import type { AddressHandle } from "../src/kernel/handles.js";
import { defineHotDetailSlot, readHotDetailEntry } from "../src/kernel/hot-details.js";
import { MaterializationRecord, MaterializedProduct } from "../src/kernel/materialization.js";
import { defineProductDetailSlot, readProductDetailEnvelope } from "../src/kernel/product-details.js";
import { ProvenanceRecord } from "../src/kernel/provenance.js";
import {
  KernelPublicationDecisionKind, KernelPublicationPlan, publishHotDetail, publishProductDetail,
} from "../src/kernel/publication.js";
import { KernelStore, KernelStoreBatch, type KernelStoreRecord } from "../src/kernel/store.js";
import { KernelVocabulary } from "../src/kernel/vocabulary.js";

const child = (name: string): ComputationLocus => ({ kind: "template-family", reconciliationKey: name, summary: name });
const app = { kind: "aurelia-app-analysis", reconciliationKey: "app", summary: "app" };
const pre = child("pre"), compiler = child("compiler"), runtime = child("runtime");
const file = (handle: AddressHandle, name: string) => new SourceFileAddress(handle, "test", name, SourceLanguage.Html);
function put(run: ComputationRun, ...records: KernelStoreRecord[]) {
  run.publish(new KernelPublicationPlan(new KernelStoreBatch(records, "writer")));
}
function commit(run: ComputationRun) {
  const result = run.commit();
  expect(result.state).toBe(ComputationCommitState.Committed);
  return result.transition;
}

function world() {
  const store = new KernelStore("install");
  const registry = new ComputationLifecycleRegistry(store);
  const begin = () => registry.begin(app);
  const h = store.handles;
  const source = h.address("source"), use = h.address("use"), optional = h.address("optional");
  const seed = (name: string) => {
    const run = begin();
    run.withChildPartition(() => run.withChild(compiler, () => put(run, file(source, name))));
    commit(run);
    return registry.readState(run.computationId)!;
  };
  return { store, registry, h, source, use, optional, seed, begin };
}

test.each(["old revision", "revoked validator"] as const)("an installed writer cannot authorize a supplied read: %s", mode => {
  const { store, registry, source, use, seed, begin } = world();
  function snapshot() {
    return new ComputationRecordRead(store, source, store.readRecordRevision(source), store.readRecordLifetimeOrdinal(source));
  }
  seed("old.html");
  const earlier = snapshot();
  const prior = seed("current.html");
  const current = snapshot();
  expect(earlier.lifetimeOrdinal).toBe(current.lifetimeOrdinal);
  expect(earlier.validate()).toMatchObject({ isCurrent: false, changedFacets: ["record"] });
  expect(current.validate().isCurrent).toBe(true);
  const veto = vi.fn(() => ({ isCurrent: false, currentRevision: current.observedRevision, changedFacets: ["revoked"] }));
  const supplied = mode === "old revision" ? earlier : Object.assign(current, { validate: veto });
  const row = store.read(source);
  const attempt = (reject: boolean) => {
    const run = begin();
    run.withChildPartition(() => {
      expect(run.tryInstallChild(compiler)).not.toBeNull();
      run.withChild(runtime, () => {
        if (reject) run.observe(supplied);
        else expect(run.read(source)).toBe(row);
        put(run, file(use, reject ? "wrong.html" : "correct.html"));
      });
    });
    return run;
  };
  const failed = attempt(true).commit();
  expect(failed.state).toBe(ComputationCommitState.RejectedInputsChanged);
  expect(failed.transition.invalidReads).toContainEqual(expect.objectContaining({
    readKey: supplied.readKey, domain: "kernel-record", observedRevision: supplied.observedRevision,
    changedFacets: [mode === "old revision" ? "record" : "revoked"],
  }));
  if (mode === "revoked validator") expect(veto).toHaveBeenCalled();
  expect(store.read(use)).toBeNull();
  expect(store.read(source)).toBe(row);
  expect(registry.readState(prior.computationId)).toBe(prior);
  expect(prior.currentnessWitness.isCurrent()).toBe(true);
  commit(attempt(false));
  expect(prior.currentnessWitness.isCurrent()).toBe(false);
  expect(store.read(use)).toMatchObject({ path: "correct.html" });
});

test.each(["prior output", "foreign key"] as const)("a carried negative still excludes a new writer: %s", kind => {
  const { store, registry, source, use, optional, begin } = world();
  if (kind === "prior output") {
    const earlier = begin();
    earlier.withChildPartition(() => earlier.withChild(compiler, () => put(earlier, file(optional, "removed.html"))));
    commit(earlier);
  }
  function prepare() {
    const run = begin();
    run.withChildPartition(() => run.withChild(compiler, () => {
      const match = run.read(optional);
      put(run, file(source, match ? "present.html" : "empty.html"));
    }));
    commit(run);
    return registry.readState(run.computationId)!;
  }
  const prior = prepare();
  const producer = prior.children.find(c => c.locus.reconciliationKey === compiler.reconciliationKey)!;
  const key = computationRecordReadKey(optional);
  if (kind === "prior output") {
    expect(producer.candidateReads).toMatchObject([{ readKey: key, state: "absent", producerChildId: null }]);
  } else {
    expect(producer.reads).toMatchObject([{ readKey: key, observedRevision: "absent" }]);
  }
  const attempt = begin();
  attempt.withChildPartition(() => {
    expect(attempt.tryInstallChild(compiler)).not.toBeNull();
    attempt.withChild(runtime, () => put(attempt, file(use, "would-be-success.html")));
  });
  const foreign = registry.begin({ ...app, reconciliationKey: "another" });
  put(foreign, file(optional, "added.html"));
  commit(foreign);
  const rejected = attempt.commit();
  expect(rejected.state).toBe(ComputationCommitState.RejectedInputsChanged);
  expect(rejected.transition.invalidReads).toContainEqual(expect.objectContaining({ readKey: key, changedFacets: ["existence"] }));
  expect(registry.readState(prior.computationId)).toBe(prior);
  expect(store.read(source)).toMatchObject({ path: "empty.html" });
  expect(store.read(use)).toBeNull();
  const ineligible = begin();
  ineligible.withChildPartition(() => expect(ineligible.tryInstallChild(compiler)).toBeNull());
  ineligible.abort();
  prepare();
  expect(store.read(source)).toMatchObject({ path: "present.html" });
  expect(registry.producerFor(key)).toBe(foreign.computationId);
  expect(registry.childReadersFor(key)).toEqual([producer.childId]);
});

test("installation refuses cycles and unrevisioned reads without staging anything", () => {
  const { store, source, use, optional, registry, begin } = world();
  const first = begin();
  first.withChildPartition(() => {
    first.withChild(pre, () => put(first, file(source, "base.html")));
    first.withChild(compiler, () => {
      first.read(source);
      put(first, file(use, "dependent.html"));
    });
    first.withChild(pre, () => first.observeChildResult(compiler));
    first.withChild(runtime, () => {
      first.readAllRecords();
      put(first, file(optional, "aggregate.html"));
    });
  });
  commit(first);
  const before = registry.readState(first.computationId)!;
  expect(before.children.filter(c => c.scc.kind === "cyclic")).toHaveLength(2);
  expect(before.children.some(c => !c.hasOnlyRevisionedReads)).toBe(true);
  const replacement = begin();
  replacement.withChildPartition(() => {
    for (const locus of [pre, compiler, runtime]) expect(replacement.tryInstallChild(locus)).toBeNull();
    replacement.withChild(pre, () => put(replacement, file(source, "ordinary.html")));
  });
  commit(replacement);
  expect(store.read(source)).toMatchObject({ path: "ordinary.html" });
  expect(store.read(use)).toBeNull();
  expect(store.read(optional)).toBeNull();
});

function catalogue() {
  const x = world();
  const { h, source, store, begin } = x;
  const definition = h.product("invoice");
  const provenance = h.provenance("origin");
  const materialization = h.materialization("declaration");
  const hot = h.hotDetail("resolved");
  const detail = { target: source };
  const lookup = { target: source };
  const kind = KernelVocabulary.Template.Source.key;
  const project = (value: typeof detail) => mergeKernelDetailReferences(kernelRecordReferences(value.target));
  const productSlot = defineProductDetailSlot(
    defineProductDetailDescriptor<typeof detail>(kind, "invoice", "Invoice"), project,
  );
  const hotSlot = defineHotDetailSlot(defineHotDetailDescriptor<typeof lookup>(kind, "resolved", "Resolved"), project);
  const model = file(source, "invoice.html");
  const spans = [3, 1, 2].map(n => new SourceSpanAddress(h.address("field:" + n), source, n, n + 1));
  const envelope = new MaterializedProduct(definition, kind, null, source, provenance);
  const plan = new KernelPublicationPlan(new KernelStoreBatch([
    new ProvenanceRecord(provenance), envelope,
    new MaterializationRecord(materialization, source, [definition]), ...spans,
  ], "compiled"), [publishProductDetail(productSlot, definition, detail)], [publishHotDetail(hotSlot, definition, hot, lookup)]);
  const initial = begin();
  initial.withChildPartition(() => {
    initial.withChild(pre, () => put(initial, model));
    initial.withChild(compiler, () => {
      initial.observeChildResult(pre);
      initial.read(source);
      initial.publish(plan);
    });
  });
  commit(initial);
  const state = () => x.registry.readState(initial.computationId)!;
  const prior = state();
  const bindings = () => {
    expect(store.read(definition)).toBe(envelope);
    expect(readProductDetailEnvelope(detail)).toBe(envelope);
    const binding = readHotDetailEntry(lookup);
    expect(binding?.owner).toBe(envelope);
    expect(binding?.slot).toBe(hotSlot);
    expect(binding?.handle).toBe(hot);
    expect(store.readProductDetail(productSlot, definition)).toBe(detail);
    expect(store.readHotDetail(hotSlot, hot)).toBe(lookup);
  };
  return {
    ...x, definition, detail, hot, lookup, productSlot, hotSlot, envelope, materialization, prior, state, bindings,
    load(run: ComputationRun, install = true) {
      for (const locus of [pre, compiler]) {
        const carried = install ? run.tryInstallChild(locus) : run.tryCarryChild(locus);
        expect(carried, locus.summary).not.toBeNull();
      }
    },
    consume(run: ComputationRun) {
      run.observeChildResult(compiler);
      expect(run.read(definition)).toBe(envelope);
      expect(run.readProductDetail(productSlot, definition)).toBe(detail);
      expect(run.readHotDetail(hotSlot, hot)).toBe(lookup);
      expect(run.readMaterializationsByOwner(source).map(m => m.handle)).toEqual([materialization]);
    },
  };
}

function history(install: boolean) {
  const { store, registry, h, source, use, prior, load, consume, bindings, definition, hot, state, begin } = catalogue();
  const marker = store.markLifetime();
  const next = h.address("sibling");
  const rows = [];
  for (const visit of ["first", "second", "younger"]) {
    if (visit === "younger") store.commit(new KernelStoreBatch([file(next, "sibling.html")], "new input"));
    const run = begin();
    const preparation = vi.spyOn(run, "prepareChildCommit");
    run.withChildPartition(() => {
      // The dependency must be proved in *this* candidate, not looked up in the old store.
      expect(run.tryInstallChild(compiler)).toBeNull();
      load(run, install);
      run.withChild(runtime, () => {
        consume(run);
        if (visit === "younger") run.read(next);
        put(run, file(use, visit + ".html"));
      });
    });
    const transition = commit(run);
    const current = state();
    const writer = current.children.find(c => c.locus.reconciliationKey === compiler.reconciliationKey)!;
    const reader = current.children.find(c => c.locus.reconciliationKey === runtime.reconciliationKey)!;
    expect(reader.candidateReads).toHaveLength(4);
    expect(reader.candidateReads.every(read => read.producerChildId === writer.childId)).toBe(true);
    expect(reader.resultDependencies).toMatchObject([{ producerChildId: writer.childId }]);
    expect(writer.structuralDependencies.some(d => d.handle === source)).toBe(true);
    bindings();
    const lifted = visit === "younger" ? store.readRecordLifetimeOrdinal(next) : prior.publication.lifetimeOrdinal;
    expect(current.publication.lifetimeOrdinal).toBe(lifted);
    expect(store.hotDetails.readLifetimeOrdinal(hot)).toBe(lifted);
    expect(store.productDetails.readLifetimeOrdinal(definition)).toBe(lifted);
    const records = current.publication.recordHandles.map(key => {
      expect(store.readRecordLifetimeOrdinal(key)).toBe(lifted);
      return [key, store.read(key), store.readRecordRevision(key)];
    });
    const physical = preparation.mock.calls[0]![1];
    const installed = install ? prior.publication.recordHandles.length : 0;
    expect(transition.installedRecordCount).toBe(installed);
    expect(transition.children.reduce((sum, c) => sum + c.installedRecordCount, 0)).toBe(installed);
    // Nothing withdrew on these visits. Inspect the logical history only after disposal.
    expect(physical).toHaveLength(current.outputs.length - installed);
    const keys = new Set([...current.outputs, ...current.reads,
      ...current.children.flatMap(c => [...c.candidateReads, ...c.structuralDependencies, ...c.resultDependencies]),
    ].map(entry => entry.readKey));
    const links = [...keys].map(key => [
      key, registry.producerFor(key), registry.childProducerFor(key), registry.readersFor(key), registry.childReadersFor(key),
    ]);
    const graph = current.children.map(c => ({
      ...c, reads: c.reads.map(r => [r.domain, r.readKey, r.observedRevision, r.validate().isCurrent]),
    }));
    rows.push({
      records, publication: current.publication, transition, links, graph, outputs: current.outputs,
      inputs: current.reads.map(r => [r.domain, r.readKey, r.observedRevision]),
      products: store.productDetails.readMutationOrdinal(definition), hot: store.hotDetails.readMutationOrdinal(hot),
      observation: store.markObservation(),
    });
  }
  store.disposeSince(marker);
  expect(state()).toBeNull();
  expect(store.read(source)).toBeNull();
  expect(store.read(use)).toBeNull();
  expect(store.hotDetails.readEntry(hot)).toBeNull();
  expect(store.productDetails.readEntry(definition)).toBeNull();
  for (const output of prior.outputs) {
    expect(registry.childProducerFor(output.readKey)).toBeNull();
    expect(registry.childReadersFor(output.readKey)).toEqual([]);
  }
  return rows.map(({ transition, ...row }) => {
    expect(Object.isFrozen(transition.publications)).toBe(true);
    return { ...row, decisions: transition.publications };
  });
}

test("installed children skip physical record decisions, not provenance, order, lifetime lifts or disposal", () => {
  expect(history(true)).toEqual(history(false));
});

test("keeps the outer producer when a record moves into, between and out of child partitions", () => {
  const { source, use, registry, begin } = world();
  const sourceKey = computationRecordReadKey(source);
  const useKey = computationRecordReadKey(use);
  const results = new Set<string>();
  for (const owner of [null, pre, compiler, null]) {
    const run = begin();
    const publish = () => put(run, file(source, "source.html"));
    if (owner) run.withChild(owner, publish);
    else publish();
    put(run, file(use, "other.html"));
    commit(run);
    const state = registry.readState(run.computationId)!;
    const sourceWriter = state.children.find(c => c.locus.reconciliationKey === owner?.reconciliationKey);
    const otherWriter = state.children.find(c => c.role === "remainder");
    expect(!!sourceWriter).toBe(!!owner);
    expect(!!otherWriter).toBe(!!owner);
    expect(registry.producerFor(sourceKey)).toBe(run.computationId);
    expect(registry.producerFor(useKey)).toBe(run.computationId);
    expect(registry.childProducerFor(sourceKey)).toBe(sourceWriter?.childId ?? null);
    expect(registry.childProducerFor(useKey)).toBe(otherWriter?.childId ?? null);
    for (const child of state.children) results.add(computationChildResultReadKey(child.childId));
    for (const key of results) {
      const current = state.children.find(c => computationChildResultReadKey(c.childId) === key);
      expect(registry.producerFor(key)).toBeNull();
      expect(registry.childProducerFor(key)).toBe(current?.childId ?? null);
    }
  }
});

test.each(["ordinary order", "collation ties"])("indexes outputs without sorting; preserves %s through installation", order => {
  const { h, registry, begin } = world();
  const rows = ["z", "m", "b", "a"].map(name => file(h.address(name), name + ".html"));
  const keys = rows.map(row => computationRecordReadKey(row.handle));
  const expected = order === "collation ties" ? keys : [...keys].sort((a, b) => a.localeCompare(b));
  const compare = String.prototype.localeCompare;
  let comparisons = 0;
  const probe = vi.spyOn(String.prototype, "localeCompare").mockImplementation(function (this: string, other, ...args) {
    if (keys.includes(this) && keys.includes(other)) {
      comparisons++;
      if (order === "collation ties") return 0;
    }
    return compare.call(this, other, ...args);
  });
  try {
    const first = begin();
    first.withChildPartition(() => rows.forEach((row, i) => {
      first.withChild(i % 2 ? compiler : pre, () => put(first, row));
    }));
    commit(first);
    for (const key of keys) {
      expect(registry.producerFor(key)).toBe(first.computationId);
      expect(registry.childProducerFor(key)).not.toBeNull();
    }
    expect(comparisons).toBe(0);
    const next = begin();
    next.withChildPartition(() => {
      expect(next.tryInstallChild(compiler)).not.toBeNull();
      expect(next.tryInstallChild(pre)).not.toBeNull();
    });
    const before = comparisons;
    expect(commit(next).installedRecordCount).toBe(4);
    const state = registry.readState(next.computationId)!;
    expect(registry.retireCommittedGeneration(next.computationId, next.runSequence)).toBe(true);
    for (const key of keys) {
      expect(registry.producerFor(key)).toBeNull();
      expect(registry.childProducerFor(key)).toBeNull();
    }
    expect(comparisons).toBe(before);
    const outputs = state.outputs;
    expect(comparisons).toBeGreaterThan(before);
    const sorted = comparisons;
    expect(Object.isFrozen(outputs)).toBe(true);
    expect(outputs.map(row => row.readKey)).toEqual(expected);
    expect(state.outputs).toBe(outputs);
    expect(comparisons).toBe(sorted);
    for (const [i, locus] of [pre, compiler].entries()) {
      const child = state.children.find(c => c.locus.reconciliationKey === locus.reconciliationKey)!;
      const own = keys.filter((_, n) => n % 2 === i);
      expect(child.outputs.map(row => row.readKey)).toEqual(expected.filter(key => own.includes(key)));
      expect(child.outputs.every(row => outputs.includes(row))).toBe(true);
    }
  } finally {
    probe.mockRestore();
  }
});

test.each(["product", "hot"] as const)("a late %s reference change cannot outlive the final validation fence", surface => {
  const { store, source, use, optional, detail, lookup, prior, load, bindings, state, begin } = catalogue();
  store.commit(new KernelStoreBatch([file(optional, "fallback.html")], "other target"));
  const payload = surface === "product" ? detail : lookup;
  const before = store.markObservation();
  const run = begin();
  const validate = vi.fn(() => {
    payload.target = optional;
    return { isCurrent: true, currentRevision: "same", changedFacets: [] };
  });
  run.withChildPartition(() => {
    load(run);
    run.withChild(runtime, () => {
      run.observe({ readKey: "late", observedRevision: "same", domain: "test", validate, tryRebaseCurrent: () => null });
      put(run, file(use, "would-be-success.html"));
    });
  });
  expect(validate).not.toHaveBeenCalled();
  expect(() => run.commit()).toThrow(/reference|closure/i);
  expect(validate).toHaveBeenCalled();
  expect(store.markObservation()).toEqual(before);
  expect(store.read(use)).toBeNull();
  expect(state()).toBe(prior);
  bindings();
  payload.target = source;
  const recovery = begin();
  recovery.withChildPartition(() => load(recovery));
  commit(recovery);
  bindings();
});

test("owner membership still freezes writers and notices a foreign addition after install", () => {
  const { store, h, source, use, registry, state, begin, load, consume } = catalogue();
  const first = begin();
  first.withChildPartition(() => {
    load(first);
    first.withChild(runtime, () => {
      consume(first);
      put(first, file(use, "receipt.html"));
    });
  });
  commit(first);
  const old = state();
  const extra = new MaterializationRecord(h.materialization("other"), source);
  const prepare = () => {
    const run = begin();
    run.withChildPartition(() => {
      load(run);
      expect(run.tryInstallChild(runtime)).not.toBeNull();
    });
    return run;
  };
  const duplicate = prepare();
  expect(() => duplicate.withChild(child("later"), () => put(duplicate, extra))).toThrow(/owner.*observed/);
  duplicate.abort();
  expect(store.read(extra.handle)).toBeNull();
  const crossed = prepare();
  const foreign = registry.begin({ ...app, reconciliationKey: "foreign" });
  put(foreign, extra);
  commit(foreign);
  const result = crossed.commit();
  expect(result.state).toBe(ComputationCommitState.RejectedInputsChanged);
  expect(result.transition.invalidReads).toContainEqual(expect.objectContaining({ changedFacets: ["membership"] }));
  expect(state()).toBe(old);
  const next = begin();
  next.withChildPartition(() => {
    load(next);
    expect(next.tryInstallChild(runtime)).toBeNull();
    next.withChild(runtime, () => expect(next.readMaterializationsByOwner(source)).toHaveLength(2));
  });
  commit(next);
  expect(store.read(use)).toBeNull();
});

test("a claimed record cannot be installed or republished, and a later writer owns its own future", () => {
  const { store, registry, source, seed, begin } = world();
  const prior = seed("prior.html");
  const duplicate = begin();
  duplicate.withChildPartition(() => expect(duplicate.tryInstallChild(compiler)).not.toBeNull());
  expect(() => duplicate.withChild(runtime, () => put(duplicate, file(source, "alias.html")))).toThrow(/duplicate|already/i);
  duplicate.abort();
  expect(registry.readState(prior.computationId)).toBe(prior);
  const transfer = begin();
  transfer.withChildPartition(() => {
    transfer.withChild(runtime, () => put(transfer, file(source, "next.html")));
    expect(transfer.tryInstallChild(compiler)).toBeNull();
  });
  commit(transfer);
  const next = begin();
  next.withChildPartition(() => {
    expect(next.tryInstallChild(compiler)).toBeNull();
    expect(next.tryInstallChild(runtime)).not.toBeNull();
  });
  commit(next);
  const writer = registry.readState(next.computationId)!.children.find(c => c.locus.reconciliationKey === runtime.reconciliationKey)!;
  expect(registry.childProducerFor(computationRecordReadKey(source))).toBe(writer.childId);
  expect(store.read(source)).toMatchObject({ path: "next.html" });
});

test("a changing typed writer can invalidate a previously installed read inside the comparator", () => {
  const { store, registry, source, h, begin } = world();
  const product = h.product("changing"), provenance = h.provenance("origin");
  let current = true;
  const input: ComputationRead = {
    readKey: "source:owner", domain: "source", observedRevision: "old",
    validate: () => ({ isCurrent: current, currentRevision: current ? "old" : "new", changedFacets: current ? [] : ["text"] }),
    tryRebaseCurrent: () => input,
  };
  const decisions: string[] = [];
  const slot = defineProductDetailSlot(
    defineProductDetailDescriptor<{ value: number }>(KernelVocabulary.Template.Source.key, "live", "Live"),
    () => mergeKernelDetailReferences(kernelRecordReferences(source)),
    (_before, _after, ctx) => {
      decisions.push(ctx.compareRecordHandles(source, source));
      current = false;
      return KernelPublicationDecisionKind.Replace;
    },
  );
  function publish(run: ComputationRun, value: number) {
    run.withChild(runtime, () => run.publish(new KernelPublicationPlan(new KernelStoreBatch([
      new ProvenanceRecord(provenance), new MaterializedProduct(product, KernelVocabulary.Template.Source.key, null, source, provenance),
    ], "live"), [publishProductDetail(slot, product, { value })])));
  }
  const first = begin();
  first.withChildPartition(() => {
    first.withChild(compiler, () => {
      first.observe(input);
      put(first, file(source, "actual.html"));
    });
    publish(first, 1);
  });
  commit(first);
  const prior = registry.readState(first.computationId);
  const next = begin();
  next.withChildPartition(() => {
    expect(next.tryInstallChild(compiler)).not.toBeNull();
    publish(next, 2);
  });
  expect(current).toBe(true);
  const result = next.commit();
  expect(decisions).toEqual(["retain"]);
  expect(result.state).toBe(ComputationCommitState.RejectedInputsChanged);
  expect(result.transition.invalidReads).toContainEqual(expect.objectContaining({ readKey: input.readKey, changedFacets: ["text"] }));
  expect(registry.readState(first.computationId)).toBe(prior);
  expect(store.readProductDetail(slot, product)).toEqual({ value: 1 });
});

test("a rebuilt dependency can authorize ordinary carry without authorizing installation", () => {
  const { source, use, begin } = world();
  const prepare = (run: ComputationRun) => put(run, file(source, "shared.html"));
  const first = begin();
  first.withChildPartition(() => {
    first.withChild(pre, () => prepare(first));
    first.withChild(compiler, () => {
      first.read(source);
      put(first, new SourceSpanAddress(use, source, 1, 3));
    });
  });
  commit(first);
  const next = begin();
  next.withChildPartition(() => {
    next.withChild(pre, () => prepare(next));
    expect(next.tryInstallChild(compiler)).toBeNull();
    expect(next.tryCarryChild(compiler)).not.toBeNull();
  });
  const result = commit(next);
  expect(result.installedRecordCount).toBe(0);
  expect(result.publications.map(p => p.decision)).toEqual(["retain", "retain"]);
});

test.each(["tryInstallChild", "tryCarryChild"] as const)("record-only %s checks the exact row under the preview barrier", method => {
  const { store, source, seed, begin } = world();
  const previous = seed("prior.html");
  const original = store.read(source);
  const preview = store.previewOwnedPublicationCandidateDecisions.bind(store);
  const read = store.read.bind(store);
  function intercept(value: KernelStoreRecord | null) {
    return vi.spyOn(store, "previewOwnedPublicationCandidateDecisions").mockImplementation((...args) => {
      const probe = vi.spyOn(store, "read").mockImplementation(handle => handle === source ? value : read(handle));
      try { return preview(...args); }
      finally { probe.mockRestore(); }
    });
  }
  const missing = intercept(null);
  const first = begin();
  try {
    first.withChildPartition(() => expect(first[method](compiler)).toBeNull());
    expect(missing).toHaveBeenCalled();
  } finally { missing.mockRestore(); first.abort(); }
  const copy = intercept(file(source, "prior.html"));
  const second = begin();
  try {
    expect(() => second.withChildPartition(() => second[method](compiler))).toThrow(/exact committed record/);
  } finally { copy.mockRestore(); second.abort(); }
  expect(store.read(source)).toBe(original);
  const last = begin();
  last.withChildPartition(() => expect(last[method](compiler)?.previousState).toBe(
    previous.children.find(c => c.locus.reconciliationKey === compiler.reconciliationKey),
  ));
  commit(last);
});
