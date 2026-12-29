import { describe, expect, test } from "vitest";

import { GeneratedAddress, SourceFileAddress, SourceLanguage, SourceSpanAddress } from "../src/kernel/address.js";
import { SemanticRuntimeAnalysisCurrentnessError } from "../src/kernel/analysis-currentness.js";
import {
  ComputationChildRole,
  ComputationChildTransitionKind,
  ComputationCommitState,
  ComputationLifecycleRegistry,
  ComputationRecordRead,
  computationChildResultReadKey,
  computationProductDetailReadKey,
  computationRecordReadKey,
  type ComputationLocus,
  type ComputationRead,
} from "../src/kernel/computation-lifecycle.js";
import { defineHotDetailDescriptor, defineProductDetailDescriptor } from "../src/kernel/detail-descriptors.js";
import {
  kernelRecordReferences,
  mergeKernelDetailReferences,
  noKernelDetailReferences,
} from "../src/kernel/detail-references.js";
import { defineHotDetailSlot } from "../src/kernel/hot-details.js";
import { MaterializedProduct } from "../src/kernel/materialization.js";
import { defineProductDetailSlot } from "../src/kernel/product-details.js";
import { ProvenanceRecord } from "../src/kernel/provenance.js";
import {
  KernelCommittedEntryRevision,
  KernelDetailAdmission,
  KernelHotDetailAdmissionSnapshot,
  KernelProductDetailAdmissionSnapshot,
  KernelPublicationDecisionKind,
  KernelPublicationPlan,
  publishHotDetail,
  publishProductDetail,
} from "../src/kernel/publication.js";
import { KernelPublicationSurface } from "../src/kernel/publication-surface.js";
import { KernelStore, KernelStoreBatch, type KernelStoreRecord } from "../src/kernel/store.js";
import { KernelVocabulary } from "../src/kernel/vocabulary.js";

function locus(name: string): ComputationLocus {
  return { kind: "template-compilation", reconciliationKey: name, summary: name };
}

const app = locus("app");
const source = locus("template-source");
const selector = locus("template-text-reader");
const consumer = locus("whole-result-reader");
const sibling = locus("sibling");
const kind = KernelVocabulary.Template.Source.key;
const text = defineProductDetailSlot(
  defineProductDetailDescriptor<string>(kind, "test.text", "Template text"),
  noKernelDetailReferences,
);
const syntax = defineHotDetailSlot(
  defineHotDetailDescriptor<string>(kind, "test.syntax", "Enabled template syntax"),
  noKernelDetailReferences,
);
const empty = new KernelPublicationPlan(new KernelStoreBatch());
const exact = () => undefined;

function records(...rows: KernelStoreRecord[]) {
  return new KernelPublicationPlan(new KernelStoreBatch(rows));
}

// Two project instances can expose the same revision but own distinct validators.
class Input {
  constructor(readonly readKey: string, public value: string) {}

  capture(): ComputationRead {
    const observedRevision = this.value;
    return {
      readKey: this.readKey,
      domain: "test-input",
      observedRevision,
      validate: () => ({
        isCurrent: this.value === observedRevision,
        currentRevision: this.value,
        changedFacets: this.value === observedRevision ? [] : ["value"],
      }),
      tryRebaseCurrent: () => this.value === observedRevision ? this.capture() : null,
    };
  }
}

function fixture() {
  const store = new KernelStore("child-reissue");
  const registry = new ComputationLifecycleRegistry(store);
  const file = new SourceFileAddress(store.handles.address("file"), "app", "src/app.html", SourceLanguage.Html);
  const other = new SourceFileAddress(store.handles.address("other"), "app", "src/other.html", SourceLanguage.Html);
  const optional = store.handles.address("optional");
  const provenance = new ProvenanceRecord(store.handles.provenance("template"));
  const product = store.handles.product("source");
  const envelope = new MaterializedProduct(product, kind, null, file.handle, provenance.handle);
  const hot = store.handles.hotDetail("syntax");
  const template = new Input("text:app.html", "<p>before</p>");
  const config = new Input("config:syntax", "standard");
  const before = template.capture();
  const settings = config.capture();
  const initial = registry.begin(app);
  initial.withChildPartition(() => {
    initial.withChild(source, () => {
      initial.observe(before);
      initial.observe(settings);
      expect(initial.read(optional)).toBeNull();
      initial.publish(new KernelPublicationPlan(
        new KernelStoreBatch([file, provenance, envelope]),
        [publishProductDetail(text, product, template.value)],
        [publishHotDetail(syntax, product, hot, config.value)],
      ));
    });
    initial.withChild(selector, () => expect(initial.readProductDetail(text, product)).toBe(template.value));
    initial.withChild(consumer, () => initial.observeChildResult(source));
    initial.withChild(sibling, () => initial.publish(records(other)));
  });
  expect(initial.commit().state).toBe(ComputationCommitState.Committed);
  const state = () => registry.readState(initial.computationId)!;
  const prior = state().children.find(child => child.locus.reconciliationKey === source.reconciliationKey)!;
  const run = registry.begin(app);
  template.value = "<p>after</p>";
  const change = { before, after: template.capture() };
  const plan = new KernelPublicationPlan(new KernelStoreBatch(), [publishProductDetail(text, product, template.value)]);
  return {
    store, registry, file, other, optional, product, envelope, hot, template, config, settings, state, prior, run, change, plan,
  };
}

