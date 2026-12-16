import path from "node:path";
import { pathToFileURL } from "node:url";
import { TextDocument } from "vscode-languageserver-textdocument";
import { expect, test, vi } from "vitest";
import type { ServerContext } from "../../src/context.js";
import { handleActiveFileCheck } from "../../src/handlers/diagnostics.js";
import { WorkspaceDocumentUris } from "../../src/utils/document-uri.js";
import { createTestOperation } from "./test-request-guard.js";

const root = path.resolve("desk");
const sourceFilePath = path.join(root, "queue.html");
const uri = pathToFileURL(sourceFilePath).href;
const params = { uri, documentVersion: 3 };
const documentUris = new WorkspaceDocumentUris();
documentUris.configure(pathToFileURL(root).href);
const ctx = { documentUris, ownsDocument: (value: string) => documentUris.ownsDocument(value) } as ServerContext;
const document = TextDocument.create(uri, "html", 3, "<p>text</p>");
const owner = { projectKey: "a", projectRootDir: root, projectPath: "queue.html", role: "template" };
const peer = { ...owner, projectKey: "b" };

test.each([
  ["answered", [], "unowned"],
  ["answered", [owner, peer], "ambiguous"],
  ["invalid", [], "unavailable"],
  ["invalid", [owner], "unavailable"],
] as const)("requires a successful, single-owner read before querying a file (%s %j)", async (result, owners, expected) => {
  const operation = createTestOperation({
    documents: { openDocument: () => document },
    authoredSourceOwnership: () => ({ result, value: { sourceFilePath, owners, templateOwned: true } }),
  });
  const reply = await handleActiveFileCheck(ctx, params, operation);
  expect(reply.status).toBe(expected);
  expect(reply).not.toHaveProperty("count");
  if (reply.status === "ambiguous") expect(reply.owners.map(row => row.projectKey)).toEqual(["a", "b"]);
});

test("rejects foreign URI, decorated selector, and stale version without scanning", async () => {
  const openDocument = vi.fn(() => document);
  const operation = createTestOperation({ documents: { openDocument } });
  for (const other of [uri + "#fragment", uri + "?query", pathToFileURL(path.resolve("other", "queue.html")).href]) {
    expect(await handleActiveFileCheck(ctx, { ...params, uri: other }, operation)).toEqual({ status: "unavailable" });
  }
  expect(openDocument).not.toHaveBeenCalled();
  expect(await handleActiveFileCheck(ctx, { uri, documentVersion: 4 }, operation)).toEqual({ status: "stale" });
});

test("does not promote a partial authoring-only check or reuse a result after the same-version inputs change", async () => {
  let revision = "before";
  const operation = createTestOperation({
    documents: { openDocument: () => document },
    authoredSourceOwnership: () => ({ result: "answered", value: { sourceFilePath, owners: [owner] } }),
    appDiagnostics: () => ({
      result: "answered", analysisBasis: { revision }, coverage: "truncated",
      diagnosticOmissions: ["authoring-template-limit"],
      value: {
        rows: [], presentation: {
          rawRowCount: 0, primaryCount: 0, contextualCount: 0, withheldCount: 0, complete: true, groups: [], withheld: [],
        },
        templateScope: {
          request: "template-file", representation: "partial", appResources: 0, authoringResources: 2,
          sharedFiles: 1, discoveryTruncated: false,
        },
      },
    }),
  });
  const before = await handleActiveFileCheck(ctx, params, operation);
  if (before.status !== "checked") throw new Error(before.status);
  expect(before.templateScope).toMatchObject({ representation: "partial", sharedFiles: 1, appResources: 0, authoringResources: 2 });
  expect(before.limits).toEqual(["Some template owners could not be checked."]);
  revision = "other";
  const current = await handleActiveFileCheck(ctx, params, operation);
  if (current.status !== "checked") throw new Error(current.status);
  expect(current.evidenceKey).not.toBe(before.evidenceKey);
});
