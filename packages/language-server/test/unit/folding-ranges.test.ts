import { describe, expect, test, vi } from "vitest";
import { TextDocument } from "vscode-languageserver-textdocument";
import { handleFoldingRanges } from "../../src/handlers/folding-ranges.js";
import type { SemanticTemplateFoldingRangeRow } from "@aurelia-ls/semantic-runtime";
import { createTestOperation } from "./test-request-guard.js";
import { testWorkspaceDocumentUris } from "./test-document-uris.js";

const documentUris = testWorkspaceDocumentUris("/app");
const uri = documentUris.uriForWorkspaceRelativePath("src/app.html")!;
const otherUri = documentUris.uriForWorkspaceRelativePath("src/other.html")!;
const text = [
  "<template>",
  "  <section>",
  "    <div>One</div>",
  "  </section>",
  '  <input value.bind="title">',
  "</template>",
].join("\n");
const doc = TextDocument.create(uri, "html", 1, text);

const sectionStart = text.indexOf("<section>");
const sectionEnd = text.indexOf("</section>") + "</section>".length;
const inputStart = text.indexOf("<input");
const inputEnd = text.indexOf(">", inputStart) + 1;

function source(start: number, end: number, path = uri) {
  return {
    kind: "source-span-address",
    label: `src/app.html@${start}..${end}`,
    path,
    start,
    end,
    role: "range",
  };
}

function row(
  start: number,
  end: number,
  tagName: string,
  path = uri,
): SemanticTemplateFoldingRangeRow {
  return {
    foldKind: "element",
    definitionName: "my-app",
    tagName,
    childCount: 1,
    selfClosing: false,
    source: source(start, end, path),
  };
}

function createMockContext(rows: SemanticTemplateFoldingRangeRow[]) {
  const templateFoldingRanges = vi.fn(() =>
    Promise.resolve({
      schemaVersion: "0.2",
      result: "answered",
      selection: "not-applicable",
      coverage: "complete",
      summary: "mock",
      value: {
        displayText: "mock",
        rows,
      },
      page: null,
    }),
  );
  const operation = createTestOperation({
    documents: { ensureProgramDocument: () => doc },
    templateFoldingRanges,
  });
  return {
    workspaceRoot: documentUris.workspaceRoot,
    documentUris,
    logger: { log: vi.fn(), info: vi.fn(), error: vi.fn(), warn: vi.fn() },
    operation,
    templateFoldingRanges,
  };
}

describe("runtime-backed folding ranges", () => {
  test("maps multiline template folding rows to LSP folding ranges", async () => {
    const rows = [
      row(sectionStart, sectionEnd, "section"),
      row(inputStart, inputEnd, "input"),
    ];
    const ctx = createMockContext(rows);

    const result = await handleFoldingRanges(
      ctx as never,
      {
        textDocument: { uri },
      },
      ctx.operation,
    );

    expect(ctx.templateFoldingRanges).toHaveBeenCalledWith(
      doc,
    );
    expect(result).toEqual([
      {
        startLine: doc.positionAt(sectionStart).line,
        startCharacter: doc.positionAt(sectionStart).character,
        endLine: doc.positionAt(sectionEnd).line,
        endCharacter: doc.positionAt(sectionEnd).character,
      },
    ]);
  });

  test("returns null when runtime rows do not belong to the active document", async () => {
    const ctx = createMockContext([
      row(sectionStart, sectionEnd, "section", otherUri),
    ]);

    const result = await handleFoldingRanges(
      ctx as never,
      {
        textDocument: { uri },
      },
      ctx.operation,
    );

    expect(result).toBeNull();
  });
});

describe("syntactic negatives in an admitted live template", () => {
  function check(markup: string, issue?: "closed" | "changed" | "alias" | "moved") {
    const current = TextDocument.create(uri, "html", 3, markup);
    const context = {
      ...createMockContext([]),
      presentations: {
        inspect: () => ({
          editor: { uri, version: issue === "changed" ? 4 : 3 },
          shared: issue === "alias",
          issue: issue === "moved" ? "retargeted-presentation" : null,
        }),
      },
    };
    const operation = createTestOperation({
      documents: {
        ensureProgramDocument: () => current,
        openDocument: () => issue === "closed" ? null : current,
      },
      templateFoldingRanges: context.templateFoldingRanges,
    });
    const result = handleFoldingRanges(context as never, { textDocument: { uri } }, operation);
    return { result, full: context.templateFoldingRanges };
  }

  test.each([
    '<main>📦 ${item.cost}</main>\r\n<aside>Next</aside>\r\n',
    '<hr>\n<label><input value.bind="amount"></label>',
    '<p>One</p>\r<!-- next\nline -->\n<p>Two</p>',
  ])("breaks outside elements need no template runtime: %s", async markup => {
    const { result, full } = check(markup);
    expect(await result).toBeNull();
    expect(full).not.toHaveBeenCalled();
  });

  test.each([
    "<p>\r\nnext</p>",
    '<input\n value="text">',
    "<my-card/>\n<p>Two</p>",
    "<div>\n<i>",
    "<textarea>\nA</textarea>",
    "<svg>\n<g></g></svg>",
    '<import from="./card"></import>\n<card></card>',
    '<require from="./card"></require>\n<card></card>',
    '<template as-custom-element="a-b"></template>\n<aside></aside>',
  ])("real candidates, mapped markup and uncertain spans still consult compilation: %s", async markup => {
    const { result, full } = check(markup);
    await result;
    expect(full).toHaveBeenCalledOnce();
  });

  test.each(["closed", "changed", "alias", "moved"] as const)("retains full authority on %s source", async issue => {
    const { result, full } = check("<p>x</p>\n<aside>y</aside>", issue);
    await result;
    expect(full).toHaveBeenCalledOnce();
  });
});
