import { expect, test } from "vitest";
import { TextDocument } from "vscode-languageserver-textdocument";
import { mapSemanticRuntimeWorkspaceEditRows } from "../../src/mapping/lsp-types.js";
import { workspaceEditConflictFailures } from "../../src/mapping/workspace-edit-conflicts.js";
import { testWorkspaceDocumentUris } from "./test-document-uris.js";

const documentUris = testWorkspaceDocumentUris("workspace");
const uri = documentUris.uriForWorkspaceRelativePath("src/app.ts")!;

test("reports invalid source rows before conflicts, all in original pair order", () => {
  const originDocument = TextDocument.create(uri, "typescript", 7, "abcdef");
  const row = (label: string, start: number, end: number) => ({
    source: { kind: "source-span-address", path: uri, label, start, end },
    oldText: originDocument.getText().slice(start, end), newText: "updated",
  });
  const result = mapSemanticRuntimeWorkspaceEditRows([
    row("inner", 2, 4), row("reversed", 4, 1), row("first", 2, 2),
    row("outer", 1, 5), row("beyond", 8, 8), row("second", 2, 2),
  ], { documentUris, originDocument, lookupDocumentSnapshot: () => null, emptyFailure: "empty" });
  const overlap = `in ${uri} overlap; workspace edits must use disjoint half-open ranges.`;
  expect(result.edit).toBeNull();
  expect(result.failures).toEqual([
    "Edit reversed has a span outside the current document text.",
    "Edit beyond has a span outside the current document text.",
    `Edits "inner" and "outer" ${overlap}`,
    `Edits "first" and "outer" ${overlap}`,
    `Edits "first" and "second" in ${uri} are duplicate insertions at offset 2.`,
    `Edits "outer" and "second" ${overlap}`,
  ]);
});

test("agrees with an occupied-cell model for every ordered triple over four boundaries", () => {
  // Odd cells are characters; even cells are insertion points. Replacements
  // occupy their characters and interior points, never their endpoints.
  const ranges = [];
  for (let startOffset = 0; startOffset <= 3; startOffset++) {
    for (let endOffset = startOffset; endOffset <= 3; endOffset++) {
      const cells = new Set<number>();
      if (startOffset === endOffset) cells.add(2 * startOffset);
      for (let i = 2 * startOffset + 1; i < 2 * endOffset; i++) cells.add(i);
      ranges.push({ startOffset, endOffset, cells });
    }
  }
  for (const a of ranges) for (const b of ranges) for (const c of ranges) {
    const edits = [a, b, c].map((range, i) => ({ ...range, label: String(i) }));
    const expected = [];
    for (const [i, j] of [[0, 1], [0, 2], [1, 2]] as const) {
      if ([...edits[i]!.cells].some(cell => edits[j]!.cells.has(cell))) {
        expected.push(expect.stringContaining(`Edits "${i}" and "${j}"`));
      }
    }
    expect(workspaceEditConflictFailures(uri, edits)).toEqual(expected);
  }
});

test("a large descending batch preserves order and rejects even a last-row insertion inside a span", () => {
  const edits = Object.freeze(Array.from({ length: 4096 }, (_, index) => {
    const startOffset = (4095 - index) * 2;
    return { startOffset, endOffset: startOffset + 2, label: String(index) };
  }));
  expect(workspaceEditConflictFailures(uri, edits)).toEqual([]);
  expect(workspaceEditConflictFailures(uri, [
    ...edits, { startOffset: 8191, endOffset: 8191, label: "last" },
  ])).toEqual([expect.stringContaining('Edits "0" and "last"')]);
});