describe("reissuing an independent child inside the outer publication", () => {
  test("replaces only the requested surfaces, preserves the writer and reissues the resulting generation again", () => {
    const {
      store, registry, file, other, product, envelope, hot, template, config, settings, state, prior, run, change, plan,
    } = fixture();
    const imports = new Input("imports:app.html", "shared");
    const imported = imports.capture();
    const domain = run.previousChildReads(source)!;
    expect(domain).toHaveLength(2);
    expect(domain.find(read => read.readKey === template.readKey)).toBe(change.before);
    const rebased = config.capture();
    run.withChildPartition(() => {
      expect(run.tryReissueChild(source, plan, [change], [imported], read => {
        expect(read).toBe(settings);
        return rebased;
      })).toBe(true);
      expect(run.tryReissueChild(source, plan, [change], [], exact)).toBe(false);
      expect(run.tryCarryChild(consumer)).toBeNull();
      expect(run.tryCarryChild(selector)).toBeNull();
      expect(run.tryCarryChild(sibling)).not.toBeNull();
      run.withChild(consumer, () => run.observeChildResult(source));
      run.withChild(selector, () => {
        expect(run.readProductDetail(text, product)).toBe(template.value);
        expect(run.readHotDetail(syntax, hot)).toBe(config.value);
        expect(run.read(product)).toBe(envelope);
        expect(run.read(file.handle)).toBe(file);
      });
      expect(store.readProductDetail(text, product)).toBe(change.before.observedRevision);
    });
    const result = run.commit();
    expect(result.state).toBe(ComputationCommitState.Committed);
    expect(result.transition.children).toContainEqual(expect.objectContaining({
      childId: prior.childId, kind: ComputationChildTransitionKind.Executed, hadPreviousState: true,
    }));
    const current = state().children.find(child => child.childId === prior.childId)!;
    expect(current.outputs).toEqual(prior.outputs);
    for (const output of prior.outputs) {
      expect(registry.childProducerFor(output.readKey)).toBe(prior.childId);
      expect(result.transition.publications).toContainEqual(expect.objectContaining({
        handle: output.handle,
        surface: output.surface,
        decision: output.surface === KernelPublicationSurface.ProductDetail
          ? KernelPublicationDecisionKind.Replace : KernelPublicationDecisionKind.Retain,
      }));
    }
    expect(registry.childReadersFor(imports.readKey)).toEqual([prior.childId]);
    expect(registry.childReadersFor(computationProductDetailReadKey(product))).toEqual([
      state().children.find(child => child.locus.reconciliationKey === selector.reconciliationKey)!.childId,
    ]);
    expect(registry.childReadersFor(computationChildResultReadKey(prior.childId))).toEqual([
      state().children.find(child => child.locus.reconciliationKey === consumer.reconciliationKey)!.childId,
    ]);

    const next = registry.begin(app);
    const reads = next.previousChildReads(source)!;
    expect(reads.find(read => read.readKey === template.readKey)).toBe(change.after);
    expect(reads.find(read => read.readKey === config.readKey)).toBe(rebased);
    expect(reads.find(read => read.readKey === imports.readKey)).toBe(imported);
    config.value = "shorthand";
    const update = new KernelPublicationPlan(new KernelStoreBatch(), [], [publishHotDetail(syntax, product, hot, config.value)]);
    expect(next.tryReissueChild(source, update, [{ before: rebased, after: config.capture() }], [], exact)).toBe(true);
    expect(next.tryCarryChild(selector)).toBeNull(); // now observes the hot detail too
    const path = new Input("sibling-path", "src/moved.html");
    const moved = new SourceFileAddress(other.handle, "app", path.value, SourceLanguage.Html);
    expect(next.tryReissueChild(sibling, records(moved), [], [path.capture()], exact)).toBe(true);
    expect(next.commit().state).toBe(ComputationCommitState.Committed);
    expect(store.readProductDetail(text, product)).toBe(template.value);
    expect(store.readHotDetail(syntax, hot)).toBe(config.value);
    expect(store.read(file.handle)).toBe(file);
    expect(store.read(other.handle)).toBe(moved);
  });

  test("does not grant whole-result carry even when all publications retain and the new authority has the same revision", () => {
    const { run, change, prior, template, state } = fixture();
    const newProject = new Input(template.readKey, change.before.observedRevision);
    const after = newProject.capture();
    expect(run.tryReissueChild(source, empty, [{ before: change.before, after }], [], exact)).toBe(true);
    expect(run.tryCarryChild(consumer)).toBeNull();
    expect(run.tryCarryChild(selector)).not.toBeNull();
    run.withChild(consumer, () => run.observeChildResult(source));
    expect(run.tryCarryChild(sibling)).not.toBeNull();
    const result = run.commit();
    expect(result.state).toBe(ComputationCommitState.Committed);
    expect(result.transition.publications.map(row => row.decision)).toEqual(
      state().outputs.map(() => KernelPublicationDecisionKind.Retain),
    );
    expect(result.transition.children.find(row => row.childId === prior.childId)?.kind)
      .toBe(ComputationChildTransitionKind.Executed);
    newProject.value = "changed";
    expect(state().reads.find(read => read.readKey === template.readKey)?.validate().currentRevision).toBe("changed");
  });

  test("does not equate result-only children or let a superseded reissue overwrite the winner", () => {
    const registry = new ComputationLifecycleRegistry(new KernelStore("child-reissue-result"));
    const input = new Input("view-model", "first");
    const before = input.capture();
    const initial = registry.begin(app);
    initial.withChild(source, () => initial.observe(before));
    initial.withChild(consumer, () => initial.observeChildResult(source));
    expect(initial.commit().state).toBe(ComputationCommitState.Committed);
    const pending = registry.begin(app);
    input.value = "second";
    expect(pending.tryReissueChild(source, empty, [{ before, after: input.capture() }], [], exact)).toBe(true);
    expect(pending.tryCarryChild(consumer)).toBeNull();
    pending.withChild(consumer, () => pending.observeChildResult(source));
    const winner = registry.begin(app);
    input.value = "third";
    expect(winner.previousChildReads(source)?.[0]).toBe(before);
    expect(winner.tryReissueChild(source, empty, [{ before, after: input.capture() }], [], exact)).toBe(true);
    expect(winner.commit().state).toBe(ComputationCommitState.Committed);
    expect(pending.commit().state).toBe(ComputationCommitState.RejectedSuperseded);
    expect(registry.readState(initial.computationId)?.reads.map(read => read.observedRevision)).toEqual(["third"]);
  });

  test("reports supersession during input validation before reconstructing a now-withdrawn publication", () => {
    const { registry, run, change, plan, store, file } = fixture();
    const after = {
      ...change.after,
      validate() {
        const winner = registry.begin(app);
        expect(winner.commit().state).toBe(ComputationCommitState.Committed);
        expect(store.read(file.handle)).toBeNull();
        return change.after.validate();
      },
    };
    let failure: unknown;
    try {
      run.tryReissueChild(source, plan, [{ before: change.before, after }], [], exact);
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(SemanticRuntimeAnalysisCurrentnessError);
    expect(failure).toMatchObject({ reason: "computation-superseded" });
    expect(run.commit().state).toBe(ComputationCommitState.RejectedSuperseded);
    expect(store.read(file.handle)).toBeNull();
  });

  test("distinguishes a declined carry from a writer that started preparing", () => {
    const { run, change, plan, store, product, template } = fixture();
    expect(run.tryCarryChild(source)).toBeNull();
    expect(run.tryReissueChild(source, plan, [change], [], exact)).toBe(true);
    run.withChild(sibling, () => {});
    expect(run.tryReissueChild(sibling, empty, [], [], exact)).toBe(false);
    expect(run.commit().state).toBe(ComputationCommitState.Committed);
    expect(store.readProductDetail(text, product)).toBe(template.value);
  });

  test("does not discard a distinct validator for the same key and revision", () => {
    const { run, plan, change, template } = fixture();
    const other = new Input(template.readKey, template.value).capture();
    expect(run.tryReissueChild(source, plan, [change], [other], exact)).toBe(false);
    run.observe(change.after);
    expect(run.tryReissueChild(source, plan, [{ before: change.before, after: other }], [], exact)).toBe(false);
    expect(run.tryReissueChild(source, plan, [change], [change.after], exact)).toBe(true);
    expect(run.commit().state).toBe(ComputationCommitState.Committed);
  });

  test.each(["product", "hot"])("refuses silent reference drift in an omitted %s detail even when both targets exist", surface => {
    const store = new KernelStore("child-reissue-detail-closure");
    const registry = new ComputationLifecycleRegistry(store);
    const a = store.handles.address("a");
    const b = store.handles.address("b");
    store.commit(new KernelStoreBatch([new SourceFileAddress(a, "app", "a.html"), new SourceFileAddress(b, "app", "b.html")]));
    const detail = { target: a };
    const links = (value: typeof detail) => mergeKernelDetailReferences(kernelRecordReferences(value.target));
    const productSlot = defineProductDetailSlot(defineProductDetailDescriptor<typeof detail>(kind, "test.link", "Link"), links);
    const hotSlot = defineHotDetailSlot(defineHotDetailDescriptor<typeof detail>(kind, "test.hot-link", "Hot link"), links);
    const product = store.handles.product("link");
    const hot = store.handles.hotDetail("link");
    const provenance = new ProvenanceRecord(store.handles.provenance("link"));
    const envelope = new MaterializedProduct(product, kind, null, null, provenance.handle);
    const publish = (value: typeof detail, batch = empty.batch) => surface === "product"
      ? new KernelPublicationPlan(batch, [publishProductDetail(productSlot, product, value)])
      : new KernelPublicationPlan(batch, [], [publishHotDetail(hotSlot, product, hot, value)]);
    const initial = registry.begin(app);
    initial.withChild(source, () => initial.publish(publish(detail, new KernelStoreBatch([provenance, envelope]))));
    expect(initial.commit().state).toBe(ComputationCommitState.Committed);

    const control = registry.begin(app);
    expect(control.tryReissueChild(source, empty, [], [], exact)).toBe(true);
    const retained = control.commit();
    expect(retained.state).toBe(ComputationCommitState.Committed);
    expect(retained.transition.publications).toContainEqual(expect.objectContaining({
      surface: surface === "product" ? KernelPublicationSurface.ProductDetail : KernelPublicationSurface.HotDetail,
      handle: surface === "product" ? product : hot,
      decision: KernelPublicationDecisionKind.Retain,
    }));

    detail.target = b;
    const run = registry.begin(app);
    expect(run.tryReissueChild(source, empty, [], [], exact)).toBe(false);
    expect(run.tryReissueChild(source, publish({ target: b }), [], [], exact)).toBe(true);
    expect(run.commit().state).toBe(ComputationCommitState.Committed);
    const child = registry.readState(run.computationId)!.children.find(row => row.role === ComputationChildRole.Declared)!;
    expect(child.structuralDependencies.map(edge => edge.handle)).toEqual([b]);
  });

  test("declines new keys, wrong writers, kind or slot swaps, double writes, borrowed admissions and snapshots before staging", () => {
    const { run, store, file, other, product, hot, change, plan, template } = fixture();
    const foreign = store.handles.product("other");
    const absent = new KernelCommittedEntryRevision(null, null, null);
    const anotherSlot = defineProductDetailSlot(text.descriptor, noKernelDetailReferences);
    const anotherSyntax = defineHotDetailSlot(syntax.descriptor, noKernelDetailReferences);
    const optional = KernelDetailAdmission.IfAbsent;
    const productSnapshot = new KernelProductDetailAdmissionSnapshot(product, text.detailKind, null, absent);
    const hotSnapshot = new KernelHotDetailAdmissionSnapshot(hot, syntax.detailKind, null, absent);
    const hotEdit = publishHotDetail(syntax, product, hot, "new");
    const bad = {
      extraRecord: records(new SourceFileAddress(store.handles.address("new"), "app", "new.html")),
      siblingRecord: records(other),
      recordKind: records(new SourceSpanAddress(file.handle, other.handle, 0, 3)),
      duplicateRecord: records(file, file),
      extraDetail: new KernelPublicationPlan(empty.batch, [publishProductDetail(text, foreign, "new")]),
      duplicateDetail: new KernelPublicationPlan(empty.batch, [...plan.productDetails, ...plan.productDetails]),
      duplicateHot: new KernelPublicationPlan(empty.batch, [], [hotEdit, hotEdit]),
      changedSlot: new KernelPublicationPlan(empty.batch, [publishProductDetail(anotherSlot, product, "new")]),
      changedHotSlot: new KernelPublicationPlan(empty.batch, [], [publishHotDetail(anotherSyntax, product, hot, "new")]),
      movedHotOwner: new KernelPublicationPlan(empty.batch, [], [publishHotDetail(syntax, foreign, hot, "new")]),
      optionalProduct: new KernelPublicationPlan(empty.batch, [publishProductDetail(text, product, "new", optional)]),
      optionalHot: new KernelPublicationPlan(empty.batch, [], [publishHotDetail(syntax, product, hot, "new", optional)]),
      productSnapshot: new KernelPublicationPlan(empty.batch, [], [], [productSnapshot]),
      hotSnapshot: new KernelPublicationPlan(empty.batch, [], [], [], [hotSnapshot]),
    };
    for (const [label, invalid] of Object.entries(bad)) {
      expect(run.tryReissueChild(source, invalid, [change], [], exact), label).toBe(false);
    }
    expect(run.domainReadProjection.readProductDetail(text, product)).toBeNull();
    expect(run.tryReissueChild(source, plan, [change], [], exact)).toBe(true);
    expect(run.tryCarryChild(sibling)).not.toBeNull();
    expect(run.commit().state).toBe(ComputationCommitState.Committed);
    expect(store.readProductDetail(text, product)).toBe(template.value);
  });

  test("refuses lookalike or duplicated changes and undeclared revision changes without recording their reads", () => {
    const { run, plan, change, config, settings, state, template, product, hot } = fixture();
    const { before, after } = change;
    const conflict = new Input(template.readKey, "conflict").capture();
    const other = new Input("other-key", "other").capture();
    const wrongDomain = { ...after, domain: "unrelated" };
    for (const pair of [{ before: { ...before }, after }, { before, after: other }, { before, after: wrongDomain }]) {
      expect(run.tryReissueChild(source, plan, [pair], [], exact)).toBe(false);
    }
    expect(run.tryReissueChild(source, plan, [change, change], [], exact)).toBe(false);
    expect(run.tryReissueChild(source, plan, [change, { before: other, after: other }], [], exact)).toBe(false);
    expect(run.tryReissueChild(source, plan, [change], [other, conflict], exact)).toBe(false);
    expect(run.tryReissueChild(source, plan, [], [after], exact)).toBe(false);
    expect(run.tryReissueChild(source, plan, [change], [], () => null)).toBe(false);
    config.value = "changed";
    expect(run.tryReissueChild(source, plan, [change], [], () => config.capture())).toBe(false);
    const both = new KernelPublicationPlan(plan.batch, plan.productDetails, [publishHotDetail(syntax, product, hot, config.value)]);
    expect(run.tryReissueChild(source, both, [change, { before: settings, after: config.capture() }], [], exact)).toBe(true);
    expect(run.commit().state).toBe(ComputationCommitState.Committed);
    expect(state().reads.map(read => read.readKey)).not.toContain(other.readKey);
  });

  test("does not expose dependent, open, cyclic, remainder or unknown children as independent predecessors", () => {
    const { run, store, registry, state } = fixture();
    const remainder = state().children.find(child => child.role === ComputationChildRole.Remainder)!.locus;
    for (const target of [remainder, selector, consumer, locus("unknown")]) {
      expect(run.previousChildReads(target), target.summary).toBeNull();
      expect(run.tryReissueChild(target, empty, [], [], exact)).toBe(false);
    }
    const open = locus("open");
    const membership = locus("membership");
    const a = store.handles.address("a");
    const b = store.handles.address("b");
    const owner = new SourceFileAddress(store.handles.address("owner"), "app", "src/owner.html");
    store.commit(new KernelStoreBatch([owner]));
    run.withChild(open, () => run.readAllRecords());
    run.withChild(membership, () => run.readMaterializationsByOwner(owner.handle));
    run.withChild(source, () => run.publish(records(new GeneratedAddress(a, "a", b))));
    run.withChild(sibling, () => run.publish(records(new GeneratedAddress(b, "b", a))));
    expect(run.commit().state).toBe(ComputationCommitState.Committed);
    const next = registry.begin(app);
    for (const target of [source, sibling, membership, open]) {
      expect(state().children.some(child => child.locus.reconciliationKey === target.reconciliationKey)).toBe(true);
      expect(next.previousChildReads(target), target.summary).toBeNull();
      expect(next.tryReissueChild(target, empty, [], [], exact)).toBe(false);
    }
    next.abort();
  });

  test("declines stale and conflicting requests before touching the candidate, permitting a different execution", () => {
    const { run, store, plan, change, template, state, file, product } = fixture();
    const extra = new Input("imports", "first");
    const stale = extra.capture();
    extra.value = "second";
    expect(run.tryReissueChild(source, plan, [change], [stale], exact)).toBe(false);
    template.value = "a newer edit";
    expect(run.tryReissueChild(source, plan, [change], [], exact)).toBe(false);
    const newer = new Input(template.readKey, template.value);
    template.value = change.after.observedRevision;
    run.observe(newer.capture());
    expect(run.tryReissueChild(source, plan, [change], [], exact)).toBe(false);
    expect(run.domainReadProjection.readProductDetail(text, product)).toBeNull();
    const replacement = new SourceFileAddress(file.handle, "app", "src/recomputed.html");
    run.withChild(source, () => run.publish(records(replacement)));
    expect(run.commit().state).toBe(ComputationCommitState.Committed);
    expect(store.read(file.handle)).toBe(replacement);
    expect(store.readProductDetail(text, product)).toBeNull();
    expect(state().reads.map(read => read.readKey)).toEqual([template.readKey]);
  });

  test("does not steal even an untouched output already staged by a sibling", () => {
    const { run, store, file, plan, change, product, registry } = fixture();
    const claimed = new SourceFileAddress(file.handle, "app", "src/claimed.html");
    run.withChild(sibling, () => run.publish(records(claimed)));
    expect(run.tryReissueChild(source, plan, [change], [], exact)).toBe(false);
    expect(run.commit().state).toBe(ComputationCommitState.Committed);
    expect(store.read(file.handle)).toBe(claimed);
    expect(registry.childProducerFor(computationProductDetailReadKey(product))).toBeNull();
  });

  test("does not let a rebaser mutate the run or supply an exact kernel input", () => {
    const { run, plan, store, change, optional, settings } = fixture();
    const kernel = new ComputationRecordRead(store, optional, null, null);
    expect(run.tryReissueChild(source, plan, [change], [kernel], exact)).toBe(false);
    expect(() => run.tryReissueChild(source, plan, [change], [], () => {
      run.publish(plan);
      return undefined;
    })).toThrow(/cannot be used while a carry read is rebasing/);
    store.commit(new KernelStoreBatch([new SourceFileAddress(optional, "app", "src/optional.html")]));
    expect(run.tryReissueChild(source, plan, [change], [], read => {
      expect(read).toBe(settings);
      return read;
    })).toBe(false);
    run.abort();
  });

  test.each(["changed", "additional", "rebased", "kernel"])("rechecks the %s input at the atomic commit barrier", which => {
    const { store, state, optional, run, plan, change, template, config, product } = fixture();
    const previous = state();
    const imports = new Input("imports", "first");
    const project = new Input(config.readKey, config.value);
    expect(run.tryReissueChild(source, plan, [change], [imports.capture()], () => project.capture())).toBe(true);
    expect(run.domainReadProjection.readProductDetail(text, product)).toBe(template.value);
    let readKey: string;
    if (which === "kernel") {
      store.commit(new KernelStoreBatch([new SourceFileAddress(optional, "app", "src/optional.html")]));
      readKey = computationRecordReadKey(optional);
    } else {
      const input = which === "changed" ? template : which === "additional" ? imports : project;
      input.value = "late edit";
      readKey = input.readKey;
    }
    const result = run.commit();
    expect(result.state).toBe(ComputationCommitState.RejectedInputsChanged);
    expect(result.transition.invalidReads.map(read => read.readKey)).toEqual([readKey]);
    expect(state()).toBe(previous);
    expect(store.readProductDetail(text, product)).toBe(change.before.observedRevision);
  });
});
