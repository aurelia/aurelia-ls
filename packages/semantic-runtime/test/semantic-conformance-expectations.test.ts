import { describe, expect, test } from "vitest";
import { validateQueryExpectation } from "../scripts/semantic-conformance-expectations.mjs";

describe("semantic conformance predicate preflight", () => {
  test("does not mistake an unknown threshold for a presence check", () => {
    const row = { fields: { diagnosticKind: "runtime-renderer-framework-error" } };
    expect(() => validateQueryExpectation({
      rows: [{ ...row, countAtLeast: 999999 }],
    }, "case")).toThrow(/case.rows\[0\].*unknown.*countAtLeast/u);
    expect(() => validateQueryExpectation({
      rows: [{ ...row, atLeast: 999999 }, { count: 0 }],
    }, "case")).not.toThrow();
  });

  test.each([
    { count: -1 }, { atLeast: 0 }, { count: 0.1 }, { absent: "true" },
    { rowPath: "" }, { sourceField: "nameSource" }, { fields: [] },
  ])("rejects malformed predicate %j", (predicate) => {
    expect(() => validateQueryExpectation({ rows: [predicate] }, "case")).toThrow(/case.rows\[0\]/u);
  });

  test("closes expectation and query switches, not product-specific fields", () => {
    expect(() => validateQueryExpectation({ row: [{ absent: true }] }, "case")).toThrow(/unknown.*row/u);
    expect(() => validateQueryExpectation({ query: { fetchAllPage: true } }, "case")).toThrow(/unknown.*fetchAllPage/u);
    expect(() => validateQueryExpectation({ query: { fetchAllPages: "yes" } }, "case")).toThrow(/fetchAllPages/u);
    expect(() => validateQueryExpectation({
      query: { kind: "template-completions", options: { page: { size: 2 } } },
      rows: [{ rowPath: "value.candidates", fields: { "edit.replacementText": "title" } }],
    }, "case")).not.toThrow();
  });
});
