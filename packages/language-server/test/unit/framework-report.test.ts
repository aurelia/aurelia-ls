import { rmSync, symlinkSync } from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import type { ServerContext } from "../../src/context.js";
import { handleFrameworkReport } from "../../src/handlers/framework-report.js";
import { SourceDocument } from "../../src/runtime/source-document.js";
import { WorkspaceDocumentUris } from "../../src/utils/document-uri.js";
import { createFixture, fileUri } from "../integration/helpers/lsp-harness.js";
import { createTestOperation } from "./test-request-guard.js";

test("framework locations require a unique app, physical project containment and valid spans before offering navigation", async () => {
  const root = createFixture(Object.fromEntries([
    "app/main.ts", "app/view.html", "app/nested/view.html", "app/shared.html", "app/excluded/view.html", "other/view.html",
  ].map(file => [file, "row"])));
  try {
    symlinkSync(path.join(root, "other"), path.join(root, "app/alias"), process.platform === "win32" ? "junction" : "dir");
    symlinkSync(path.join(root, "app/excluded"), path.join(root, "app/hidden"), process.platform === "win32" ? "junction" : "dir");
    const documentUris = new WorkspaceDocumentUris();
    documentUris.configure(fileUri(root, "."), [fileUri(root, "app/excluded")]);
    const uri = fileUri(root, "app/main.ts");
    const ctx = { documentUris, ownsDocument: (value: string) => documentUris.ownsDocument(value) } as ServerContext;
    const project = { projectKey: "app", projectRootDir: path.join(root, "app") };
    const sibling = { projectKey: "nested", projectRootDir: path.join(root, "app/nested") };
    const opened: string[] = [];
    const site = (file: string, end = 3) => ({
      filePath: path.join(root, file), rule: "example", start: 0, end, state: "known", value: "row", message: file,
    });
    const operation = createTestOperation({
      documents: {
        openDocument: () => ({ version: 7 }),
        lookupReadableDocument: (uri: string) => {
          opened.push(uri);
          return new SourceDocument({ uri, languageId: "html", version: null, text: "row" });
        },
        lookupDocumentSnapshot: () => ({ text: "row" }),
      },
      authoredSourceOwnership: (uri: string) => ({
        value: { owners: uri.endsWith("/shared.html") ? [project, sibling] : uri.includes("/nested/") ? [sibling] : [project] },
      }),
      nativeProjectConfigurations: () => ({ value: { rows: [] } }),
      frameworkReport: (_key: string, profile: string | null) => ({
        result: "answered",
        coverage: "complete",
        analysisBasis: { semanticWorkspaceKey: "test", revision: "one" },
        value: {
          projectKey: "app", projectRoot: project.projectRootDir,
          active: { profile: "installed", packages: [], rules: [], label: "Installed", observations: [
            site("app/view.html"), site("app/view.html", 10), site("app/alias/view.html"), site("other/view.html"),
            site("app/nested/view.html"), site("app/shared.html"), site("app/excluded/view.html"), site("app/hidden/view.html"),
          ] },
          proposed: profile && {
            profile, label: "Preview", rules: [{ id: "native-text", state: "unknown", explanation: "unavailable" }],
            packages: [], observations: [],
          },
          changes: [], unchanged: [], summary: "",
        },
      }),
    });
    const review = await handleFrameworkReport(ctx, { uri, documentVersion: 7 }, operation);
    if (review.status !== "review") throw new Error(review.status);
    expect(opened).toEqual([fileUri(root, "app/view.html")]);
    expect(review.active.observations[0]).toMatchObject({ excerpt: "row", source: { uri: opened[0] } });
    expect(review.active.observations.slice(1)).toHaveLength(7);
    expect(review.active.observations.slice(1).every(row => row.source == null && row.excerpt == null)).toBe(true);
    opened.length = 0;
    const compared = await handleFrameworkReport(ctx, {
      uri, documentVersion: 7, compareTo: "2.0.0-rc.2", presentation: "migration",
    }, operation);
    if (compared.status !== "assessment") throw new Error(compared.status);
    expect(compared.activeKey).toBe(review.activeKey);
    expect(compared.counts).toEqual({ changed: 0, unchanged: 0, unknown: 8, gap: 1 });
    expect(compared.rows.filter(row => row.source).map(row => row.excerpt)).toEqual(["row"]);
    expect(compared.rows.filter(row => !row.source).every(row => row.excerpt == null)).toBe(true);
    expect(compared.rows.find(row => row.status === "gap")).toMatchObject({ rule: "native-text", source: null });
    expect(opened).toEqual([fileUri(root, "app/view.html")]);
    expect(await handleFrameworkReport(ctx, { uri: fileUri(root, "app/shared.html"), documentVersion: 7 }, operation))
      .toEqual({ status: "ambiguous" });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
