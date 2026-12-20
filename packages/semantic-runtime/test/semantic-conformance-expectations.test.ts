import { describe, expect, test } from "vitest";
import { assertQueryAnswer, compilerWorldLabels } from "../scripts/semantic-conformance-assertions.mjs";
import {
  checkPresentationScope,
  collectAssertionPages,
  needsAllPages,
  validateQueryExpectation,
  valuesAtPath,
} from "../scripts/semantic-conformance-expectations.mjs";

describe("semantic conformance predicate preflight", () => {
  test("requires one visible definition at each authored world, not just two rows", () => {
    const context = {
      fixtureRoot: "fixture",
      relativeSourceFile: "app.ts",
      sourceTextFor: () => "app(Root); define(Card)",
      compilerWorlds: {
        "app-root": { marker: "app(Root)", token: "Root" },
        component: { marker: "define(Card)", token: "Card" },
      },
    };
    const query = { kind: "resource-visibility", options: { detail: "handles" } };
    const check = { query, rows: [{ fields: { name: "shared" }, sameDefinitionInWorlds: true }] };
    validateQueryExpectation(check, "case");
    expect(needsAllPages(check)).toBe(true);
    for (const invalid of [{ kind: query.kind }, { ...query, fetchAllPages: false }, { ...query, kind: "summary" }]) {
      expect(() => validateQueryExpectation({ ...check, query: invalid }, "case")).toThrow(/requires resource-visibility/u);
    }
    expect(() => compilerWorldLabels({ ...context, compilerWorlds: {} })).toThrow(/two authored scope owners/u);
    const owner = (compilerWorld: string, compilerWorldProductHandle: string, definitionProductHandle = "definition") => ({
      name: "shared", compilerWorld, handles: { compilerWorldProductHandle, definitionProductHandle },
    });
    const app = owner("app-root app.ts@4..8", "one");
    const component = owner("component app.ts@18..22", "two");
    const failures = (...rows: unknown[]) => {
      const errors: string[] = [];
      assertQueryAnswer({ result: "answered", value: { rows } }, check, context, "visibility", errors, []);
      return errors.join("\n");
    };
    expect(failures(component, app)).toBe("");
    expect(failures(app, app)).toContain("compiler worlds");
    expect(failures(app, component, component)).toContain("compiler worlds");
    expect(failures(app, owner("component app.ts@17..22", "two"))).toContain("compiler worlds");
    expect(failures(app, owner(component.compilerWorld, "one"))).toContain("compilerWorldProductHandle");
    expect(failures(app, owner(component.compilerWorld, "two", "other"))).toContain("definitionProductHandle");
    expect(failures(app, { ...component, handles: {} })).toContain("definitionProductHandle");
  });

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

describe("semantic conformance paging", () => {
  const query = { kind: "template-completions", page: { size: 20 }, sourceFilePath: "app.html" };
  const first = {
    result: "answered", coverage: "open", selection: "exact", analysisBasis: { revision: "a" },
    value: { candidates: [{ name: "one" }] },
    page: { size: 20, cursor: null, nextCursor: "more", returnedRows: 1, totalRows: 2, exhausted: false, byteClamped: true },
  };
  const last = {
    ...first,
    value: { candidates: [{ name: "two" }] },
    page: { ...first.page, cursor: "more", nextCursor: null, exhausted: true, byteClamped: false },
  };

  test("does not mistake a missing or malformed collection for an empty one", () => {
    expect(() => valuesAtPath(first, "value.rows")).toThrow(/Unknown rowPath/u);
    expect(() => valuesAtPath(first, "value.candidates[].name[]")).toThrow(/Expected an array/u);
    expect(valuesAtPath({ value: { rows: [] } }, "value.rows[].bindables")).toEqual([]);
    const nested = { value: { rows: [{}, { bindables: [{ name: "test" }] }] } };
    expect(valuesAtPath(nested, "value.rows[].bindables")).toEqual([{ name: "test" }]);
  });

  test("negative and exact predicates default to the whole collection, not the current page", () => {
    const absent = { rows: [{ rowPath: "value.candidates", fields: { name: "two" }, absent: true }] };
    expect(needsAllPages(absent)).toBe(true);
    expect(needsAllPages({ ...absent, query: { fetchAllPages: false } })).toBe(false);
    expect(needsAllPages({ rows: [{ count: 1 }] })).toBe(true);
    expect(needsAllPages({ equals: { "value.rows.length": 0 } })).toBe(true);
    expect(needsAllPages({ rows: [{ atLeast: 1 }] })).toBe(false);
    expect(needsAllPages({ query: { fetchAllPages: true }, rows: [{ atLeast: 1 }] })).toBe(true);
  });

  test.each(["rows", "candidates"])("uses the same scope for equivalent %s length checks", (key) => {
    const length = { rowPath: "value", fields: { [key + ".length"]: 1 } };
    const direct = { equals: { ["value." + key + ".length"]: 1 } };
    expect(needsAllPages({ rows: [length] })).toBe(true);
    expect(needsAllPages(direct)).toBe(true);
    expect(needsAllPages({ rows: [{ rowPath: "value." + key + ".length", fields: { "": 1 } }] })).toBe(true);
    expect(needsAllPages({ rows: [{ rowPath: "value", fields: { [key]: [] } }] })).toBe(true);
    expect(needsAllPages({ rows: [length], query: { fetchAllPages: false } })).toBe(false);
    // At a collection path the matcher compares fields on each item, not on the answer value.
    expect(needsAllPages({ rows: [{ rowPath: "value." + key, fields: { [key + ".length"]: 1 } }] })).toBe(false);
  });

  test("a short first page does not hide a later candidate or change semantic coverage", async () => {
    const calls: unknown[] = [];
    const answer = await collectAssertionPages({
      answerAppQuery: async (request: unknown) => { calls.push(request); return last; },
    }, query, first);
    expect(calls).toEqual([{ ...query, page: { size: 20, cursor: "more" } }]);
    expect(answer.value.candidates).toEqual([{ name: "one" }, { name: "two" }]);
    expect(answer.coverage).toBe("open");
    expect(first.value.candidates).toHaveLength(1);
  });

  test("only joins the paged array, not other payloads such as candidateRows", async () => {
    const answer = await collectAssertionPages({
      answerAppQuery: async () => ({ ...last, value: { rows: [{ name: "two" }], candidateRows: [1] } }),
    }, { kind: "template-references" }, { ...first, value: { rows: [{ name: "one" }], candidateRows: [1] } });
    expect(answer.value).toEqual({ rows: [{ name: "one" }, { name: "two" }], candidateRows: [1] });
  });

  test("does not mistake per-page diagnostic groups for whole-answer presentation", () => {
    const partial = { page: first.page, value: { presentation: { complete: false } } };
    const absent = { rows: [{ rowPath: "value.presentation.groups", absent: true }] };
    expect(() => checkPresentationScope(partial, absent)).toThrow(/all raw rows/u);
    expect(() => checkPresentationScope(partial, { ...absent, query: { fetchAllPages: true } })).toThrow(/all raw rows/u);
    expect(() => checkPresentationScope(partial, { equals: { "value.presentation.primaryCount": 1 } })).toThrow(/all raw rows/u);
    expect(() => checkPresentationScope(partial, { ...absent, query: { fetchAllPages: false } })).not.toThrow();
    expect(() => checkPresentationScope(partial, { rows: [{ absent: true }] })).not.toThrow();
    const complete = { page: { cursor: null, exhausted: true }, value: { presentation: { complete: true } } };
    expect(() => checkPresentationScope(complete, absent)).not.toThrow();
  });

  test("relative presentation fields cannot bypass the page-local guard", () => {
    const partial = { page: first.page, value: { presentation: { complete: false } } };
    const nested = { rows: [{ rowPath: "value", fields: { "presentation.groups.length": 1 }, count: 1 }] };
    expect(() => checkPresentationScope(partial, nested)).toThrow(/all raw rows/u);
    expect(() => checkPresentationScope(partial, { ...nested, query: { fetchAllPages: true } })).toThrow(/all raw rows/u);
    expect(() => checkPresentationScope(partial, { ...nested, query: { fetchAllPages: false } })).not.toThrow();
    expect(() => checkPresentationScope(partial, {
      rows: [{ rowPath: "value", sourceField: "presentation.groups.0.source", sourceText: "title" }],
    })).toThrow(/all raw rows/u);
    expect(() => checkPresentationScope(partial, {
      rows: [{ rowPath: "value.rows", fields: { "presentation.groups.length": 1 } }],
    })).not.toThrow();
  });

  test("accepts a genuinely absent reference target without a page", async () => {
    const none = { ...first, selection: "absent", page: null, value: { rows: [] } };
    expect(await collectAssertionPages({}, { kind: "template-references" }, none)).toBe(none);
    await expect(collectAssertionPages({}, query, none)).rejects.toThrow(/missing page/u);
  });

  test.each([
    ["missing continuation", { ...first.page, nextCursor: null }],
    ["unexpected terminal cursor", { ...first.page, totalRows: 1, exhausted: true }],
    ["premature exhaustion", { ...first.page, nextCursor: null, exhausted: true }],
    ["bad reported row count", { ...first.page, returnedRows: 2 }],
    ["wrong cursor", { ...first.page, cursor: "elsewhere" }],
    ["invalid cursor", { ...first.page, cursorProblem: { kind: "stale" } }],
  ])("rejects %s instead of certifying absence", async (_label, page) => {
    await expect(collectAssertionPages({}, query, { ...first, page })).rejects.toThrow(/query-wide/u);
  });

  test("a size-zero summary cannot certify absence when results exist", async () => {
    const empty = { ...first, value: { candidates: [] }, page: { ...first.page, size: 0, returnedRows: 0 } };
    await expect(collectAssertionPages({}, query, empty)).rejects.toThrow(/no progress/u);
    const none = { ...empty, page: { ...empty.page, exhausted: true, nextCursor: null, totalRows: 0 } };
    expect(await collectAssertionPages({}, query, none)).toBe(none);
  });

  test("rejects a repeated continuation even when it contains a row", async () => {
    const initial = { ...first, page: { ...first.page, totalRows: 3 } };
    const duplicate = { ...initial, page: { ...initial.page, cursor: "more" } };
    await expect(collectAssertionPages({ answerAppQuery: async () => duplicate }, query, initial))
      .rejects.toThrow(/repeated/u);
  });

  test.each([
    { ...last, result: "invalid" },
    { ...last, analysisBasis: { revision: "b" } },
    { ...last, coverage: "complete" },
    { ...last, value: { rows: [{ name: "two" }] } },
    { ...last, value: { candidates: [null] } },
    { ...last, page: { ...last.page, totalRows: 3 } },
    { ...last, page: { ...last.page, cursor: null } },
    null,
  ])("rejects a malformed or incompatible next answer (%#)", async (response) => {
    await expect(collectAssertionPages({ answerAppQuery: async () => response }, query, first))
      .rejects.toThrow(/query-wide/u);
  });
});
