const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");

const caller = "src/my-app.html";
const view = "src/components/stock-badge.html";
const script = "src/components/stock-badge.ts";
const peer = "src/components/product-card.html";
const targets = [caller, view, script];
const draft = "<!-- draft: item stays in this note -->";
const otherDraft = "<!-- unrelated draft -->";

function replace(text, before, after, count = 1) {
  const pieces = text.split(before);
  assert.equal(pieces.length - 1, count, `Expected ${count} occurrence(s) of ${before} in the fixture`);
  return pieces.join(after);
}

// Independent of the provider, its ranges and the observed first application.
// Keep the other component's item.bind, the repeat local and string literals intact.
function bindableHistory(baseline, dirty, refactoringAutoSave) {
  const before = new Map(baseline);
  if (dirty) {
    before.set(view, draft + before.get(view));
    before.set(peer, otherDraft + before.get(peer));
  }
  const renamed = new Map(before);
  renamed.set(caller, replace(before.get(caller),
    '<stock-badge item.bind="preview">', '<stock-badge stock-item.bind="preview">'));
  renamed.set(view, replace(before.get(view), "item?.tone", "stockItem?.tone"));
  let ts = replace(before.get(script), "@bindable item:", "@bindable stockItem:");
  ts = replace(ts, "this.item == null", "this.stockItem == null");
  renamed.set(script, replace(ts, "this.item.quantity", "this.stockItem.quantity", 2));

  // Refactoring auto-save is independent of ordinary auto-save. A renamed
  // dirty target can be persisted; an unrelated dirty file must not be.
  const afterDisk = new Map(baseline);
  if (refactoringAutoSave) {
    for (const file of targets) afterDisk.set(file, renamed.get(file));
  }
  return { before, renamed, afterDisk };
}

const digest = text => createHash("sha256").update(text).digest("hex");

// Do not open a file to find out what Undo did. A hidden, restored, dirty
// model over renamed disk bytes is neither a failed Undo nor a saved Undo.
function checkStage({ files, label }, effective, disk, dirtyTabs) {
  assert.deepEqual(Object.keys(files).sort(), [...effective.keys()].sort(), `${label}: workspace membership`);
  for (const [file, text] of effective) {
    const actual = files[file];
    const dirty = text !== disk.get(file);
    const where = `${label}: ${file}`;
    assert.equal(actual.diskSha256, digest(disk.get(file)), `${where} disk`);
    assert.equal(actual.effectiveSha256, digest(text), `${where} effective`);
    assert.equal(actual.isDirty, dirty, `${where} dirty`);
    if (dirty || actual.isOpen) {
      assert.equal(actual.bufferSha256, digest(text), `${where} buffer`);
    }
    // Save All enumerates editors. A model change or even the first dirty
    // tab is not evidence that every file is represented in that command.
    if (dirtyTabs && dirty) assert(dirtyTabs.has(file), `${where} missing dirty editor`);
  }
}

function checkNoWrites(changes, saves, label) {
  assert.deepEqual(changes.filter(change => change.changeCount > 0), [], `${label}: edited a buffer`);
  assert.deepEqual(saves, [], `${label}: saved a document`);
}

module.exports = { bindableHistory, checkStage, checkNoWrites, caller, view, script, peer, targets, draft, otherDraft };
