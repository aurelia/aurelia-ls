import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { expect, test } from "vitest";

type Files = Map<string, string>;
const {
  bindableHistory, caller, checkNoWrites, checkStage, draft, otherDraft, peer, script, targets, view,
} = createRequire(import.meta.url)("./extension-host/suite/bindable-history.cjs") as {
  caller: string; view: string; script: string; peer: string;
  draft: string; otherDraft: string; targets: string[];
  bindableHistory(this: void, original: Files, dirty: boolean, autoSave: boolean): {
    before: Files; renamed: Files; afterDisk: Files;
  };
  checkStage(this: void, stage: ReturnType<typeof observation>, effective: Files, disk: Files, tabs?: Set<string>): void;
  checkNoWrites(this: void, changes: { changeCount: number }[], saves: string[], label: string): void;
};

// Faults in the observations consumed by the workbench test, not a mock editor
// or a claim that VS Code actually produced any of the corrupted states.
const source = (file: string) => readFileSync(resolve(import.meta.dirname, "../../../fixtures/hello-world", file), "utf8");
const baseline = new Map<string, string>([caller, view, script, peer].map(file => [file, source(file)]));
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const replaceFile = (files: Files, file: string, text: string) => new Map(files).set(file, text);

function observation(effective: Files, disk: Files) {
  return {
    label: "control",
    files: Object.fromEntries([...effective].map(([file, text]) => [file, {
      diskSha256: sha(disk.get(file)!),
      effectiveSha256: sha(text),
      bufferSha256: sha(text),
      isOpen: true,
      isDirty: text !== disk.get(file),
    }])),
  };
}

test("a correct Undo in memory is neither partial Undo nor a completed Save All", () => {
  const { before, renamed } = bindableHistory(baseline, false, true);
  const undo = observation(before, renamed);
  checkStage(undo, before, renamed);
  checkStage(undo, before, renamed, new Set(targets));
  expect(() => checkStage(undo, before, renamed, new Set([caller]))).toThrow(/missing dirty editor/u);
  const premature = observation(before, replaceFile(renamed, caller, baseline.get(caller)));
  expect(() => checkStage(premature, before, baseline)).toThrow(/stock-badge.*disk/u);
  const partial = observation(replaceFile(renamed, caller, baseline.get(caller)), renamed);
  expect(() => checkStage(partial, before, renamed)).toThrow(/stock-badge.*effective/u);
  undo.files[view].isDirty = false;
  expect(() => checkStage(undo, before, renamed)).toThrow(/stock-badge.*dirty/u);
});

test("refactoring persistence is scoped to the targets and must not drop an existing draft", () => {
  const { before, renamed, afterDisk } = bindableHistory(baseline, true, true);
  const buffered = bindableHistory(baseline, true, false);
  expect(renamed.get(caller)).toContain('<stock-badge stock-item.bind="preview">');
  expect(renamed.get(caller)).toContain('item.bind="item"');
  expect(renamed.get(script)).toContain("No item selected");
  expect(renamed.get(script).match(/\bthis\.stockItem\b/gu)).toHaveLength(3);
  expect(afterDisk.get(view)).toContain(draft);
  expect(afterDisk.get(peer)).not.toContain(otherDraft);
  expect(before.get(peer)).toContain(otherDraft);

  const actual = observation(renamed, afterDisk);
  checkStage(actual, renamed, afterDisk);
  expect(() => checkStage(actual, renamed, buffered.afterDisk)).toThrow(/disk/u);
  expect(() => checkStage(observation(renamed, renamed), renamed, afterDisk)).toThrow(/product-card.*disk/u);
  const missing = replaceFile(renamed, view, renamed.get(view).replace(draft, ""));
  expect(() => checkStage(observation(missing, afterDisk), renamed, afterDisk)).toThrow(/effective/u);
  const leak = replaceFile(renamed, caller, renamed.get(caller).replace('item.bind="item"', 'item.bind="stockItem"'));
  expect(() => checkStage(observation(leak, afterDisk), renamed, afterDisk)).toThrow(/my-app.*effective/u);
});

test("returning to the original bytes cannot conceal a write on cancellation or refusal", () => {
  checkNoWrites([{ changeCount: 0 }], [], "cancelled");
  expect(() => checkNoWrites([{ changeCount: 1 }, { changeCount: 1 }], [], "cancelled")).toThrow(/edited/u);
  expect(() => checkNoWrites([], [peer], "refused")).toThrow(/saved/u);
});
