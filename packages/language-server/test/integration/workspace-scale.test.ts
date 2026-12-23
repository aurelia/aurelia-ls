import { expect, test } from "vitest";
import { measureWorkspaceScale } from "../../scripts/measure-workspace-scale.mjs";

test("the server keeps answers current across sibling projects, undo and silent disk changes", async () => {
  const report = await measureWorkspaceScale({ siblings: 2, components: 2 });
  expect(report.files).toBe(34);
  expect(report.rows.map(row => row.phase)).toEqual([
    "workspace", "inventory", "diagnostics", "tag", "bindable", "member", "warm", "ownership", "related",
    "highlight", "after-highlight", "draft", "undo", "restored", "closed-change", "closed-revert",
    "missing-import", "new-import", "removed-import", "census",
  ]);
  expect(report.rows.some(row => row.siblings > 0)).toBe(true);
  expect(report.rows.every(row => row.reads >= row.distinct)).toBe(true);

  // More ordinary files in the same sibling directories must not bring
  // back one stat or existence check per file on each warm cursor read.
  // Keep the live directory reads; this is not a timing budget.
  const wider = await measureWorkspaceScale({ siblings: 2, components: 14 });
  const siblingReads = (run: typeof report) => run.rows.find(row => row.phase === "warm")!.siblings;
  expect(siblingReads(report)).toBeGreaterThan(0);
  expect(siblingReads(wider)).toBeLessThanOrEqual(siblingReads(report));
}, 90_000);
